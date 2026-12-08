const { test } = require('node:test');
const assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path');
const { AiService, plain } = require('../electron/ai.cjs');
const { numericSignature, textProblems } = require('../electron/format-policy.cjs');
const p = (text, page = 1) => ({ type:'paragraph',attrs:{page},content:[{type:'text',text}] });
const secure={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
const config={enabled:true,provider:'custom',baseUrl:'https://example.test/v1',model:'mock',maxTokens:32768,apiKey:'fake'};
const dir=()=>path.join(__dirname,'../tmp/resilient-'+Date.now()+'-'+Math.random().toString(16).slice(2));
const result=items=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({items:items.map(i=>({id:i.id,spans:i.spans.map(s=>'译'+s)}))})}}],usage:{prompt_tokens:1,completion_tokens:2}});

test('all three retained C-Suite paragraphs pass equivalent quantity, comparison and percentage-point checks',()=>{
 for(const fixture of require('./fixtures/csuite-remaining-translation.json'))assert.deepEqual(textProblems(fixture.source,fixture.translation,{}),[],fixture.id);
 for(const [source,target] of [
  ['50 million; 78,000','5000万；7.8万'],['5 billion','50亿'],['USD 0 million','USD 0'],
  ['25 percentage points','25个百分点'],['-25 percentage points','-25个百分点'],
  ['sub-2%','低于2%'],['under-2%','2%以下'],['just north of 4%','略高于4%'],
  ['65% plus faster; greater than 60%','提高65%以上；超过60%'],
  ['over 12 months','过去12个月'],['0.001 million','1000'],['1.0001 million','1000100']
 ]) assert.deepEqual(numericSignature(source),numericSignature(target),source);
 for(const [source,target] of [
  ['50 million','500万'],['78,000','7.9万'],['25 percentage points','25%'],['25 percentage points','25基点'],
  ['sub-2%','-2%'],['sub-2%','高于2%'],['-2%','2%'],['1.80%','1.9%'],['1.0001 million','1000000']
 ])assert.ok(textProblems(source,target,{}).length,source+' -> '+target);
});

test('network failure makes no automatic retry, saves an explicit paused result and resumes across a fresh service',async()=>{
 // Three batches (64 / 64 / 32). The failing batch is chosen by content, not by
 // call order, because three requests are in flight at once.
 const root=dir(),source={type:'doc',content:Array.from({length:160},(_,i)=>p('Revenue 12% paragraph '+i,i+1))};
 let calls=0;
 const handler=async(_,options)=>{calls++;const input=JSON.parse(JSON.parse(options.body).messages[1].content);if(input.some(i=>i.id==='t64'))throw new TypeError('network');return result(input);};
 const service=new AiService(root,secure,{fetch:handler});
 await service.save(config);
 const partial=await service.translate(source);
 assert.equal(calls,3);assert.equal(partial.requests,3);assert.equal(partial.validation.status,'paused');
 assert.equal(partial.translatedSegments,96);assert.equal(partial.pendingSegments.length,64);assert.equal(partial.unresolvedSegments.length,0);
 assert.match(plain(partial.content.content[0]),/^译/);assert.equal(plain(partial.content.content[100]),plain(source.content[100]));
 const journal=JSON.parse(await fs.readFile(partial.diagnosticFile));assert.equal(journal.status,'paused');assert.equal(journal.translated,96);assert.equal(journal.pending.length,64);
 const sent=[];const resumed=new AiService(root,secure,{fetch:async(_,options)=>{const input=JSON.parse(JSON.parse(options.body).messages[1].content);sent.push(...input.map(i=>i.id));return result(input);}});
 const full=await resumed.translate(source);assert.equal(full.translatedSegments,160);assert.equal(full.cachedSegments,96);assert.equal(full.validation.status,'passed-automatic-checks');
 assert.ok(!sent.includes('t0'));assert.equal(sent.length,64);assert.equal(full.usage.prompt_tokens,1);
});

test('malformed batch is retained without retry while later batches finish',async()=>{
 let calls=0;const service=new AiService(dir(),secure,{fetch:async(_,options)=>{
  const input=JSON.parse(JSON.parse(options.body).messages[1].content);calls++;
  if(input.some(i=>i.id==='t0'))return new Response('not json',{status:200});return result(input);
 }});await service.save(config);
 const source={type:'doc',content:Array.from({length:160},(_,i)=>p('Revenue 12% paragraph '+i))};
 const output=await service.translate(source);
 assert.equal(output.validation.status,'partial');assert.equal(output.translatedSegments,96);assert.equal(output.unresolvedSegments.length,64);assert.equal(output.unresolvedSegments[0].id,'t0');
 assert.match(plain(output.content.content[159]),/^译/);assert.equal(calls,3);
});

