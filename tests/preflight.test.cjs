const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const planner=require('../electron/preflight.cjs'),{AiService}=require('../electron/ai.cjs');
const {assertSchema}=require('../electron/format-policy.cjs');
const unit=(id,x,y,text)=>({id,text,bbox:[x,y,x+180,y+10],font:{size:10},content:[{type:'text',text}]});
const page=()=>({page:1,width:600,height:800,image:'assets/page-0001.png',fingerprint:'source-v1',units:[unit('L1',30,100,'First left'),unit('R1',330,100,'First right'),unit('L2',30,114,'continues at 12%.'),unit('R2',330,114,'continues at 4%.')]});
const region=(ids,box,role='body')=>({ids,bbox:box,role,level:role==='heading'?2:0});
const plan=()=>({page:1,section:'Analysis',issues:[],regions:[region(['L1','L2'],[30,100,210,124]),region(['R1','R2'],[330,100,510,124])]});
test('preflight enforces complete unique coverage, original columns and strict coordinate schema',()=>{
  assert.equal(planner.validate(page(),plan()).regions.length,2);assertSchema({pages:[plan()]},planner.schema());
  for(const regions of [plan().regions.slice(0,1),[plan().regions[0],plan().regions[0]],[region(['L1','R1'],[30,100,510,110]),region(['L2','R2'],[30,114,510,124])],page().units.map(u=>region([u.id],u.bbox))])assert.throws(()=>planner.validate(page(),{...plan(),regions}));
  assert.throws(()=>planner.validate(page(),{...plan(),issues:['unreadable']}));
});
test('mixed author page keeps body and unsafe exclusions; methods and chart sources remain necessary',()=>{
 const p=page();p.units.push(unit('author',330,40,'Economist user@example.com'));
 const v={...plan(),regions:[...plan().regions,region(['author'],p.units.at(-1).bbox,'author')]};
 assert.equal(planner.validate(p,v).excluded,1);assert.equal(planner.validate(p,v,{ignoreContacts:false}).excluded,0);
 const title={...page(),units:[{...unit('title',30,20,'China Economic Perspectives'),font:{size:18}},...page().units]};assert.equal(planner.validate(title,{...plan(),regions:[region(['title'],title.units[0].bbox,'publication'),...plan().regions]}).excluded,0);
 const wrong=structuredClone(v);wrong.regions[0].role='author';assert.equal(planner.validate(p,wrong).regions[0].role,'unknown');
 for(const text of ['Appendix: methodology','Source: essential data','来源：调查数据','单位：百分比']){
  const q={...page(),units:[unit('note',30,10,text)]};assert.equal(planner.validate(q,{...plan(),regions:[region(['note'],q.units[0].bbox,'publication')]}).excluded,0);
 }
});
test('legal exclusion needs independent evidence and cannot absorb adjacent analytical prose',()=>{
 const p={...page(),units:[unit('legal',30,100,'Copyright. All rights reserved. This report is confidential.')]};
 const v={...plan(),regions:[region(['legal'],p.units[0].bbox,'legal')]};assert.equal(planner.validate(p,v).excluded,1);
 p.units[0].text+=' Our forecast is 12% growth.';assert.equal(planner.validate(p,v).excluded,0);
});
test('a disclosure region is judged against its page, not only its own wording',()=>{
 const short='The publication is registered with the local authority.';
 const boiler=[unit('b1',30,40,'This report is confidential and may not be redistributed.'),
               unit('b2',30,60,'No warranty is given for the accuracy of the data herein.'),
               unit('b3',30,80,'Distribution of this material is restricted to professional clients.'),
               unit('b4',30,100,short)];
 const disclosure={...page(),units:[unit('h',30,20,'Disclosure Appendix'),...boiler]};
 const disclosurePlan={page:1,section:'Disclosure',issues:[],regions:[region(['h'],[30,20,210,30],'heading'),...boiler.map(u=>region([u.id],u.bbox,'legal'))]};
 // One keyword is enough when the page itself is boilerplate: the paragraph
 // above it supplies the context the line alone does not.
 assert.equal(planner.validate(disclosure,disclosurePlan).excluded,4);
 assert.equal(planner.validate(disclosure,disclosurePlan).regions[4].role,'legal');
 // The same line on an analytical page is not discarded.
 const analytic={...page(),units:[unit('body',30,40,'Economic growth should accelerate next year.'),unit('d',30,60,short)]};
 const analyticPlan={page:1,section:'Analysis',issues:[],regions:[region(['body'],[30,40,210,50]),region(['d'],[30,60,210,70],'legal')]};
 assert.equal(planner.validate(analytic,analyticPlan).regions[1].role,'unknown');
 assert.equal(planner.validate(analytic,analyticPlan).excluded,0);
});

