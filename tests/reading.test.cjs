const test=require('node:test'),assert=require('node:assert/strict');
const {rebuildDocument,reflow,VERSION}=require('../electron/reading.cjs');
const {text}=require('../electron/layout.cjs');
const {itemsFor,validate,apply}=require('../electron/curation.cjs');
const {responseFormat,assertSchema}=require('../electron/format-policy.cjs');
const {hash}=require('../electron/cleanup.cjs');

test('editor normalization does not protect obsolete extraction as a user edit',()=>{
 const original={type:'paragraph',attrs:{page:1,blockId:'old'},content:[{type:'text',text:'Source '},{type:'text',text:'body.'}]};
 const saved={type:'paragraph',attrs:{page:1,sourceIds:null,readingRole:null,sourceHeading:false,blockId:'old'},content:[{type:'text',text:'Source body.'}]};
 const doc={id:'legacy',english:{type:'doc',content:[saved]},blocks:[b('old','Source body.')],readingBaseline:[{key:'old',hash:hash(original)}]};
 const fresh=extraction([p('Source body. Restored continuation.','new')],[b('new','Source body. Restored continuation.')]);
 fresh.previousReadingContent={type:'doc',content:[original]};
 const result=rebuildDocument(doc,fresh);
 assert.equal(text(result.english),'Source body. Restored continuation.');assert.equal(result.readingAudit.preserved.length,0);
 const roundTrip=structuredClone(result);roundTrip.english.content[0].attrs.sourceHeading=false;
 assert.equal(rebuildDocument(roundTrip,fresh).readingAudit.preserved.length,0);
});

test('baseline recovery preserves actual formatting edits and refuses unverified baselines',()=>{
 const original=p('Source body.','old');
 const changed=structuredClone(original);changed.content[0].marks=[{type:'italic'}];
 const doc={id:'legacy',english:{type:'doc',content:[changed]},blocks:[b('old','Source body.')],readingBaseline:[{key:'old',hash:hash(original)}]};
 const fresh=extraction([p('Source body.','new')],[b('new','Source body.')]);fresh.previousReadingContent={type:'doc',content:[original]};
 const result=rebuildDocument(doc,fresh);assert.equal(result.readingAudit.preserved.length,1);assert.equal(result.english.content[0].content[0].marks[0].type,'italic');
 fresh.previousReadingContent.content[0].content[0].text='Unverified generated text.';
 assert.equal(rebuildDocument(doc,fresh).readingAudit.preserved.length,1);
});
const p=(value,id,page=1)=>({type:'paragraph',attrs:{blockId:id,page},content:[{type:'text',text:value}]});
const b=(id,value,page=1,top=100,bottom=110)=>({id,text:value,page,kind:'text',bbox:[40,top,340,bottom],font:{size:10}});
const extraction=(nodes,blocks)=>({readingVersion:VERSION,readingContent:{type:'doc',content:nodes},blocks,auxiliary:[],pages:[{number:1}],readingAudit:{bodyPages:[1],excludedPages:[],removed:{},retained:{textBlocks:nodes.length,tables:0,figures:0},status:'generated'}});

test('two-column continuation then next-page continuation retain all source text',()=>{
 const nodes=[p('Growth in the','a'),p('household sector slowed while','b'),p('savings rose.','c',2)];
 const blocks=[{...b('a','',1,700),columns:2,column:0,band:0},{...b('b','',1,120),bbox:[318,120,567,730],columns:2,column:1,band:0},{...b('c','',2),columns:2,column:0,band:0}];
 const result=reflow({type:'doc',content:nodes},blocks);
 assert.equal(result.joins,2);assert.equal(text(result.content),'Growth in the household sector slowed while savings rose.');
 assert.deepEqual(result.content.content[0].attrs.sourceIds,['a','b','c']);
});

