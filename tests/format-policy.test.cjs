const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { AiService, applyTranslation, translationItems, plain } = require('../electron/ai.cjs');
const { policyOptions, glossaryEntries, numericSignature, textProblems, assertSchema, responseFormat } = require('../electron/format-policy.cjs');
const p = text => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const secure = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from('sealed:' + s), decryptString: b => b.toString().slice(7) };
const root = () => path.join(__dirname, '..', 'tmp', 'policy-unit', Date.now() + '-' + Math.random().toString(16).slice(2));
const envelope = value => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
const config = { enabled: true, provider: 'custom', baseUrl: 'https://example.com/v1', model: 'mock', apiKey: 'fake' };
test('whole batch validation is atomic and retains every source text when a later item fails', () => {
 const content = { type: 'doc', content: [p('Revenue 12%'), p('Margin 18%')] }, before = structuredClone(content);
 const { items, refs } = translationItems(content);
 assert.throws(() => applyTranslation(items, { items: [{ id: 't0', spans: ['收入12%'] }, { id: 't1', spans: ['利润率19%'] }] }, refs, items, { strictValidation: true }), /校验失败/);
 assert.deepEqual(content, before);
 assert.throws(() => applyTranslation(items, { items: [{ id: 't0', spans: ['**收入12%**'] }, { id: 't1', spans: ['<br>利润率19%'] }] }, refs, items, { strictValidation: true }), /校验失败/);
 assert.deepEqual(content, before);
});
test('strict checks compare sign, percent, scale, URL case and currency while allowing equivalent unit translation', () => {
 assert.deepEqual(numericSignature('Down -12% and 25 bps; USD 5 million'), numericSignature('下降−12％及25基点；USD 5百万'));
 assert.ok(textProblems('USD 5 million', 'USD 5 billion', {}).some(p => p.kind === 'translation-numbers'));
 assert.ok(textProblems('USD 5', 'EUR 5', {}).some(p => p.kind === 'translation-identifiers'));
 assert.ok(textProblems('https://example.com/Case', 'https://example.com/case', {}).some(p => p.kind === 'translation-identifiers'));
 assert.equal(textProblems('USD 5 million', 'USD 5百万', {}).length, 0);
});
test('glossary uses literal complete terms, not substring matches, and cannot be disabled by warning mode', () => {
 assert.deepEqual(glossaryEntries('# comment\nyield = 收益率\nC++ => C++'), [{ source: 'yield', target: '收益率' }, { source: 'C++', target: 'C++' }]);
 assert.equal(textProblems('Yielding investments', '投资', { glossary: 'yield = 收益率' }).length, 0);
 assert.ok(textProblems('Bond YIELD', '债券回报', { glossary: 'yield = 收益率' }).some(p => p.kind === 'translation-glossary'));
 assert.throws(() => glossaryEntries('yield = 收益率\nYield = 回报'), /重复/);
 assert.throws(() => policyOptions({ lineHeight: 0 }), /行距/);
 const content={type:'doc',content:[p('Bond yield')]}, {items,refs}=translationItems(content);
 assert.throws(() => applyTranslation(items,{items:[{id:'t0',spans:['债券回报']}]},refs,items,{strictValidation:false,glossary:'yield = 收益率'}), /指定术语/);
});
test('user rules enter every request and rule changes invalidate cache, display changes do not', async () => {
 const calls=[];
 const service=new AiService(root(),secure,{fetch:async(_,options)=>{
  const body=JSON.parse(options.body), input=JSON.parse(body.messages[1].content);calls.push(body);
  const layout=body.messages[0].content.includes('groups');
  return envelope(layout?{groups:input.map(u=>({ids:[u.id],kind:'paragraph'}))}:{items:input.map(i=>({id:i.id,spans:i.spans.map(()=> '债券收益率12%')}))});
 }});
 let settings=await service.save({...config,formatInstructions:'保留来源行',translationInstructions:'严谨语气',glossary:'yield = 收益率'});
 const source={type:'doc',content:[p('Bond yield 12%')]}, before=structuredClone(source);
 const result=await service.translate(source);
 assert.doesNotMatch(calls[0].messages[0].content,/保留来源行/); assert.match(calls[0].messages[0].content,/严谨语气/);assert.match(calls[0].messages[0].content,/收益率/);
 assert.equal(result.validation.glossaryEntries,1);assert.equal(result.validation.mode,'strict');assert.deepEqual(source,before);
 assert.equal((await service.translate(source)).requests,0);
 settings=await service.save({...settings,lineHeight:2.1});assert.equal((await service.translate(source)).requests,0);
 settings=await service.save({...settings,translationInstructions:'准确严谨语气'});assert.equal((await service.translate(source)).requests,1);
 assert.equal(calls.length,2);
 const raw=JSON.parse(await fs.readFile(service.file,'utf8')); for(const k of ['strictValidation','glossary','structuredOutput','lineHeight'])delete raw[k];
 await fs.writeFile(service.file,JSON.stringify(raw));const migrated=await service.settings();assert.equal(migrated.strictValidation,true);assert.equal(migrated.structuredOutput,'json');
});
test('numerical failure becomes review; only explicit retry regenerates and input stays intact',async()=>{
 let valid=false,calls=0;
 const service=new AiService(root(),secure,{fetch:async(_,options)=>{
  calls++; const body=JSON.parse(options.body),input=JSON.parse(body.messages[1].content);
  return envelope(body.messages[0].content.includes('groups')?{groups:[{ids:['u0'],kind:'paragraph'}]}:{items:input.map(i=>({id:i.id,spans:[valid?'收益率12%':'收益率13%']}))});
 }});
 await service.save(config);const source={type:'doc',content:[p('Yield 12%')]},before=structuredClone(source);
 const partial=await service.translate(source);assert.equal(partial.validation.status,'partial');assert.equal(plain(partial.content),'Yield 12%');assert.equal(partial.unresolvedSegments.length,1);assert.equal(calls,1);assert.deepEqual(source,before);
 const cache=await fs.readdir(path.join(path.dirname(service.file),'translation-cache'));assert.equal(cache.filter(name=>!name.startsWith('layout-')).length,0);
 valid=true;assert.equal((await service.translate(source)).requests,0);const result=await service.translate(source,()=>{},[],{selectedIds:['t0']});assert.equal(result.requests,1);assert.equal(plain(result.content),'收益率12%');
});
test('warning mode preserves numerical warnings and publishes an explicit audit status',async()=>{
 const service=new AiService(root(),secure,{fetch:async(_,options)=>{const b=JSON.parse(options.body);return envelope(b.messages[0].content.includes('groups')?{groups:[{ids:['u0'],kind:'paragraph'}]}:{items:[{id:'t0',spans:['收益率13%']}]});}});
 await service.save({...config,strictValidation:false});const result=await service.translate({type:'doc',content:[p('Yield 12%')]});
 assert.equal(result.validation.status,'passed-with-warnings');assert.equal(result.warnings[0].kind,'translation-numbers');assert.equal(result.validation.mode,'warn');
});
test('schema requests use strict closed shapes and local validation rejects unsupported responses without fallback',async()=>{
 let fail=false;const bodies=[];
 const service=new AiService(root(),secure,{fetch:async(_,options)=>{
  const body=JSON.parse(options.body);bodies.push(body);
  if(fail)return new Response('',{status:400});
  const input=JSON.parse(body.messages[1].content);
  return envelope(body.messages[0].content.includes('groups')?{groups:input.map(u=>({ids:[u.id],kind:'paragraph',level:null,unwrap:false})),issues:[]}:{items:input.map(i=>({id:i.id,spans:i.spans.map(s=>'译'+s)}))});
 }});
 await service.save({...config,structuredOutput:'schema'});const source={type:'doc',content:[p('Text')]};await service.translate(source);
 assert.ok(bodies.every(b=>b.response_format.type==='json_schema'&&b.response_format.json_schema.strict));
 const schema=responseFormat({structuredOutput:'schema'},'translation',[{id:'t0'}]).json_schema.schema;
 assert.throws(()=>assertSchema({items:[{id:'wrong',spans:['文字']}]},schema),/结构化/);
 assert.throws(()=>assertSchema({items:[{id:'t0',spans:['文字'],extra:true}]},schema),/结构化/);
 fail=true;const previous=bodies.length;await assert.rejects(service.organize(source,[]),/不会自动降级/);assert.equal(bodies.length,previous+1);
});
test('ambiguous format markers spanning separate source marks are retained with review',()=>{
 const content={type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'First',marks:[{type:'bold'}]},{type:'text',text:'Second'}]}]}, {items,refs}=translationItems(content);
 const warnings=applyTranslation(items,{items:[{id:'t0',spans:['*','*文字']}]},refs,items);
 assert.equal(plain(content),'**文字');assert.ok(warnings.some(w=>w.kind==='translation-format-review'));
});

