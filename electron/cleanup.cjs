const { createHash, randomUUID } = require('node:crypto');
const { text } = require('./layout.cjs');
const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const ids = node => node.attrs?.sourceIds || (node.attrs?.blockId ? [node.attrs.blockId] : []);
const marked = node => (node.marks || []).some(m => ['annotation', 'highlight'].includes(m.type)) || (node.content || []).some(marked);
function previewCleanup(doc, plan) {
  const blocks = new Map((doc.blocks || []).map(block => [block.id, block]));
  const candidates = [];
  for (const [index, node] of (doc.english?.content || []).entries()) {
    if (!['paragraph', 'heading'].includes(node.type)) continue;
    const originals = ids(node).map(id => blocks.get(id));
    if (!originals.length || originals.some(b => !b?.bbox)) continue;
    const heading=(plan.headings||[]).find(h=>originals.length===1 && h.id===originals[0].id);
    if(heading && node.type==='paragraph' && normalize(text(node))===normalize(originals[0].text) && !marked(node)) candidates.push({id:'heading-'+index,index,page:originals[0].page,text:text(node),kind:'heading',level:heading.level,reason:'原页字号及独立行结构表明是小标题',eligible:true});
    const matched = originals.map(b => (plan.regions || []).filter(r => r.page === b.page && b.bbox[0] >= r.bbox[0]-3 && b.bbox[2] <= r.bbox[2]+3 && b.bbox[1] >= r.bbox[1]-3 && b.bbox[3] <= r.bbox[3]+3));
    const overlapping = (plan.regions || []).find(r => originals.some(b => r.page === b.page && b.bbox[0] < r.bbox[2] && b.bbox[2] > r.bbox[0] && b.bbox[1] < r.bbox[3] && b.bbox[3] > r.bbox[1]));
    if (!overlapping) continue;
    const unchanged = normalize(text(node)) === normalize(originals.map(b => b.text).join(' '));
    const cnMarked = (doc.chinese?.content || []).some(n => ids(n).some(id => ids(node).includes(id)) && marked(n));
    const eligible = unchanged && matched.every(rows => rows.length) && !marked(node) && !cnMarked;
    candidates.push({ id: 'clean-' + index, index, page: node.attrs?.page || originals[0].page, text: text(node), kind: overlapping.kind,
      reason: eligible ? overlapping.reason : '含正文、已有编辑或批注，需手动处理', eligible });
  }
  return { sourceHash: hash([doc.english, doc.chinese]), candidates };
}
function archiveNodes(doc, indexes, metadata = {}) {
  const selected = new Set(indexes), copy = structuredClone(doc), nodes = copy.english?.content || [];
  if (![...selected].every(i => Number.isInteger(i) && nodes[i] && ['paragraph', 'heading'].includes(nodes[i].type))) throw new Error('只能将正文文字段落移至附属信息。');
  copy.auxiliary ||= [];
  for (const i of [...selected].sort((a,b) => a-b)) {
    const node = nodes[i], sourceIds = ids(node);
    copy.auxiliary.push({ id: randomUUID(), kind: metadata.kind || 'manual', reason: metadata.reason || '用户标记为附属信息', page: node.attrs?.page || 1,
      text: text(node), bbox: [], restored: false, sourceIds, originalIndex: i,
      previousHash: i > 0 ? hash(nodes[i-1]) : null, nextHash: i+1 < nodes.length ? hash(nodes[i+1]) : null,
      savedContent: { english: [structuredClone(node)], chinese: [] } });
  }
  // Keep existing translated content intact; its annotations remain accessible.
  copy.english.content = nodes.filter((_, i) => !selected.has(i));
  if (!copy.english.content.length) copy.english.content = [{ type:'paragraph' }];
  if (copy.chinese) copy.chineseStale = true;
  const remaining = new Set();
  function collect(node) { for (const mark of node.marks || []) if (mark.type === 'annotation') remaining.add(mark.attrs.id); (node.content || []).forEach(collect); }
  collect(copy.english);
  copy.comments = (copy.comments || []).map(note => note.language === 'english' && note.quote && !remaining.has(note.id) ? { ...note, orphaned: true } : note);
  copy.cleanupVersion = 1;
  return copy;
}
function applyCleanup(doc, preview, chosen) {
  if (preview.sourceHash !== hash([doc.english, doc.chinese])) throw new Error('文档在预览后发生变化，请重新净化预览。');
  if (!Array.isArray(chosen) || !chosen.length || chosen.some(id => !preview.candidates.some(c => c.id === id && c.eligible))) throw new Error('净化候选无效或包含受保护内容。');
  let copy = structuredClone(doc);
  // Archive in one operation so positions and neighbors refer to the original.
  for(const candidate of preview.candidates.filter(c=>chosen.includes(c.id)&&c.kind==='heading')) {const node=copy.english.content[candidate.index];node.type='heading';node.attrs={...node.attrs,level:candidate.level,sourceHeading:true};}
  const archived=preview.candidates.filter(c=>chosen.includes(c.id)&&c.kind!=='heading').sort((a,b)=>a.index-b.index);
  if(archived.length) {
    copy = archiveNodes(copy, archived.map(c=>c.index));
    const added = copy.auxiliary.slice(-archived.length);
    for (const [i, item] of added.entries()) { item.kind = archived[i].kind; item.reason = archived[i].reason; }
  }
  if(copy.chinese)copy.chineseStale=true;
  return copy;
}
function restoreAuxiliary(doc, identifier) {
  const copy = structuredClone(doc), index = (copy.auxiliary || []).findIndex((item, i) => (item.id || 'legacy-' + i) === identifier);
  const item = copy.auxiliary?.[index];
  if (!item || item.restored) throw new Error('附属信息不存在或已恢复。');
  const restored = item.savedContent?.english?.length ? item.savedContent.english : [{ type:'paragraph', attrs:{ page:item.page, blockId:'restored-' + (item.id || index) }, content:[{type:'text', text:item.text || '(空附属信息)'}] }];
  const nodes = copy.english?.content;
  if (!nodes) throw new Error('请先打开文档完成初始化。');
  const after = nodes.findIndex(n => hash(n) === item.previousHash), before = nodes.findIndex(n => hash(n) === item.nextHash);
  let position = after >= 0 ? after+1 : before >= 0 ? before : Number.isInteger(item.originalIndex) ? Math.min(item.originalIndex, nodes.length) : nodes.findIndex(n => (n.attrs?.page || 1) > item.page);
  if (position < 0) position = nodes.length;
  nodes.splice(position, 0, ...structuredClone(restored));
  item.restored = true;
  const anchors=new Set();function collect(node){for(const mark of node.marks||[])if(mark.type==='annotation')anchors.add(mark.attrs.id);(node.content||[]).forEach(collect);}collect(copy.english);
  copy.comments=(copy.comments||[]).map(note=>note.language==='english'&&note.quote&&anchors.has(note.id)?{...note,orphaned:false}:note);
  if (copy.chinese) copy.chineseStale = true;
  return copy;
}
module.exports = { previewCleanup, applyCleanup, archiveNodes, restoreAuxiliary, hash, ids, marked };