test('migration restores a formerly excluded body page and preserves annotated later prose',()=>{
 const old=p('Second page body.','old',2);old.content[0].marks=[{type:'highlight'}];
 const doc={id:'mixed',readingVersion:2,english:{type:'doc',content:[old]},blocks:[b('old','Second page body.',2)],comments:[{body:'My note'}]};
 const fresh=extraction([p('Restored cover analysis.','new1'),p('Second page body.','new2',2)],[b('new1','Restored cover analysis.'),b('new2','Second page body.',2)]);
 const result=rebuildDocument(doc,fresh);
 assert.equal(result.readingVersion,VERSION);assert.match(text(result.english),/^Restored cover analysis\./);
 assert.deepEqual(result.comments,doc.comments);assert.ok(result.english.content[1].content[0].marks);
 assert.deepEqual(rebuildDocument(result,fresh).english,result.english);
});

test('cross-page flow keeps every retained word and source anchor',()=>{
 const content={type:'doc',content:[p('The pressure affected the','a'),p('UK in particular.','b',2),p('A new paragraph.','c',2)]};
 const result=reflow(content,[b('a','',1,700),b('b','',2),b('c','',2,200)]);
 assert.equal(result.joins,1);assert.equal(result.content.content.length,2);
 assert.equal(text(result.content.content[0]),'The pressure affected the UK in particular.');
 assert.deepEqual(result.content.content[0].attrs.sourceIds,['a','b']);
});
test('rebuild detaches annotations from obsolete cross-column joins without reviving mixed order',()=>{
 const mixed=p('Left start Right continuation.','oldL');mixed.attrs.sourceIds=['oldL','oldR'];mixed.content[0].marks=[{type:'annotation',attrs:{id:'note'}}];
 const doc={id:'mixed',readingVersion:3,english:{type:'doc',content:[mixed]},comments:[{id:'note',body:'Keep this'}],blocks:[{...b('oldL','Left start',1,100),column:0},{...b('oldR','Right continuation.',1,100),bbox:[318,100,567,110],column:1}]};
 const fresh=extraction([p('Left start followed by the rest of the left column.','newL'),p('Right continuation.','newR')],[b('newL','Left start followed by the rest of the left column.',1,100,150),{...b('newR','Right continuation.',1,100),bbox:[318,100,567,110]}]);
 const result=rebuildDocument(doc,fresh);
 assert.match(text(result.english),/Left start followed by the rest of the left column\.Right continuation\./);
 assert.equal(result.english.content.filter(n=>n.content?.[0]?.marks?.[0]?.type==='annotation').length,2);
 assert.deepEqual(result.comments,doc.comments);
 assert.deepEqual(rebuildDocument(result,fresh).english,result.english);
});
test('whole-report rebuild replaces unedited extraction while preserving notes and translations',()=>{
 const doc={id:'test',english:{type:'doc',content:[p('Author Name','a'),p('Real body.','b')]},blocks:[b('a','Author Name',1,50),b('b','Real body.')],comments:[{body:'Private note'}],chinese:{type:'doc',content:[p('译文','b')]}};
 const fresh=extraction([p('Real body.','r2-b')],[b('r2-b','Real body.')]);
 const result=rebuildDocument(doc,fresh);
 assert.equal(text(result.english),'Real body.');assert.deepEqual(result.comments,doc.comments);assert.deepEqual(result.chinese,doc.chinese);assert.equal(result.chineseStale,true);
 assert.equal(text(doc.english),'Author NameReal body.');
 assert.deepEqual(rebuildDocument(result,fresh).english,result.english);
});
test('annotated fragment inside a larger fresh paragraph does not delete its surrounding body',()=>{
 const old=p('Second sentence.','old');old.content[0].marks=[{type:'annotation',attrs:{id:'n'}}];
 const doc={id:'test',english:{type:'doc',content:[old]},blocks:[b('old','Second sentence.',1,112,122)],comments:[{id:'n',body:'Retain this'}]};
 const fresh=extraction([p('First sentence. Second sentence. Third sentence.','r2-a')],[b('r2-a','First sentence. Second sentence. Third sentence.',1,100,134)]);
 const result=rebuildDocument(doc,fresh);
 assert.match(text(result.english),/First sentence\. Second sentence\. Third sentence\./);
 assert.equal(result.english.content.filter(n=>n.content?.[0]?.marks?.[0]?.type==='annotation').length,1);
 assert.equal(result.readingAudit.preserved.length,1);
});
test('user revisions stay preserved across repeated rebuilds',()=>{
 const doc={id:'test',english:{type:'doc',content:[p('My revised sentence.','old')]},blocks:[b('old','Source sentence.')]};
 const fresh=extraction([p('Source sentence.','r2-a')],[b('r2-a','Source sentence.')]);
 const once=rebuildDocument(doc,fresh),twice=rebuildDocument(once,fresh);
 assert.equal(text(once.english),'My revised sentence.');assert.equal(text(twice.english),'My revised sentence.');
});
test('semantic curation covers every input and cannot exclude required content or data',()=>{
 const title={type:'heading',attrs:{level:1,sourceHeading:true},content:[{type:'text',text:'Report title'}]};
 const doc={english:{type:'doc',content:[title,p('Jane Example, Macro Strategist','a'),p('Growth rose 12%.','b')]},blocks:[b('a','Jane Example, Macro Strategist'),b('b','Growth rose 12%.')]};
 const items=itemsFor(doc),answer={items:items.map(i=>({id:i.id,role:i.id==='c1'?'author':'body',confidence:'high',reason:'content role'}))};
 const result=validate(items,answer);assert.equal(result.excluded.length,1);
 const cleaned=apply(doc,result.excluded,{});assert.doesNotMatch(text(cleaned.english),/Jane Example/);assert.match(cleaned.auxiliary[0].text,/Jane/);
 assert.throws(()=>validate(items,{items:answer.items.slice(1)}),/覆盖/);
 assert.throws(()=>validate(items,{items:answer.items.map(i=>i.id==='c0'?{...i,role:'publication'}:i)}),/受保护/);
 assert.throws(()=>validate(items,{items:answer.items.map(i=>i.id==='c2'?{...i,role:'author'}:i)}),/分析数据/);
 assert.throws(()=>validate(items,{items:answer.items.map(i=>i.id==='c2'?{...i,role:'legal'}:i)}),/出版语境/);
 assert.equal(validate(items,answer,{ignoreContacts:false}).excluded.length,0);
 const schema=responseFormat({structuredOutput:'schema'},'curation',items).json_schema.schema;
 assert.doesNotThrow(()=>assertSchema(answer,schema));
});