test('numbered source headings keep their numbering, invented prefixes are rejected',()=>{
 const source={type:'doc',content:[p('1. Outlook')]}, {items,refs}=translationItems(source);
 applyTranslation(items,{items:[{id:'t0',spans:['1. 展望']}]},refs,items,{strictValidation:true});assert.equal(plain(source),'1. 展望');
 const other={type:'doc',content:[p('Outlook')]}, t=translationItems(other);
 assert.throws(()=>applyTranslation(t.items,{items:[{id:'t0',spans:['1. 展望']}]},t.refs,t.items,{strictValidation:true}),/校验失败/);
});

test('currency codes remain valid beside Chinese or digits and pair orientation is checked',()=>{
 assert.equal(textProblems('USD 5 million', 'USD5百万', {}).length,0);
 assert.equal(textProblems('USD 5', '金额USD5', {}).length,0);
 assert.ok(textProblems('EUR/USD 1.05', 'USD/EUR 1.05', {}).some(p=>p.kind==='translation-identifiers'));
});

test('report dates and rate ranges accept equivalent translations but reject changed facts', () => {
 for (const [source, translated] of [
  ['8 December 2025', '2025年12月8日'], ['December 8, 2025', '2025年12月8日'],
  ['1.4-1.5%', '1.4%至1.5%'], ['155.0–155.5', '155.0至155.5'],
  ['-1.4--1.5%', '-1.4%至-1.5%'], ['1.4%-1.5%', '1.4至1.5%'],
  ['25 per cent', '25%']
 ]) assert.deepEqual(numericSignature(source), numericSignature(translated), source);
 for (const [source, translated] of [
  ['8 December 2025', '2025年11月8日'], ['1.4-1.5%', '1.4%至1.6%'],
  ['-1.4--1.5%', '1.4%至1.5%'], ['1.80%', '1.9%'], ['68bp', '68%'],
  ['USD 5 million', 'USD 5 billion'], ['Jun-25', '2025年6月']
 ]) assert.ok(textProblems(source, translated, {}).length, source);
});

