const { test }=require('node:test');const assert=require('node:assert/strict');
const {tableChecks,translationItems,FORMAT_PROMPT,TRANSLATE_PROMPT}=require('../electron/ai.cjs');
const {repairTables,tableNode}=require('../electron/tables.cjs');
const cell=(value,attrs={})=>({type:'tableCell',attrs,content:[{type:'paragraph',content:value?[{type:'text',text:value}]:[]}]});
const table=rows=>({type:'table',attrs:{blockId:'old',page:2},content:rows.map(content=>({type:'tableRow',content}))});
test('table layout checks handle merged cells and reject blank grid columns or malformed spans',()=>{
 tableChecks({type:'doc',content:[table([[cell('A',{rowspan:2}),cell('B')],[cell('C')]])]});
 assert.throws(()=>tableChecks({type:'doc',content:[table([[cell('A'),cell('')],[cell('B'),cell('')]])]}),/整列空白/);
 assert.throws(()=>tableChecks({type:'doc',content:[table([[cell('A'),cell('B')],[cell('C')]])]}),/列数/);
 assert.throws(()=>tableChecks({type:'doc',content:[table([[cell('A',{rowspan:3})]])]}),/合并/);
 assert.throws(()=>tableChecks({type:'doc',content:[table([[cell('A',{colspan:0})]])]}),/合并/);
 assert.throws(()=>tableChecks({type:'doc',content:[table([[]])]}),/列数/);
});
test('table repair replaces unchanged bad grid, preserves other prose and Chinese, and protects edited notes',()=>{
 const old=table([[cell(''),cell('')],[cell('EUR/USD'),cell('1.18')]]);
 const body={type:'paragraph',attrs:{blockId:'body',page:1},content:[{type:'text',text:'Unchanged body'}]};
 const source={english:{type:'doc',content:[body,old]},chinese:{type:'doc',content:[table([[cell('货币'),cell('预测')],[cell('EUR/USD'),cell('1.18')]])]},blocks:[{id:'old',page:2,kind:'table',bbox:[0,10,100,80]},{id:'body',page:1,kind:'text',bbox:[0,0,80,5],text:'Unchanged body'}],stats:{tables:1},warnings:[],comments:[]};
 const plan={tableVersion:1,baseline:{old:'EUR/USD1.18'},tables:[{id:'clean',page:2,kind:'table',bbox:[0,10,100,80],rows:[['Currency','YE 2025'],['EUR/USD','1.20']]}]};
 const repaired=repairTables(source,plan);
 assert.deepEqual(repaired.english.content[0],body);assert.equal(repaired.english.content[1].attrs.blockId,'clean');
 assert.deepEqual(repaired.chinese,source.chinese);assert.equal(repaired.chineseStale,true);assert.equal(repaired.tableRepair.archivedContent.length,1);
 const marked=structuredClone(source);marked.english.content[1].content[1].content[0].content[0].content[0].marks=[{type:'annotation',attrs:{id:'note'}}];
 const retained=repairTables(marked,plan);assert.deepEqual(retained.english,marked.english);assert.equal(retained.tableRepair.retainedForReview,1);
 const edited=structuredClone(source);edited.english.content[1].content[1].content[1].content[0].content[0].text='User edit';
 assert.deepEqual(repairTables(edited,plan).english,edited.english);
});
test('translation receives row/column header context; both AI prompts carry mandatory format rules',()=>{
 const node=tableNode({id:'t',page:2,rows:[['Currency','YE 2025'],['EUR/USD','1.20']]});
 const {items}=translationItems({type:'doc',content:[node]});
 assert.equal(items[3].tableContext.row,1);assert.equal(items[3].tableContext.column,1);assert.equal(items[3].tableContext.header,'YE 2025');
 assert.match(FORMAT_PROMPT,/FORMAT ACCURACY RULES/);assert.match(FORMAT_PROMPT,/Do not invent missing/);assert.match(TRANSLATE_PROMPT,/do not move data to another cell/);
});


test('text-only fallback with an existing translation keeps source coordinates and marks translation stale',()=>{
 const old=table([[cell('Caption only'),cell('')]]);
 const original={english:{type:'doc',content:[old]},chinese:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'旧译文'}]}]},blocks:[{id:'old',kind:'table',page:2,bbox:[10,10,200,50]}],stats:{tables:1},comments:[],warnings:[]};
 const result=repairTables(original,{tableVersion:1,baseline:{old:'Caption only'},fallback:[{id:'old',page:2,bbox:[10,10,200,50],text:'Recovered source text'}]});
 assert.equal(result.stats.tables,0);assert.equal(result.chineseStale,true);assert.deepEqual(result.chinese,original.chinese);
 assert.equal(result.blocks[0].kind,'text');assert.deepEqual(result.blocks[0].bbox,[10,10,200,50]);assert.equal(result.english.content[0].attrs.blockId,result.blocks[0].id);
});