test('cancellation during body reception keeps successful cache and records cancellation without returning partial success',async()=>{
 let started;const ready=new Promise(resolve=>started=resolve);let calls=0;
 const root=dir(),service=new AiService(root,secure,{fetch:async(_,options)=>{
  const input=JSON.parse(JSON.parse(options.body).messages[1].content);if(++calls===1)return result(input);
  return {ok:true,json:()=>new Promise((_,reject)=>{options.signal.addEventListener('abort',()=>reject(new DOMException('Cancelled','AbortError')),{once:true});started();})};
 }});await service.save(config);
 const source={type:'doc',content:Array.from({length:160},(_,i)=>p('Value 12% '+i))};
 const job=service.translate(source);await ready;service.cancel();await assert.rejects(job,/取消/);assert.equal(service.controller,null);
 const journals=await fs.readdir(path.join(root,'translation-runs'));const record=JSON.parse(await fs.readFile(path.join(root,'translation-runs',journals[0])));assert.equal(record.status,'cancelled');
 assert.ok(record.translated>0&&record.translated<160,`cancelled after ${record.translated} segments`);
 const resumed=new AiService(root,secure,{fetch:async(_,options)=>result(JSON.parse(JSON.parse(options.body).messages[1].content))});const done=await resumed.translate(source);assert.equal(done.cachedSegments,record.translated);assert.equal(done.translatedSegments,160);
});

test('a 401 failure does not erase already cached later batches or report unattempted content as validated',async()=>{
 const root=dir(),source={type:'doc',content:Array.from({length:40},(_,i)=>p('Value 12% '+i))};
 const service=new AiService(root,secure,{fetch:async(_,options)=>{
  const b=JSON.parse(options.body),input=JSON.parse(b.messages[1].content);
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({items:input.map(i=>({id:i.id,spans:[i.id==='t0'?'wrong 13%':'译'+i.spans[0]]}))})}}]});
 }});await service.save(config);const partial=await service.translate(source);assert.equal(partial.translatedSegments,39);
 const denied=new AiService(root,secure,{fetch:async()=>new Response('',{status:401})});
 const paused=await denied.translate(source,undefined,[],{selectedIds:['t0']});assert.equal(paused.requests,1);assert.equal(paused.translatedSegments,39);assert.equal(paused.pendingSegments.length,1);assert.equal(paused.validation.status,'paused');assert.match(plain(paused.content.content[39]),/^译/);
});

test('existing blank table columns do not trigger unrelated PDF layout failure during text translation',async()=>{
 const service=new AiService(dir(),secure,{fetch:async(_,options)=>result(JSON.parse(JSON.parse(options.body).messages[1].content))});await service.save(config);
 const source={type:'doc',content:[{type:'table',content:[{type:'tableRow',content:[{type:'tableCell',content:[p('Text 12%')]},{type:'tableCell',content:[{type:'paragraph'}]}]}]}]};
 const done=await service.translate(source);assert.equal(done.layoutBatches,0);assert.equal(done.requests,1);assert.deepEqual(done.content.content[0].content[0].content[1],source.content[0].content[0].content[1]);
});

test('temporary Windows file locks retry the atomic replacement and permanent errors remain visible',async()=>{
 const {renameWithRetry}=require('../electron/atomic-file.cjs');let calls=0;const delays=[];
 await renameWithRetry('temporary','target',{rename:async()=>{if(++calls<3)throw Object.assign(new Error('locked'),{code:'EPERM'});}},async ms=>delays.push(ms));
 assert.equal(calls,3);assert.deepEqual(delays,[40,80]);
 calls=0;await assert.rejects(renameWithRetry('temporary','target',{rename:async()=>{calls++;throw Object.assign(new Error('full'),{code:'ENOSPC'});}},async()=>{}),/full/);assert.equal(calls,1);
 calls=0;await assert.rejects(renameWithRetry('temporary','target',{rename:async()=>{calls++;throw Object.assign(new Error('locked'),{code:'EBUSY'});}},async()=>{}),/locked/);assert.equal(calls,6);
});

test('batches run four at a time while every batch is still validated and cached', async () => {
  let inFlight = 0, maxInFlight = 0, sent = 0, maxBatch = 0;
  const service = new AiService(dir(), secure, { fetch: async (_, options) => {
    const input = JSON.parse(JSON.parse(options.body).messages[1].content);
    inFlight += 1; maxInFlight = Math.max(maxInFlight, inFlight); sent += input.length;
    maxBatch = Math.max(maxBatch, input.length);
    await new Promise(resolve => setTimeout(resolve, 20));
    inFlight -= 1;
    return result(input);
  } });
  await service.save(config);
  const source = { type:'doc', content: Array.from({length:320},(_,i)=>p('Value 12% '+i)) };
  const done = await service.translate(source);
  assert.equal(done.translatedSegments, 320);
  assert.equal(done.unresolvedSegments.length, 0);
  assert.equal(sent, 320);
  assert.equal(maxInFlight, 4);
  assert.equal(maxBatch, 64);
  assert.equal(done.batches, 5);
  assert.equal(done.requests, done.batches);
});