test('yearless narrative dates and existing source bullets do not cause false translation failures', () => {
 for (const [source, target] of [
  ['See the 5 December edition', '参见12月5日版'],
  ['74bp on 25 November; previous September dot plot', '11月25日74bp；此前9月点阵图'],
  ['5 December', '十二月5日'], ['in May', '在5月'], ['May 5', '5月5日']
 ]) assert.deepEqual(numericSignature(source), numericSignature(target), source);
 assert.deepEqual(numericSignature('It may fall; May affect prices.'), []);
 assert.ok(textProblems('5 December', '11月5日', {}).length);
 const { inlineViolation } = require('../electron/format-policy.cjs');
 assert.equal(inlineViolation('- 终端利率1.4%至1.5%', '- The terminal rate is 1.4-1.5%'), null);
 assert.ok(inlineViolation('- 新增项目', 'Original paragraph'));
 assert.ok(inlineViolation('- 译文\n换行', '- Original bullet'));
 assert.deepEqual(numericSignature('68bp; 74 basis points'), numericSignature('68个基点；74基点'));
 assert.ok(textProblems('68bp', '68%', {}).length);
 assert.equal(textProblems('Six of 11 sectors fell', '11个板块中6个下跌', {}).length, 0);
 assert.equal(textProblems('one or two rate cuts in 2026', '2026年降息1或2次', {}).length, 0);
 assert.ok(textProblems('Six of 11 sectors fell', '11个板块中5个下跌', {}).length);
 assert.ok(textProblems('Six of 11 sectors fell', '6个板块下跌', {}).length);
 assert.ok(textProblems('Six sectors fell', '6个板块下跌，另有6个上涨', {}).length);
 assert.ok(textProblems('One count: -6%', '一项计数：6%', {}).length);
});

test('malformed manual retry retains source without resending validated paragraphs', async () => {
 const calls = [];
 const service = new AiService(root(), secure, { fetch: async (_, options) => {
  const b = JSON.parse(options.body), input = JSON.parse(b.messages[1].content); calls.push(input.map(i => i.id));
  return envelope({ items: input.map(i => ({ id: i.id, spans: calls.length === 2 ? [] : [i.id === 't1' ? '收益率13%' : '收益率12%'] })) });
 }});
 await service.save(config);
 const source = { type: 'doc', content: [p('Yield 12%'),p('Yield 12%')] };
 await service.translate(source);
 const result = await service.translate(source, () => {}, [], { selectedIds: ['t1'] });
 assert.equal(result.validation.status,'partial');assert.equal(result.unresolvedSegments[0].id,'t1');assert.match(plain(result.content),/Yield 12%/);
 assert.deepEqual(calls, [['t0','t1'],['t1']]);
});

