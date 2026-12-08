const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {catalog,contextFor,validateReply,applyEdits,nodeText}=require('../electron/assistant.cjs');
const {previewCleanup,applyCleanup,archiveNodes,restoreAuxiliary,hash}=require('../electron/cleanup.cjs');
const {AiService,applyGroups}=require('../electron/ai.cjs');
const p=(text,id='p',page=1)=>({type:'paragraph',attrs:{page,blockId:id},content:[{type:'text',text}]});
const doc=()=>({id:'test',english:{type:'doc',content:[p('Revenue grew 12% in 2025.','p0'),p('Analyst contact: research@example.com','p1')]},chinese:null,comments:[],blocks:[{id:'p0',page:1,kind:'text',text:'Revenue grew 12% in 2025.',bbox:[40,100,300,115]},{id:'p1',page:1,kind:'text',text:'Analyst contact: research@example.com',bbox:[40,700,300,712]}]});
const secure={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from('sealed:'+s),decryptString:b=>b.toString().slice(7)};
const request=(message='解释收入',action='ask',scope='document')=>({language:'english',message,action,scope,page:1,selectedIds:[]});
const response=(id,quote,edits=[])=>({answer:'收入增长12%。',noEvidence:false,citations:[{id,quote}],edits});
test('cleanup previews preserve edited/annotated text and graph structure, restore exactly once, reject stale previews',()=>{
 const original=doc();original.english.content.push({type:'table',content:[]});
 const plan={regions:[{kind:'contact',page:1,bbox:[40,700,300,712],reason:'contact'}]};
 const preview=previewCleanup(original,plan);assert.equal(preview.candidates[0].eligible,true);
 const cleaned=applyCleanup(original,preview,[preview.candidates[0].id]);assert.equal(cleaned.english.content.length,2);assert.equal(cleaned.english.content[1].type,'table');
 const restored=restoreAuxiliary(cleaned,cleaned.auxiliary[0].id);assert.deepEqual(restored.english,original.english);assert.throws(()=>restoreAuxiliary(restored,restored.auxiliary[0].id),/已恢复/);
 const edited=structuredClone(original);edited.english.content[1].content[0].text+=' edited';assert.equal(previewCleanup(edited,plan).candidates[0].eligible,false);assert.throws(()=>applyCleanup(edited,preview,[preview.candidates[0].id]),/变化/);
 original.english.content[1].content[0].marks=[{type:'annotation',attrs:{id:'note'}}];assert.equal(previewCleanup(original,plan).candidates[0].eligible,false);
});
test('verified headings survive AI plans and heading repair preserves source text',()=>{
 const original=doc();const preview=previewCleanup(original,{headings:[{id:'p0',level:3}],regions:[]});
 const fixed=applyCleanup(original,preview,['heading-0']);assert.equal(fixed.english.content[0].type,'heading');assert.equal(fixed.english.content[0].attrs.sourceHeading,true);
 const unit={id:'u0',node:fixed.english.content[0],fixed:false};assert.equal(applyGroups(fixed.english,[unit],[{ids:['u0'],kind:'paragraph'}]).content[0].type,'heading');
});
test('citations must be exact source excerpts, and necessary body cannot be excluded',()=>{
 const original=doc(),context=contextFor(original,request()),id=context.passages[0].id;
 assert.equal(validateReply(response(id,'Revenue grew'),context,'ask',{}).citations[0].page,1);
 assert.throws(()=>validateReply(response(id,'Invented sentence'),context,'ask',{}),/引用/);
 assert.throws(()=>validateReply({...response(id,'Revenue grew'),citations:[]},context,'ask',{}),/缺少/);
 const editing=contextFor(original,request('改写','edit'));
 assert.throws(()=>validateReply(response(id,'Revenue grew',[{id,kind:'exclude',spans:[],reason:'drop body'}]),editing,'edit',{}),/必要正文/);
 // A changed figure is reported on the proposal instead of discarding it: the
 // reader asked for free editing and still previews every edit before applying.
 const renumbered=validateReply(response(id,'Revenue grew',[{id,kind:'replace',spans:['Revenue grew 13% in 2025.'],reason:'rewrite'}]),editing,'edit',{});
 assert.equal(renumbered.edits.length,1);assert.deepEqual(renumbered.edits[0].warnings.map(w=>w.kind),['translation-numbers']);assert.match(renumbered.edits[0].warnings[0].message,/12%/);assert.match(renumbered.edits[0].warnings[0].message,/13%/);
 original.english.content[0]=p('Note: Series are seasonally adjusted.','p0');
 const required=contextFor(original,request('移出附注','edit')),note=required.passages[0];
 assert.throws(()=>validateReply(response(note.id,'seasonally adjusted',[{id:note.id,kind:'exclude',spans:[],reason:'note'}]),required,'edit',{}),/口径/);
});
test('AI patch preview is immutable, preserves marks, and applying rejects edited documents',()=>{
 const original=doc();original.english.content[0].content[0].marks=[{type:'bold'},{type:'highlight'}];
 const context=contextFor(original,request('改写这段','edit')),id=context.passages[0].id;
 const result=validateReply(response(id,'Revenue grew',[{id,kind:'replace',spans:['In 2025, revenue rose 12%.'],reason:'改善措辞'}]),context,'edit',{});
 const message={id:'reply',role:'assistant',language:'english',documentHash:hash(original.english),...result};original.chat=[message];
 const applied=applyEdits(original,message,[id]);assert.equal(original.english.content[0].content[0].text,'Revenue grew 12% in 2025.');assert.equal(applied.english.content[0].content[0].text,'In 2025, revenue rose 12%.');assert.deepEqual(applied.english.content[0].content[0].marks,original.english.content[0].content[0].marks);
 assert.throws(()=>applyEdits(applied,message,[id]),/发生变化/);
});
test('document retrieval discloses partial coverage; chapter and selection do not include unrelated notes',()=>{
 const original=doc();original.notes='private note';original.comments=[{body:'private comment'}];
 original.english.content=Array.from({length:40},(_,i)=>p('Section '+i+' '+('market '.repeat(150)), 'p'+i,i+1));
 const context=contextFor(original,request('Section 30'));assert.equal(context.truncated,true);assert.ok(context.includedBlocks<context.selectedBlocks);assert.doesNotMatch(JSON.stringify(context),/private note|private comment/);
 const all=catalog(original,'english');const selected=contextFor(original,{...request('解释','ask','selection'),selectedIds:[all[30].id]});assert.equal(selected.passages.length,1);assert.equal(selected.passages[0].page,31);
 const summary=contextFor(original,request('总结整篇'));assert.equal(summary.truncated,false);assert.equal(summary.includedBlocks,40);
});
test('full-document summaries read every chunk, use strict assistant schema and reject corrupt API citations',async()=>{
 const calls=[];const service=new AiService(path.join(__dirname,'..','tmp','assistant-unit',Date.now().toString()),secure,{fetch:async(_,options)=>{
  const body=JSON.parse(options.body),input=JSON.parse(body.messages[1].content);calls.push({body,input});
  const first=input.passages[0];const value=response(first.id,first.text.slice(0,40));value.answer='分段内容';
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
 }});
 await service.save({enabled:true,provider:'custom',baseUrl:'https://example.com',model:'mock',apiKey:'fake',structuredOutput:'schema'});
 const original=doc();original.english.content=Array.from({length:30},(_,i)=>p(('Unique part '+i+' '+ 'market '.repeat(130)),'p'+i,i+1));
 const result=await service.converse(original,request('总结整篇文档'));
 assert.equal(result.coverage.includedBlocks,30);assert.equal(result.coverage.truncated,false);assert.equal(result.coverage.method,'分段阅读与汇总');assert.ok(calls.length>2);assert.equal(calls[0].body.response_format.json_schema.name,'reader_assistant');
 const read=new Set(calls.slice(0,-1).flatMap(c=>c.input.passages.map(p=>p.index)));assert.equal(read.size,30);
 assert.equal(original.chat,undefined);assert.equal(service.controller,null);
});
test('Chinese questions over long English documents plan bilingual concepts before retrieval',async()=>{
 const calls=[];const service=new AiService(path.join(__dirname,'..','tmp','assistant-unit','bilingual-'+Date.now()),secure,{fetch:async(_,options)=>{
  const body=JSON.parse(options.body),input=JSON.parse(body.messages[1].content);calls.push({body,input});
  const value=body.response_format.json_schema.name==='reader_retrieval'?{terms:['pessimism','悲观']}:response(input.passages.find(p=>p.text.includes('pessimism')).id,'pessimism');
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
 }});
 await service.save({enabled:true,provider:'custom',baseUrl:'https://example.com',model:'mock',apiKey:'fake',structuredOutput:'schema'});
 const original=doc();original.english.content=Array.from({length:40},(_,i)=>p(('Part '+i+' '+(i===35?'pessimism ':'')+'market '.repeat(100)),'p'+i,i+1));
 const result=await service.converse(original,request('为什么现在如此悲观？'));
 assert.equal(calls.length,2);assert.equal(calls[0].body.response_format.json_schema.name,'reader_retrieval');assert.ok(calls[1].input.passages.some(p=>p.index===35));assert.equal(result.citations[0].page,36);assert.equal(result.coverage.truncated,true);
});