test('chart crop cannot overlap adjacent body or turn analytical text into an image',()=>{
 const p=page(),v=plan();v.regions.unshift(region([],[20,90,520,150],'figure'));assert.throws(()=>planner.validate(p,v),/覆盖/);
 const q={...page(),units:[unit('analysis',30,100,'We expect growth to accelerate in coming quarters, and our forecast assumes that consumption will continue increasing.')]};
 assert.throws(()=>planner.validate(q,{...plan(),regions:[region(['analysis'],[20,90,230,200],'figure')]}),/正文/);
 const label={...page(),units:[unit('label',30,100,'12%')]};assert.deepEqual(planner.validate(label,{...plan(),regions:[region(['label'],[32,101,209,150],'figure')]}).regions[0].bbox,[30,100,210,150]);
});
async function service(fetch){const root=path.join(__dirname,'../tmp/preflight-unit',Date.now()+'-'+Math.random());const s=new AiService(root,{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()},{fetch});await s.save({enabled:true,baseUrl:'https://api.deepseek.com',model:'deepseek-flash',visionMode:'auto',apiKey:'fake'});return {s,cache:path.join(root,'cache')};}
test('batched inspection uses one image per page, never rewrites source and reuses checked cache',async()=>{
 let calls=0;const {s,cache}=await service(async(_,o)=>{calls++;const b=JSON.parse(o.body);assert.equal(b.messages[1].content.length,2);const data=JSON.parse(b.messages[1].content[0].text);assert.ok(data.documentMap);assert.equal(data.pages.length,1);return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({pages:[plan()]})}}],usage:{prompt_tokens:100,completion_tokens:20}});});
 const inspection={sourceHash:'pdf-v1',pages:[page()]};const a=await s.preflight(inspection,async()=>['image'],cache);assert.equal(a.requests,1);assert.equal(a.usage.prompt_tokens,100);assert.equal(a.pages[0].status,'accepted');
 const b=await s.preflight(inspection,async()=>{throw Error('cache must not load images');},cache);assert.equal(b.cachedPages,1);assert.equal(b.requests,0);assert.equal(calls,1);
 const c=await s.preflight(inspection,async()=>{throw Error('protected');},cache,{},()=>{},new Set([1]));assert.equal(c.pages[0].status,'protected');assert.equal(calls,1);
});
test('invalid batch stops further requests; bad page plans preserve local content without automatic retries',async()=>{
 let calls=0;const {s,cache}=await service(async()=>{calls++;return new Response('',{status:401});});
 // Six page batches, three requests in flight: a hard failure stops scheduling,
 // so only the in-flight window is ever billed and every page still resolves.
 const inspection={sourceHash:'pdf-v1',pages:Array.from({length:25},(_,i)=>({...page(),page:i+1}))};const a=await s.preflight(inspection,async()=>['image'],cache);assert.equal(calls,3);assert.equal(a.pages.length,25);assert.ok(a.pages.every(p=>p.status==='local'));
 const invalid=await service(async()=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({pages:[{...plan(),regions:[]}]})}}]}));const b=await invalid.s.preflight({sourceHash:'x',pages:[page()]},async()=>['image'],invalid.cache);assert.equal(b.requests,1);assert.equal(b.pages[0].status,'local');
});
test('accepted and excluded pages never enter downstream visual requests, and fine review has a hard request cap',async()=>{
 let calls=0;const {s,cache}=await service(async()=>{calls++;return Response.json({choices:[{finish_reason:'stop',message:{content:'{"groups":[],"issues":[]}'}}],usage:{prompt_tokens:100,completion_tokens:10}});});
 const p=page(),d={id:'test',english:{type:'doc',content:[]},blocks:[],warnings:[],auxiliary:[],sourceLedger:[{...p,preflightAccepted:true,risks:['multiple-columns']}],readingAudit:{bodyPages:[],excludedPages:[]}};
 await s.reviewLayout(d,async()=>{throw Error('excluded image must not be loaded');},cache,()=>{},{maxRequests:2});assert.equal(calls,0);
 d.sourceLedger=Array.from({length:5},(_,i)=>({...p,page:i+1,risks:['multiple-columns']}));
 d.preflightAudit={usage:{prompt_tokens:500,completion_tokens:50,requests:3,models:['deepseek-flash'],cost:{priced:3,unpriced:0,total:0.01}}};
 const held=structuredClone(d.preflightAudit.usage);
 const r=await s.reviewLayout(d,async()=>['image'],cache,()=>{},{maxRequests:2});
 assert.equal(calls,2);assert.equal(r.visualAudit.requests,2);
 // The review returns the whole document: its own meter must not reach the preflight record.
 assert.equal(r.visualAudit.usage.requests,2);assert.deepEqual(r.preflightAudit.usage,held);
});
test('full document batching is bounded to four pages and protected spans propagate',()=>{
 assert.deepEqual(planner.batches(Array.from({length:9},()=>page())).map(p=>p.length),[4,4,1]);
 const {guardedPages}=require('../electron/preflight-flow.cjs');const n={type:'paragraph',attrs:{page:1,sourceIds:['a','b']},content:[{type:'text',text:'edited'}]};
 assert.deepEqual([...guardedPages({english:{content:[n]},blocks:[{id:'a',page:1},{id:'b',page:2}]})].sort(),[1,2]);
});
test('rebuilding a protected page preserves its complete approved column order, not only the marked sentence',()=>{
 const {rebuild}=require('../electron/preflight-flow.cjs'),{semanticHash,VERSION}=require('../electron/reading.cjs'),{hash}=require('../electron/cleanup.cjs');
 const blocks=[...page().units].map(u=>({...u,page:1,kind:'text'}));
 const node=u=>({type:'paragraph',attrs:{page:1,blockId:u.id},content:[{type:'text',text:u.text}]});
 const original=[blocks[0],blocks[2],blocks[1],blocks[3]].map(node);
 const doc={id:'fixture',english:{type:'doc',content:structuredClone(original)},blocks,auxiliary:[],readingBaseline:original.map(n=>({key:n.attrs.blockId,hash:hash(n),semanticHash:semanticHash(n)}))};
 doc.english.content[0].content[0].marks=[{type:'highlight'}];
 const extraction={readingVersion:VERSION,readingContent:{type:'doc',content:blocks.map(node)},blocks,auxiliary:[],readingAudit:{bodyPages:[1],excludedPages:[],retained:{figures:0,tables:0,textBlocks:4}}};
 assert.deepEqual(rebuild(doc,extraction).english,doc.english);
});
test('preflight cancellation never publishes a partial accepted plan',async()=>{
 let started;const ready=new Promise(resolve=>started=resolve);
 const {s,cache}=await service((_,o)=>new Promise((resolve,reject)=>{o.signal.addEventListener('abort',()=>reject(Error('abort')));started();}));
 const pending=s.preflight({sourceHash:'x',pages:[page()]},async()=>['image'],cache);await ready;s.cancel();await assert.rejects(pending,/取消/);
});

