const { text } = require('./layout.cjs');
const clean = value => value.replace(/\s+/g, '');
const hasBold = n => (n.marks || []).some(m=>m.type==='bold') || (n.content || []).some(hasBold);
const marked = n => (n.type==='table' && hasBold(n)) || (n.marks || []).some(m => ['annotation','highlight','italic','strike'].includes(m.type)) || (n.content || []).some(marked);
const ids = n => n.attrs?.sourceIds || (n.attrs?.blockId ? [n.attrs.blockId] : []);
function overlaps(a,b) { const area=Math.max(0,Math.min(a[2],b[2])-Math.max(a[0],b[0]))*Math.max(0,Math.min(a[3],b[3])-Math.max(a[1],b[1])); return area/Math.max(1,(a[2]-a[0])*(a[3]-a[1])); }
function inside(a,b) { return a[0]>=b[0]-3 && a[2]<=b[2]+3 && a[1]>=b[1]-3 && a[3]<=b[3]+3; }
function tableNode(t) {
  return { type:'table', attrs:{ page:t.page,blockId:t.id }, content:t.rows.map((row,i) => ({ type:'tableRow',content:row.map(value => ({ type: i===0&&t.headerRow!==false?'tableHeader':'tableCell',attrs:{colspan:1,rowspan:1,colwidth:null},content:[{type:'paragraph',content:value?[{type:'text',text:value}]:[]}] })) })) };
}
function repairTables(doc, plan) {
  if (!doc.english) return { ...doc,tableVersion:plan.tableVersion };
  const blocks=new Map((doc.blocks || []).map(b=>[b.id,b]));
  const working=structuredClone(doc.english), archive=[], warnings=[], replacements=new Map(), consumed=new Set(), recoveredText=[];
  const unchanged=n=>ids(n).length && !marked(n) && ids(n).every(id=>blocks.has(id)) && clean(text(n))===clean(ids(n).map(id=> {
    const b=blocks.get(id);return b.kind==='table' ? plan.baseline[id] || '' : b.text || '';
  }).join(' '));
  // A title rectangle is prose, never a table full of padding/empty rows.
  for (const item of plan.captionOnly || []) {
    const n=working.content.find(n=>ids(n).includes(item.id));
    if (!n || n.type!=='table' || !unchanged(n)) continue;
    const value=item.text.replace(/\s+/g,' ').trim();
    replacements.set(n,{type:'paragraph',attrs:{page:item.page,blockId:item.id+'-caption'},content:[{type:'text',text:value}]});
    recoveredText.push({...item,id:item.id+'-caption',kind:'text',text:value});
    archive.push(n);
  }
  const repaired=[], components=[];
  for(const t of plan.tables || []) {
    const candidates=working.content.filter(n=>!replacements.has(n) && ids(n).some(id=>{
      const b=blocks.get(id);return b?.bbox && b.page===t.page && (b.kind==='table'?overlaps(b.bbox,t.bbox)>.15:inside(b.bbox,t.bbox));
    }));
    if(!candidates.length)continue;
    const related=components.filter(g=>g.nodes.some(n=>candidates.includes(n)));
    const component={tables:[t,...related.flatMap(g=>g.tables)],nodes:[...new Set([...candidates,...related.flatMap(g=>g.nodes)])]};
    for(const g of related)components.splice(components.indexOf(g),1);
    components.push(component);
  }
  for(const group of components) {
    const candidates=working.content.filter(n=>group.nodes.includes(n));
    const safe=candidates.every(n=>unchanged(n) && ids(n).every(id=>{
      const b=blocks.get(id);return b?.bbox && group.tables.some(t=>b.page===t.page && (b.kind==='table'?overlaps(b.bbox,t.bbox)>.15:inside(b.bbox,t.bbox)));
    }));
    if(!safe){warnings.push({page:group.tables[0].page,kind:'table-edited',message:'表格与其他正文合并或已有编辑、批注，原内容已保留；请对照原页处理。'});continue;}
    group.tables.sort((a,b)=>a.page-b.page||a.bbox[1]-b.bbox[1]||a.bbox[0]-b.bbox[0]);
    replacements.set(candidates[0],group.tables.map(tableNode));
    candidates.slice(1).forEach(n=>consumed.add(n));archive.push(...candidates);repaired.push(...group.tables);
  }
  for (const item of plan.compact || []) {
    const n=working.content.find(n=>ids(n).includes(item.id));
    if(!n || consumed.has(n) || replacements.has(n) || !unchanged(n))continue;
    const fixed={...item,id:item.id+'-grid',kind:'table'};
    if(item.rows[0].length===1){const value=item.rows.map(r=>r[0]).join(' ');replacements.set(n,{type:'paragraph',attrs:{page:item.page,blockId:item.id+'-text'},content:[{type:'text',text:value}]});recoveredText.push({...item,id:item.id+'-text',kind:'text',text:value});}
    else {replacements.set(n,tableNode(fixed));repaired.push(fixed);}
    archive.push(n);
  }
  for (const item of plan.fallback || []) {
    const n=working.content.find(n=>ids(n).includes(item.id));
    if (!n || n.type!=='table' || consumed.has(n) || replacements.has(n) || !unchanged(n))continue;
    const nodes=item.text.trim() ? [{type:'paragraph',attrs:{page:item.page,blockId:item.id+'-text'},content:[{type:'text',text:item.text}]}] : [];
    replacements.set(n,nodes);archive.push(n);
    if(nodes.length)recoveredText.push({...item,id:item.id+'-text',kind:'text'});
    if(item.text.trim())warnings.push({page:item.page,kind:'table-review',message:'此区域的旧网格不完整，已恢复原 PDF 文字并移除空网格；请对照原页核对复杂表格或图表。'});
  }
  working.content=working.content.filter(n=>!consumed.has(n)).flatMap(n=>replacements.get(n)||[n]);
  if (archive.length && doc.chinese) warnings.push({page:repaired[0]?.page || archive[0]?.attrs?.page || 1,kind:'translation-table-stale',message:'英文表格已按原 PDF 修复；现有译文已保留，请重新翻译同步表格。'});
  const removedIds=new Set(archive.flatMap(ids));
  const nextBlocks=[...(doc.blocks || []).filter(b=>!removedIds.has(b.id)),...repaired,...recoveredText];
  const tableCount=working.content.filter(n=>n.type==='table').length;
  return { ...doc,english:working,blocks:nextBlocks,tableVersion:plan.tableVersion,
    chineseStale:doc.chinese ? (doc.chineseStale || archive.length>0) : doc.chineseStale,
    stats:{...doc.stats,tables:tableCount},warnings:[...(doc.warnings || []),...warnings],
    tableRepair:{at:new Date().toISOString(),repaired:repaired.length,retainedForReview:warnings.filter(w=>w.kind==='table-edited').length,archivedContent:archive},
  };
}
module.exports={ repairTables,tableNode };