test('a table label in the left column never absorbs the sentence beside it',()=>{
 const nodes=[p('USD/HUF-USD/PLN','lab'),p('Buy 3M 1% OTMS USD put/HUF call','trade')];
 const blocks=[{...b('lab','USD/HUF-USD/PLN',1,428,435),bbox:[125,428,175,435],columns:2,column:0,band:2},
  {...b('trade','Buy 3M 1% OTMS USD put/HUF call',1,428,435),bbox:[221,428,417,435],columns:2,column:1,band:2}];
 const result=reflow({type:'doc',content:nodes},blocks);
 assert.equal(result.joins,0);
 assert.equal(result.content.content.length,2);
 assert.equal(text(result.content.content[0]),'USD/HUF-USD/PLN');
});

test('a full prose line still continues into the next column of the same band',()=>{
 const nodes=[p('The pressure on the fiscal outlook','left'),p('remains the main driver for EUR.','right')];
 const blocks=[{...b('left','',1,700,710),bbox:[45,700,290,710],columns:2,column:0,band:0},
  {...b('right','',1,120,130),bbox:[318,120,567,130],columns:2,column:1,band:0}];
 const result=reflow({type:'doc',content:nodes},blocks);
 assert.equal(result.joins,1);
 assert.equal(text(result.content.content[0]),'The pressure on the fiscal outlook remains the main driver for EUR.');
});