test('truncated preflight outputs still record provider-reported consumption',async()=>{
 const {s,cache}=await service(async()=>Response.json({choices:[{finish_reason:'length',message:{content:'{unfinished'}}],usage:{prompt_tokens:200,completion_tokens:300}}));
 const r=await s.preflight({sourceHash:'x',pages:[page()]},async()=>['image'],cache);assert.equal(r.pages[0].status,'local');assert.equal(r.usage.prompt_tokens,200);assert.equal(r.usage.completion_tokens,300);assert.equal(r.usage.cache_miss_tokens,200);assert.equal(r.requests,1);
});

test('local disclosure exclusions never consume page budget or enter prompts, images or cache',async()=>{
 let calls=0;const loaded=[];
 const {s,cache}=await service(async(_,o)=>{calls++;const b=JSON.parse(o.body),data=JSON.parse(b.messages[1].content[0].text);assert.equal(data.documentMap.length,1);assert.equal(data.pages.length,1);assert.ok(!JSON.stringify(b).includes('SECRET DISCLOSURE'));return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({pages:[plan()]})}}]});});
 await s.save({...await s.raw(),visionMaxPages:1});
 const p=page();p.localExcluded=[unit('private',30,600,'SECRET DISCLOSURE')];
 const excluded={...page(),page:2,localExcludedPage:true,units:[],localExcluded:[unit('private',30,600,'SECRET DISCLOSURE')]};
 const r=await s.preflight({sourceHash:'filtered',pages:[excluded,p]},async p=>{loaded.push(p.page);return ['masked-image'];},cache);
 assert.equal(calls,1);assert.deepEqual(loaded,[1]);assert.deepEqual(r.excludedPages,[2]);assert.equal(r.pages.find(p=>p.page===2).status,'excluded');
 const empty=await s.preflight({sourceHash:'all-excluded',pages:[excluded]},()=>{throw Error('must not load image');},cache);assert.equal(empty.requests,0);
});

test('figure crops cannot reintroduce locally excluded disclosure text',()=>{
 const p=page();p.excludedRegions=[[30,300,500,320]];
 assert.throws(()=>planner.validate(p,{...plan(),regions:[...plan().regions,region([],[0,250,550,400],'figure')]}),/披露附录/);
});