test('chained mergeNext joins a run of printed lines and never inserts a space in Chinese',()=>{
 const original={id:'chain',english:{type:'doc',content:[p('The Fed may raise','a'),p('rates again this','b'),p('year, said Waller.','c'),p('A new paragraph.','d')]},
  chinese:{type:'doc',content:[p('美联储可能','a'),p('再次加息','b'),p('，沃勒表示。','c')]},blocks:[]};
 const context=contextFor(original,{...request('合并句中断行','edit')});
 const ids=context.passages.map(item=>item.id);
 const plan={answer:'合并了印刷换行。',noEvidence:false,citations:[{id:ids[0],quote:'The Fed may raise'}],
  edits:[{id:ids[0],kind:'mergeNext',spans:[],reason:'印刷换行'},{id:ids[1],kind:'mergeNext',spans:[],reason:'印刷换行'}]};
 const result=validateReply(plan,context,'edit',{});
 const message={id:'r',role:'assistant',text:result.answer,language:'english',documentHash:hash(original.english),...result};
 original.chat=[message];
 const applied=applyEdits(original,message,ids.slice(0,2));
 assert.equal(applied.english.content.length,2);
 assert.equal(applied.english.content[0].content.map(n=>n.text||'').join(''),'The Fed may raise rates again this year, said Waller.');
 const zh=contextFor(original,{...request('合并句中断行','edit'),language:'chinese'});
 const zhIds=zh.passages.map(item=>item.id);
 const zhPlan=validateReply({answer:'合并。',noEvidence:false,citations:[{id:zhIds[0],quote:'美联储可能'}],edits:[{id:zhIds[0],kind:'mergeNext',spans:[],reason:'印刷换行'},{id:zhIds[1],kind:'mergeNext',spans:[],reason:'印刷换行'}]},zh,'edit',{});
 const zhMessage={id:'z',role:'assistant',text:zhPlan.answer,language:'chinese',documentHash:hash(original.chinese),...zhPlan};
 original.chat=[message,zhMessage];
 const zhApplied=applyEdits(original,zhMessage,zhIds.slice(0,2));
 assert.equal(zhApplied.chinese.content.length,1);
 assert.equal(zhApplied.chinese.content[0].content.map(n=>n.text||'').join(''),'美联储可能再次加息，沃勒表示。');
});
test('whole-document edits run in parts, keep full coverage and report nothing lost',async()=>{
 const calls=[];const service=new AiService(path.join(__dirname,'..','tmp','assistant-unit','edit-'+Date.now()),secure,{fetch:async(_,options)=>{
  const body=JSON.parse(options.body),input=JSON.parse(body.messages[1].content);calls.push(input);
  const passages=input.passages.filter(item=>item.editable&&item.type==='paragraph'),edits=[];
  for(let i=0;i<passages.length-1;i++) if(!/[.]$/.test(passages[i].text.trim())) edits.push({id:passages[i].targetId,kind:'mergeNext',spans:[],reason:'合并印刷换行'});
  const value={answer:'已合并本部分的印刷换行。',noEvidence:false,citations:[{id:passages[0].id,quote:passages[0].text.slice(0,20)}],edits};
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
 }});
 await service.save({enabled:true,provider:'custom',baseUrl:'https://example.com',model:'mock',apiKey:'fake',structuredOutput:'schema'});
 const original={id:'wide',english:{type:'doc',content:Array.from({length:40},(_,i)=>p('Line '+i+' '+('market '.repeat(60)),'p'+i))},blocks:[]};
 const result=await service.converse(original,{...request('整篇合并句中断行','edit')});
 assert.equal(calls.length,2);
 assert.equal(result.coverage.method,'分段提出修改');
 assert.equal(result.coverage.includedBlocks,40);
 assert.equal(result.coverage.truncated,false);
 assert.equal(result.coverage.failed,0);
 assert.match(result.answer,/第 1\/2 部分/);
 assert.ok(result.edits.length>30);
 const message={id:'r',role:'assistant',text:result.answer,language:'english',documentHash:hash(original.english),...result};
 original.chat=[message];
 const applied=applyEdits(original,message,result.edits.map(edit=>edit.id));
 assert.equal(applied.english.content.length,2);
 const plain_=text=>text.replace(/\s+/g,'');
 assert.equal(plain_(applied.english.content.map(node=>nodeText(node)).join('')),plain_(original.english.content.map(node=>nodeText(node)).join('')));
});
test('local line merge joins only what punctuation settles and keeps every character',()=>{ const lineMerge=require('../electron/line-merge.cjs');
 const original={id:'merge',english:{type:'doc',content:[
  p('MACRO SIGNPOSTS','m0'),
  p('The Fed may raise rates','m1'),
  p('again this year, said Waller.','m2'),
  p('A 50-basis-','m3'),
  p('point move is on the table.','m4'),
  {type:'heading',attrs:{page:1,blockId:'m5',level:2},content:[{type:'text',text:'Key takeaways'}]},
  p('Body sentence without a stop','m6'),
  p('• next bullet','m7'),
  p('AUTHOR NAME','m8'),
  p('11/10/2026 | 6 min read','m9'),
  p('Chart caption without a stop','m10'),
  p('Source: Federal Reserve.','m11')
 ]},blocks:[]};
 const plan=lineMerge.preview(original,'english');
 assert.deepEqual(plan.paragraphs.map(item=>item.after),[ 'The Fed may raise rates again this year, said Waller.','A 50-basis-point move is on the table.' ]);
 assert.equal(plan.paragraphsBefore,11);assert.equal(plan.paragraphsAfter,9);
 assert.throws(()=>lineMerge.apply(original,'english','stale'),/变化/);
 const out=lineMerge.apply(original,'english',plan.sourceHash);
 assert.equal(out.merged,2);
 const text=node=>node.content.map(child=>child.text||'').join('');
 const lines=out.doc.english.content.map(text);
 assert.ok(lines.includes('The Fed may raise rates again this year, said Waller.'));
 assert.ok(lines.includes('A 50-basis-point move is on the table.'));
 assert.ok(lines.includes('• next bullet'));
 assert.ok(lines.includes('11/10/2026 | 6 min read'));
 assert.equal(out.doc.english.content.filter(node=>node.type==='heading').length,1);
 assert.equal(original.english.content.length,12);
});
// The screenshot case: a printed continuation line was left outside the list it
// belongs to, on both sides. The list is editable now, and one mergePrev puts
// the line back where it came from in each language.
const listed=(words,blockId)=>({type:'paragraph',attrs:{page:1,...(blockId?{blockId}:{})},content:[{type:'text',text:words}]});
const listDoc=()=>({
 id:'list',blocks:[],chat:[],
 english:{type:'doc',content:[
  listed('Yet despite that volatility:','h1'),
  {type:'bulletList',content:[
   {type:'listItem',content:[listed('First, oil prices have come down.','li1')]},
   {type:'listItem',content:[listed('Second, credit spreads tighten since','li2')]}
  ]},
  listed('then on both sides of the Atlantic.','cont'),
  listed('So that helped the S&P 500.','after')
 ]},
 chinese:{type:'doc',content:[
  listed('然而，尽管存在这种波动：','h1'),
  {type:'bulletList',content:[
   {type:'listItem',content:[listed('首先，油价已大幅回落。','li1')]},
   {type:'listItem',content:[listed('其次，信用利差自','li2')]}
  ]},
  listed('那以后，大西洋两岸均已收窄。','cont'),
  listed('因此，这帮助标普500指数。','after')
 ]}
});
test('list items are catalogued as editable passages with their container position',()=>{
 const original=listDoc(),all=catalog(original,'english');
 assert.equal(all.length,5);
 const second=all.find(item=>item.text.startsWith('Second'));
 assert.equal(second.editable,true);assert.deepEqual(second.list,{type:'bullet',item:2,items:2});assert.deepEqual(second.path,[1,1,0]);
 const continuation=all.find(item=>item.text.startsWith('then on'));
 assert.equal(continuation.prevType,'bulletList');
 assert.equal(contextFor(original,{...request('统一格式','edit')}).passages.every(item=>item.editable),true);
});
test('mergePrev returns a stranded continuation line to the last list item on both sides',()=>{
 const original=listDoc(),context=contextFor(original,request('把续句并回列表','edit'));
 const target=context.passages.find(item=>item.text.startsWith('then on'));
 const plan=validateReply(response(target.id,'then on both sides',[{id:target.id,kind:'mergePrev',spans:[],role:null,reason:'续句应属上一条列表项'}]),context,'edit',{});
 assert.equal(plan.edits[0].structure,'段落 → 并入上一条列表项');
 const message={id:'m',role:'assistant',text:plan.answer,language:'english',documentHash:hash(original.english),...plan};
 original.chat=[message];
 const applied=applyEdits(original,message,[target.id]);
 assert.equal(applied.english.content.length,3);
 const merged=applied.english.content[1].content[1].content[0].content.map(n=>n.text).join('');
 assert.equal(merged,'Second, credit spreads tighten since then on both sides of the Atlantic.');
 assert.equal(applied.chinese.content.length,3);
 const zh=applied.chinese.content[1].content[1].content[0].content.map(n=>n.text).join('');
 assert.equal(zh,'其次，信用利差自那以后，大西洋两岸均已收窄。');
 assert.notEqual(applied.chineseStale,true);
 assert.equal(original.english.content.length,4);
});
test('toList and toParagraph change the block type without touching a word',()=>{
 const original=listDoc(),context=contextFor(original,request('这段应是列表','edit'));
 const target=context.passages.find(item=>item.text.startsWith('So that'));
 const toList=validateReply(response(target.id,'helped',[{id:target.id,kind:'toList',spans:[],role:null,reason:'与前文列表同层'}]),context,'edit',{});
 const listMessage={id:'l',role:'assistant',text:'',language:'english',documentHash:hash(original.english),...toList};
 original.chat=[listMessage];
 const listed_=applyEdits(original,listMessage,[target.id]);
 assert.equal(listed_.english.content.at(-1).type,'bulletList');
 assert.equal(listed_.english.content.at(-1).content[0].content[0].type,'paragraph');
 assert.equal(nodeText(listed_.english.content.at(-1)).trim(),'So that helped the S&P 500.');
 assert.equal(listed_.chinese.content.at(-1).type,'bulletList');
 // The same list, back to paragraphs, keeps every item in order.
 const again=structuredClone(listed_),ctx=contextFor(again,request('列表改回段落','edit'));
 const item=ctx.passages.find(p=>p.text.startsWith('First'));
 const down=validateReply(response(item.id,'prices',[{id:item.id,kind:'toParagraph',spans:[],role:null,reason:'不该是列表'}]),ctx,'edit',{});
 const downMessage={id:'d',role:'assistant',text:'',language:'english',documentHash:hash(again.english),...down};
 again.chat=[downMessage];
 const flat=applyEdits(again,downMessage,[item.id]);
 assert.equal(flat.english.content[1].type,'paragraph');
 assert.equal(flat.english.content[2].type,'paragraph');
 assert.equal(nodeText(flat.english.content[1]).trim(),'First, oil prices have come down.');
 assert.equal(nodeText(flat.english.content[2]).trim(),'Second, credit spreads tighten since');
 assert.equal(flat.chinese.content[1].type,'paragraph');
 assert.equal(nodeText(flat.chinese.content[1]).trim(),'首先，油价已大幅回落。');
});
test('setRole mirrors a hanging-indent role onto the translation',()=>{
 const original=listDoc(),context=contextFor(original,request('这段改成缩进样式','edit'));
 const target=context.passages.find(item=>item.text.startsWith('So that'));
 const plan=validateReply(response(target.id,'helped',[{id:target.id,kind:'setRole',spans:[],role:'list',reason:'与原页悬挂缩进一致'}]),context,'edit',{});
 const message={id:'r',role:'assistant',text:'',language:'english',documentHash:hash(original.english),...plan};
 original.chat=[message];
 const applied=applyEdits(original,message,[target.id]);
 assert.equal(applied.english.content[3].attrs.readingRole,'list');
 assert.equal(applied.chinese.content[3].attrs.readingRole,'list');
 assert.throws(()=>validateReply(response(target.id,'helped',[{id:target.id,kind:'setRole',spans:[],role:'centered',reason:'x'}]),context,'edit',{}),/角色/);
});
test('structural edits refuse targets that would cross a list item or a missing neighbour',()=>{
 const original=listDoc(),context=contextFor(original,request('调整','edit'));
 const item=context.passages.find(p=>p.text.startsWith('First'));
 assert.throws(()=>validateReply(response(item.id,'prices',[{id:item.id,kind:'toList',spans:[],role:null,reason:'x'}]),context,'edit',{}),/顶层/);
 const first=context.passages[0];
 assert.throws(()=>validateReply(response(first.id,'volatility',[{id:first.id,kind:'mergePrev',spans:[],role:null,reason:'x'}]),context,'edit',{}),/前面/);
 assert.throws(()=>validateReply(response(item.id,'prices',[{id:item.id,kind:'exclude',spans:[],role:null,reason:'x'}]),context,'edit',{}),/顶层/);
});
test('decorative Markdown in a replacement is stripped and reported instead of dropping the proposal',()=>{
 const original=listDoc(),context=contextFor(original,request('给这段加项目符号','edit'));
 const target=context.passages.find(p=>p.text.startsWith('First'));
 const id=target.id;
 const result=validateReply(response(id,'prices',[{id,kind:'replace',spans:['- First, oil prices have come down.'],reason:'加项目符号'}]),context,'edit',{});
 assert.equal(result.edits[0].spans[0],'First, oil prices have come down.');
 assert.deepEqual(result.edits[0].warnings.map(w=>w.kind),['format-markup']);
 assert.equal(result.edits[0].structure,null);
});
test('split cuts a top-level paragraph at a unique anchor and keeps every character',()=>{
 const original={id:'split',blocks:[],chat:[],english:{type:'doc',content:[listed('First sentence here. Second sentence follows.','a')]},chinese:{type:'doc',content:[listed('第一句。第二句接着。','a')]}};
 const context=contextFor(original,request('这段拆成两段','edit')),target=context.passages[0];
 const plan=validateReply(response(target.id,'First sentence',[{id:target.id,kind:'split',spans:[],role:null,anchor:'First sentence here.',reason:'句子后另起一段'}]),context,'edit',{});
 assert.equal(plan.edits[0].structure,'段落 → 拆成两段');
 const message={id:'s',role:'assistant',text:'',language:'english',documentHash:hash(original.english),...plan};
 original.chat=[message];
 const out=applyEdits(original,message,[target.id]);
 assert.equal(out.english.content.length,2);
 assert.equal(nodeText(out.english.content[0]).trim(),'First sentence here.');
 assert.equal(nodeText(out.english.content[1]).trim(),'Second sentence follows.');
 assert.equal(out.english.content[1].attrs.blockId,'a-s1');
 // A cut point lives in one language's characters: the other side is reported,
 // never guessed.
 assert.deepEqual(out.chat[0].mirrorSkipped,['拆分点取决于本栏文字，译文栏请在对应句子后单独拆分']);
 assert.equal(out.chineseStale,true);
 assert.equal(out.chinese.content.length,1);
 assert.equal(original.english.content.length,1);
 assert.throws(()=>validateReply(response(target.id,'First sentence',[{id:target.id,kind:'split',spans:[],role:null,anchor:'sentence',reason:'x'}]),context,'edit',{}),/多次/);
});
test('rewrite replaces the whole paragraph as a word-level change the reader must tick',()=>{
 const original=listDoc(),context=contextFor(original,request('把这段表述清一下','edit'));
 const target=context.passages.find(p=>p.text.startsWith('So that'));
 const plan=validateReply(response(target.id,'helped',[{id:target.id,kind:'rewrite',spans:['So that helped the S&P 500, after four declines.'],role:null,reason:'清理重复表述'}]),context,'edit',{});
 assert.equal(plan.edits[0].structure,'整段改写文字 · 需勾选确认');
 assert.deepEqual(plan.edits[0].warnings.map(w=>w.kind),['rewrite-text']);
 const message={id:'w',role:'assistant',text:'',language:'english',documentHash:hash(original.english),...plan};
 original.chat=[message];
 const out=applyEdits(original,message,[target.id]);
 assert.equal(nodeText(out.english.content[3]),'So that helped the S&P 500, after four declines.');
 assert.equal(out.chinese.content[3].attrs.blockId,'after');
 assert.equal(out.chineseStale,true);
 assert.throws(()=>validateReply(response(target.id,'helped',[{id:target.id,kind:'rewrite',spans:['a\nb'],reason:'x'}]),context,'edit',{}),/换行/);
 const cleared=validateReply(response(target.id,'helped',[{id:target.id,kind:'rewrite',spans:[''],reason:'删除乱码段落'}]),context,'edit',{});
 assert.equal(cleared.edits[0].after,'（整段清空）');
});
test('an empty replacement span deletes that fragment without leaving an empty text node',()=>{
 const original={id:'del',blocks:[],chat:[],english:{type:'doc',content:[{type:'paragraph',attrs:{page:1,blockId:'g'},content:[
  {type:'text',text:'Revenue grew '},{type:'text',text:'\ufffd\ufffd',marks:[{type:'bold'}]},{type:'text',text:'12% in 2025.'}
 ]}]},chinese:null};
 const context=contextFor(original,request('删掉乱码','edit')),target=context.passages[0];
 const plan=validateReply(response(target.id,'Revenue',[{id:target.id,kind:'replace',spans:['Revenue grew ','','12% in 2025.'],reason:'删除乱码'}]),context,'edit',{});
 const message={id:'g',role:'assistant',text:'',language:'english',documentHash:hash(original.english),...plan};
 original.chat=[message];
 const out=applyEdits(original,message,[target.id]);
 assert.equal(nodeText(out.english.content[0]),'Revenue grew 12% in 2025.');
 assert.equal(out.english.content[0].content.length,2);
 assert.throws(()=>validateReply(response(target.id,'Revenue',[{id:target.id,kind:'replace',spans:['','',''],reason:'x'}]),context,'edit',{}),/整段改写/);
});