test('review is deferred until explicit retry; good work resumes and progress finishes', async () => {
 let bad = true; const calls = [], progress = [];
 const service = new AiService(root(), secure, { fetch: async (_, options) => {
  const body = JSON.parse(options.body), input = JSON.parse(body.messages[1].content); calls.push(input.map(i => i.id));
  return envelope({ items: input.map(i => ({ id: i.id, spans: [i.id === 't1' && bad ? '收益率13%' : '收益率12%'] })) });
 }});
 await service.save(config);
 const source = { type: 'doc', content: [p('Yield 12%'), p('Yield 12%'), p('Yield 12%')] }, before = structuredClone(source);
 const partial = await service.translate(source, p => progress.push(p), [], { preserveStructure: true });
 assert.equal(partial.validation.status, 'partial'); assert.deepEqual(partial.unresolvedSegments.map(i => i.id), ['t1']);
 assert.equal(partial.translatedSegments, 2); assert.equal(plain(partial.content.content[1]), 'Yield 12%');
 assert.equal(progress.at(-1).current, 3); assert.equal(partial.warnings[0].page, 1);
 assert.deepEqual(calls, [['t0','t1','t2']]); assert.deepEqual(source, before);
 assert.ok(progress.every(p => !/修正/.test(p.label)));
 assert.equal((await service.translate(source)).requests, 0);
 bad = false;
 const result = await service.translate(source, p => progress.push(p), [], { selectedIds: ['t1'] });
 assert.deepEqual(calls[1], ['t1']); assert.equal(calls.length, 2);
 assert.equal(result.requests, 1); assert.equal(result.cachedSegments, 2); assert.equal(result.usage.prompt_tokens, 1);
 assert.equal(progress.at(-1).current, 3); assert.equal(progress.at(-1).total, 3); assert.deepEqual(source, before);
 const cached = await service.translate(source, () => {}, [], { preserveStructure: true });
 assert.equal(cached.requests, 0); assert.deepEqual(cached.content, result.content);
});

test('explicit selected retry reports its own usage and retains validated neighbors', async () => {
 const calls = [];
 const service = new AiService(root(), secure, { fetch: async (_, options) => {
  const b = JSON.parse(options.body), input = JSON.parse(b.messages[1].content); calls.push(input.map(i => i.id));
  return envelope({ items: input.map(i => ({ id: i.id, spans: [i.id === 't1' && calls.length === 1 ? '收益率13%' : '收益率12%'] })) });
 }});
 await service.save(config);
 const source = { type: 'doc', content: [p('Yield 12%'),p('Yield 12%')] };
 const initial = await service.translate(source); assert.equal(initial.usage.prompt_tokens, 1);
 const result = await service.translate(source, () => {}, [], { selectedIds: ['t1'] });
 assert.deepEqual(calls, [['t0','t1'],['t1']]); assert.equal(result.validation.corrections, 0);
 assert.equal(result.usage.prompt_tokens, 1); assert.equal(result.usage.completion_tokens, 1);
 assert.equal(result.warnings.length, 0); assert.equal(result.content.content.length, 2);
});

test('hyphenated financial units retain units and signs instead of rejecting equivalent Chinese', () => {
 const fixture = require('./fixtures/csuite-translation.json');
 assert.deepEqual(textProblems(fixture.source, fixture.translation, {}), []);
 assert.ok(textProblems(fixture.source, fixture.translation.replace('210个基点', '210%'), {}).length);
 for (const [source, target] of [
  ['a 210-basis-point boost; 40.8%, rather than 42.9%', '提高210个基点；40.8%，而非42.9%'],
  ['a -25-basis-point change', '变化-25基点'], ['a 12-percent rise', '上涨12%'],
  ['a 210‑basis‑point boost', '提高210基点']
 ]) assert.deepEqual(numericSignature(source), numericSignature(target));
 for (const target of ['提高210%', '提高211基点', '提高-210基点', '提高210']) {
  assert.ok(textProblems('a 210-basis-point boost', target, {}).some(p=>p.kind==='translation-numbers'));
 }
});

