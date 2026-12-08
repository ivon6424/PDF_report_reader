const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {validate,protectedPages,schema}=require('../electron/visual.cjs');
const {hash}=require('../electron/cleanup.cjs');
const {semanticHash}=require('../electron/reading.cjs');
const {assertSchema}=require('../electron/format-policy.cjs');
const {AiService}=require('../electron/ai.cjs');
const secure={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
function unit(id,x,y,value,required=true){return {id,page:1,kind:'text',text:value,bbox:[x,y,x+180,y+10],font:{size:10},required,node:{type:'paragraph',attrs:{page:1,blockId:id},content:[{type:'text',text:value}]}};}
const fixture=()=>({page:1,width:600,height:800,image:'assets/page-0001.png',risks:['multiple-columns'],units:[unit('L1',30,100,'First left'),unit('R1',330,100,'First right'),unit('L2',30,114,'continues at 12%.'),unit('R2',330,114,'continues at 4%.')]});
const group=(ids,role='body',level=0)=>({ids,role,level});
const plan=()=>({groups:[group(['L1','L2']),group(['R1','R2'])],issues:[]});
function document(page=fixture()){
 const english={type:'doc',content:page.units.map(u=>u.node)};
 return {id:'fixture',english,blocks:page.units,sourceLedger:[page],auxiliary:[],warnings:[],readingAudit:{bodyPages:[1],excludedPages:[],preserved:[]},readingBaseline:english.content.map(n=>({key:n.attrs.blockId,hash:hash(n),semanticHash:semanticHash(n)}))};
}
test('visual plan fixes interleaved columns using original text and rejects missing, duplicate, invented and cross-column groups',()=>{
 const p=fixture(),checked=validate(p,plan());assert.equal(checked.nodes[0].content.map(n=>n.text).join(''),'First left continues at 12%.');
 for(const groups of [[group(['L1','L2'])],[group(['L1','L2']),group(['R1','R1','R2'])],[group(['L1','L2']),group(['R1','invented','R2'])],[group(['L1','R1']),group(['L2','R2'])],[group(['L2','L1']),group(['R1','R2'])]])assert.throws(()=>validate(p,{groups,issues:[]}));
 assert.throws(()=>validate(p,{groups:p.units.map(u=>group([u.id])),issues:[]}),/串接/);
 assert.throws(()=>validate(p,{...plan(),text:'invented'}));assertSchema(plan(),schema());
});
test('mixed cover retains data and headings; metadata exclusion requires independent evidence and respects preferences',()=>{
 const p=fixture();p.units.push({...unit('author',330,30,'Economist user@example.com',false),excludedHints:['author-block']});
 const v={...plan(),groups:[...plan().groups,group(['author'],'author')]};assert.equal(validate(p,v).removed.length,1);
 assert.throws(()=>validate(p,v,{ignoreContacts:false}));
 assert.throws(()=>validate(p,{...v,groups:[group(['L1','L2'],'author'),group(['R1','R2']),group(['author'],'author')]}),/必要正文/);
 p.units.at(-1).text='Consumption increased 12%';assert.throws(()=>validate(p,v));
});
test('chart/table structure is immutable and cannot be merged, dropped or rewritten',()=>{
 const p=fixture(),asset={id:'chart',page:1,kind:'table',required:true,bbox:[330,200,580,350],node:{type:'table',attrs:{page:1,blockId:'chart'},content:[{type:'tableRow',content:[{type:'tableCell',content:[{type:'paragraph',content:[{type:'text',text:'12%'}]}]}]}]}};p.units.push(asset);
 const v={...plan(),groups:[...plan().groups,group(['chart'],'asset')]};assert.deepEqual(validate(p,v).nodes.at(-1),asset.node);
 assert.throws(()=>validate(p,{...v,groups:[...plan().groups,group(['chart'],'decoration')]}));
 assert.throws(()=>validate(p,{...v,issues:['chart cropped']}));
});
test('annotation, real edits and cross-page anchors remain protected',()=>{
 const d=document();assert.equal(protectedPages(d).size,0);d.english.content[0].content[0].text='edited';assert.ok(protectedPages(d).has(1));
 const b=document();b.chinese={type:'doc',content:[{type:'paragraph',attrs:{page:1},content:[{type:'text',text:'注',marks:[{type:'annotation',attrs:{id:'note'}}]}]}]};assert.ok(protectedPages(b).has(1));
});
async function service(fetch){const root=path.join(__dirname,'../tmp/visual-unit',Date.now()+'-'+Math.random());const s=new AiService(root,secure,{fetch});await s.save({enabled:true,baseUrl:'https://api.deepseek.com',model:'deepseek-v4-pro',apiKey:'fake',visionMode:'auto'});return {s,cache:path.join(root,'cache')};}
test('image payload uses separate vision model, validates and reuses page cache without another call',async()=>{
 let calls=0;const {s,cache}=await service(async(_,o)=>{calls++;const b=JSON.parse(o.body);assert.equal(b.model,'deepseek-flash');assert.equal(b.messages[1].content[1].type,'image_url');return Response.json({model:b.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(plan())}}]});});
 const d=document(),loader=async()=>['data:image/png;base64,fixture'];const first=await s.reviewLayout(d,loader,cache);
 assert.equal(first.visualAudit.pages[0].status,'accepted');assert.equal(first.visualAudit.requests,1);assert.deepEqual(d.english.content,fixture().units.map(u=>u.node));
 const again=await s.reviewLayout(first,loader,cache);assert.equal(calls,1);assert.equal(again.visualAudit.cachedPages,1);
});
test('invalid plans get one repair attempt then preserve editable reading text, and never remove source evidence',async()=>{
 let calls=0;const {s,cache}=await service(async()=>{calls++;return Response.json({choices:[{finish_reason:'stop',message:{content:'{"groups":[],"issues":[]}'}}]});});
 const d=document(),r=await s.reviewLayout(d,async()=>['image'],cache);assert.equal(calls,2);assert.equal(r.visualAudit.pages[0].status,'local');assert.deepEqual(r.english,d.english);assert.deepEqual(r.sourceLedger,d.sourceLedger);assert.equal(r.warnings[0].kind,'visual-local');
});
test('a failed refresh cannot replace a previously validated page with a fallback image',async()=>{
 let good=true;const {s,cache}=await service(async()=>good?Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(plan())}}]}):new Response('',{status:401}));
 const first=await s.reviewLayout(document(),async()=>['image-a'],cache);good=false;
 const next=await s.reviewLayout(first,async()=>['image-b'],cache);assert.equal(next.visualAudit.pages[0].status,'retained');assert.deepEqual(next.english,first.english);
});
test('HTTP failure stops further image calls, page cap falls back, cancellation never applies',async()=>{
 let calls=0;const {s,cache}=await service(async()=>{calls++;return new Response('',{status:401});});const d=document();d.sourceLedger.push({...fixture(),page:2});
 const r=await s.reviewLayout(d,async()=>['image'],cache);assert.equal(calls,1);assert.equal(r.visualAudit.pages.filter(p=>p.status==='local').length,2);
 const cap=await service(async()=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(plan())}}]}));await cap.s.save({...await cap.s.settings(),visionMaxPages:1});const c=await cap.s.reviewLayout(d,async()=>['image'],cap.cache);assert.match(c.visualAudit.pages[1].reason,/上限/);
 let start;const ready=new Promise(r=>start=r);const cancel=await service((_,o)=>new Promise((resolve,reject)=>{o.signal.addEventListener('abort',()=>reject(new Error('abort')));start();}));const pending=cancel.s.reviewLayout(document(),async()=>['image'],cancel.cache);await ready;cancel.s.cancel();await assert.rejects(pending,/取消/);
});
test('grouped metadata is checked per line; one author hint cannot authorize dropping adjacent prose',()=>{
 const p=fixture();const metadata=Array.from({length:8},(_,i)=>({...unit('meta'+i,330,20+i*10,'Example institutional publishing information '.repeat(2),false),excludedHints:['publication-header']}));p.units.push(...metadata);
 const v={groups:[...plan().groups,group(metadata.map(u=>u.id),'publication')],issues:[]};
 assert.equal(validate(p,v).removed.length,8);
 metadata.at(-1).excludedHints=[];metadata.at(-1).text='Unclassified paragraph to preserve';assert.throws(()=>validate(p,v),/meta7/);
});
test('explicitly separated disclosure pages never incur a request or reappear as images',async()=>{
 let calls=0;const {s,cache}=await service(async()=>{calls++;throw Error('must not call');});const d=document();d.english.content=[];d.readingBaseline=[];
 d.readingAudit={bodyPages:[],excludedPages:[{page:1,reason:'legal-section'}]};d.sourceLedger[0].units.forEach(u=>{u.required=false;u.excludedHints=['legal-section'];});
 const r=await s.reviewLayout(d,async()=>{throw Error('must not load');},cache);assert.equal(calls,0);assert.equal(r.visualAudit.pages[0].status,'excluded');assert.deepEqual(r.english.content,[]);assert.equal(r.readingAudit.excludedPages.length,1);
});
test('local fallback protects a cross-page paragraph from partial accepted replacements',async()=>{
 const d=document(),p2=fixture();p2.page=2;p2.units=p2.units.map(u=>({...u,id:'p2'+u.id,page:2,node:{...u.node,attrs:{page:2,blockId:'p2'+u.id}}}));d.sourceLedger.push(p2);d.blocks.push(...p2.units);
 const merged={type:'paragraph',attrs:{page:1,blockId:'L1',sourceIds:['L1','p2L1']},content:[{type:'text',text:'A cross-page sentence remains complete.'}]};d.english.content=[merged];d.readingBaseline=[{key:'L1|p2L1',semanticHash:semanticHash(merged)}];
 let calls=0;const {s,cache}=await service(async()=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(++calls===1?plan():{groups:[],issues:['uncertain']})}}]}));
 const r=await s.reviewLayout(d,async()=>['image'],cache);assert.deepEqual(r.english,d.english);assert.ok(r.visualAudit.pages.every(p=>p.status==='local'));
});
test('legacy screenshot recovery only removes unchanged generated placeholders',()=>{
 const {needsRecovery,prepareRecovery}=require('../electron/visual.cjs');const d=document();const n={type:'image',attrs:{page:1,blockId:'visual-original-1',readingRole:'original-page',src:'reader://document/fixture/assets/page-0001.png'}};
 d.english.content=[n];d.visualAudit={version:1,pages:[{page:1,status:'fallback'}]};d.readingBaseline=[{key:'visual-original-1',semanticHash:semanticHash(n)}];assert.equal(needsRecovery(d),true);assert.equal(prepareRecovery(d).english.content.length,0);assert.equal(d.english.content.length,1);
 n.attrs.alt='user edit';assert.equal(prepareRecovery(d).english.content.length,1);
});