test('continued translation preserves failed table cells and marks, finishes later batches and retries only failures', async () => {
 let bad=true; const calls=[], progress=[];
 const service=new AiService(root(),secure,{fetch:async(_,options)=>{
  const b=JSON.parse(options.body), input=JSON.parse(b.messages[1].content); calls.push(input.map(i=>i.id));
  return envelope({items:input.map(i=>({id:i.id,spans:i.spans.map(s=>s.includes('BROKEN')&&bad?'错误13%':s.replace('BROKEN','译文').replace('GOOD','译文'))}))});
 }});
 await service.save(config);
 const source={type:'doc',content:[{type:'table',attrs:{page:12},content:[{type:'tableRow',content:[
  {type:'tableCell',content:[{type:'paragraph',content:[{type:'text',text:'BROKEN 12%',marks:[{type:'bold'}]}]}]},
  {type:'tableCell',content:[p('GOOD 12%')]}
 ]}]} ,...Array.from({length:30},()=>p('GOOD 12% ' + 'sentence '.repeat(100)))]},before=structuredClone(source);
 const partial=await service.translate(source,p=>progress.push(p),[],{preserveStructure:true});
 assert.equal(partial.validation.status,'partial'); assert.equal(partial.unresolvedSegments[0].page,12);
 assert.deepEqual(partial.content.content[0].content[0].content[0],source.content[0].content[0].content[0]);
 assert.match(plain(partial.content.content.at(-1)),/^译文/); assert.equal(partial.translatedSegments,31);
 assert.equal(progress.at(-1).current,32); assert.equal(progress.at(-1).total,32);
 assert.ok(partial.batches>1); assert.deepEqual(source,before);
 const previous=calls.length; bad=false;
 const complete=await service.translate(source,()=>{},[],{selectedIds:['t0']});
 assert.deepEqual(calls.slice(previous),[['t0']]); assert.equal(complete.validation.status,'passed-automatic-checks');
 assert.equal(complete.cachedSegments,31); assert.equal(complete.unresolvedSegments.length,0);
 assert.deepEqual(complete.content.content[0].content[0].content[0].content[0].content[0].marks,[{type:'bold'}]);
 assert.equal((await service.translate(source,()=>{},[],{preserveStructure:true})).requests,0);
});

test('mixed correction caches newly repaired siblings and keeps glossary failures explicit', async () => {
 let fixed=false; const calls=[];
 const service=new AiService(root(),secure,{fetch:async(_,options)=>{
  const b=JSON.parse(options.body), input=JSON.parse(b.messages[1].content);calls.push(input.map(i=>i.id));
  return envelope({items:input.map(i=>({id:i.id,spans:[fixed||i.id==='t0'&&calls.length===2?'收益率12%':'回报13%']}))});
 }});
 await service.save({...config,glossary:'yield = 收益率'});
 const source={type:'doc',content:[p('yield 12%'),p('yield 12%')]};
 const initial=await service.translate(source);assert.deepEqual(initial.unresolvedSegments.map(i=>i.id),['t0','t1']);
 const partial=await service.translate(source,()=>{},[],{selectedIds:['t0']});
 assert.deepEqual(partial.unresolvedSegments.map(i=>i.id),['t1']);assert.match(partial.unresolvedSegments[0].reason,/指定术语/);
 assert.equal(plain(partial.content.content[0]),'收益率12%');assert.equal(plain(partial.content.content[1]),'yield 12%');
 fixed=true; await service.translate(source,()=>{},[],{selectedIds:['t1']});assert.deepEqual(calls,[['t0','t1'],['t0'],['t1']]);
});

test('unreadable manual retry retains source; transport failure pauses and preserves validated cache', async () => {
 let mode='json', count=0;
 const service=new AiService(root(),secure,{fetch:async(_,options)=>{
  const b=JSON.parse(options.body),input=JSON.parse(b.messages[1].content);count++;
  if(count>1) {
   if(mode==='network')return new Response('',{status:401});
   return Response.json({choices:[{finish_reason:'stop',message:{content:'invalid json'}}]});
  }
  return envelope({items:input.map(i=>({id:i.id,spans:[i.id==='t0'?'收益率12%':'收益率13%']}))});
 }});
 const settings=await service.save(config),source={type:'doc',content:[p('Yield 12%'),p('Yield 12%')]};
 const partial=await service.translate(source,()=>{},[],{preserveStructure:true});assert.equal(partial.validation.status,'partial');assert.equal(count,1);
 const malformed=await service.translate(source,()=>{},[],{selectedIds:['t1']});assert.equal(malformed.translatedSegments,1);assert.equal(count,2);
 mode='network';
 const paused=await service.translate(source,()=>{},[],{selectedIds:['t1']});assert.equal(paused.validation.status,'paused');assert.match(paused.stopReason,/401|密钥|认证/);assert.equal(paused.translatedSegments,1);assert.equal(paused.pendingSegments.length,1);
});
