// Reflow saved rich text rather than replacing it with a fresh extraction.
// This keeps user edits and every annotation/highlight mark in both languages.
function text(node) {
  return node.type === 'text' ? node.text || '' : (node.content || []).map(text).join('');
}
function joinInline(left, right, language) {
  const a = left.at(-1), b = right[0];
  const last = a?.type === 'text' ? a.text || '' : '';
  const first = b?.type === 'text' ? b.text || '' : '';
  let separator = /\s$/.test(last) || /^\s/.test(first) ? '' : ' ';
  if (last.endsWith('\u00ad')) { a.text = last.slice(0, -1); separator = ''; }
  else if (last.endsWith('-') && /^[a-z]/.test(first)) separator = '';
  else if (language === 'chinese' && /[\u3400-\u9fff，。；：！？]$/.test(last) && /^[\u3400-\u9fff，。；：！？]/.test(first)) separator = '';
  return [...left, ...(separator ? [{ type: 'text', text: separator }] : []), ...right];
}
function sourceOnly(node, remove) {
  const id = node.attrs?.blockId || '';
  if (remove.has(id)) return true;
  if (/^p\d+$/.test(id) && node.type === 'heading' && /^第\s*\d+\s*页$/.test(text(node))) return true;
  if (/^p\d+-(table-\d+-(image|label)|scan(-label)?)$/.test(id)) return true;
  return node.type === 'image' && /\/page-\d+\.png(?:$|\?)/.test(node.attrs?.src || '');
}
function reflow(content, plan, language) {
  if (!content) return content;
  const result = structuredClone(content);
  const remove = new Set(plan.remove || []);
  const byId = new Map();
  const visit = node => { if (node.attrs?.blockId) byId.set(node.attrs.blockId, node); (node.content || []).forEach(visit); };
  visit(result);
  const replacements = new Map(), consumed = new Set();
  const furniture = new Map((plan.furniture || []).map(item => [item.id, item.text]));
  const hasUserMark = node => (node.marks || []).some(mark => ['annotation', 'highlight'].includes(mark.type)) || (node.content || []).some(hasUserMark);
  for (const group of plan.groups || []) {
    const nodes = group.ids.map(id => byId.get(id)).filter(node => node && ['heading', 'paragraph'].includes(node.type));
    if (!nodes.length) continue;
    const first = nodes[0];
    let inline = first.content || [];
    for (const node of nodes.slice(1)) { inline = joinInline(inline, node.content || [], language); consumed.add(node.attrs.blockId); }
    const paragraph = { type: group.tag, attrs: { ...first.attrs }, content: inline };
    delete paragraph.attrs.level;
    if (group.tag === 'heading') paragraph.attrs.level = group.level;
    if (group.bullet) {
      // Remove only the printed bullet, retaining the selected words and marks.
      const leaf = inline.find(node => node.type === 'text' && node.text);
      if (leaf) leaf.text = leaf.text.replace(/^\s*[•●▪◦]\s*/, '');
      replacements.set(first.attrs.blockId, { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph] }] });
    } else replacements.set(first.attrs.blockId, paragraph);
  }
  const output = [];
  const figures = (plan.figures || []).slice().sort((a, b) => a.page-b.page || (a.caption?.bbox[1] || a.bbox[1])-(b.caption?.bbox[1] || b.bbox[1]) || a.bbox[0]-b.bbox[0]);
  const captions = (plan.captions || []).filter(c => !(plan.figures || []).some(f => f.caption?.id === c.id));
  const oldBlocks = new Map((plan.oldBlocks || []).map(block => [block.id, block]));
  const insertFigure = figure => ({ type: 'image', attrs: { blockId: figure.id, page: figure.page,
    src: `reader://document/${plan.documentId}/${figure.asset}`, alt: `图表 · 第 ${figure.page} 页` } });
  const visualNodes = figure => [ ...(figure.caption ? [{ type: 'heading', attrs: { level: 3, page: figure.page, blockId: `${figure.id}-caption` },
    content: [{ type: 'text', text: (language === 'chinese' ? '原文图题：' : '') + figure.caption.text }] }] : []), insertFigure(figure) ];
  for (const node of result.content || []) {
    if (sourceOnly(node, remove) || consumed.has(node.attrs?.blockId)) continue;
    if (furniture.has(node.attrs?.blockId) && !hasUserMark(node) &&
      (language === 'chinese' || text(node).replace(/\s+/g, ' ').trim() === furniture.get(node.attrs.blockId).replace(/\s+/g, ' ').trim())) continue;
    const replacement = replacements.get(node.attrs?.blockId) || node;
    const block = oldBlocks.get(node.attrs?.blockId);
    for (let i = 0; i < captions.length;) {
      const caption = captions[i];
      if (block && (caption.page < block.page || (caption.page === block.page && caption.bbox[1] <= block.bbox?.[1]))) {
        output.push({ type: 'heading', attrs: { level: 3, page: caption.page, blockId: `layout-${caption.id}-caption` },
          content: [{ type: 'text', text: (language === 'chinese' ? '原文图题：' : '') + caption.text }] });
        captions.splice(i, 1);
      } else i++;
    }
    for (let i = 0; i < figures.length;) {
      const figure = figures[i];
      if (block && (figure.page < block.page || (figure.page === block.page && figure.bbox[1] <= block.bbox?.[1]))) {
        output.push(...visualNodes(figure)); figures.splice(i, 1);
      } else i++;
    }
    if (replacement.type === 'bulletList' && output.at(-1)?.type === 'bulletList') output.at(-1).content.push(...replacement.content);
    else output.push(replacement);
  }
  output.push(...figures.flatMap(visualNodes));
  output.push(...captions.map(caption => ({ type: 'heading', attrs: { level: 3, page: caption.page, blockId: `layout-${caption.id}-caption` },
    content: [{ type: 'text', text: (language === 'chinese' ? '原文图题：' : '') + caption.text }] })));
  result.content = output;
  const prune = node => {
    if (node.content) {
      node.content = node.content.filter(child => child.type !== 'text' || child.text?.length);
      node.content.forEach(prune);
    }
  };
  // A printed bullet can occupy a separate text leaf. ProseMirror rejects an
  // empty leaf, which would otherwise make it discard the entire rich document.
  prune(result);
  return result;
}
function migrateDocument(doc, plan) {
  plan = { ...plan, documentId: doc.id };
  // Replace the previous automatic figure crops. Original assets remain available
  // to history snapshots, and edited prose/annotations are carried forward.
  plan.remove = [...new Set([...(plan.remove || []), ...(plan.oldBlocks || []).filter(b => ['vector', 'figure'].includes(b.kind)).map(b => b.id)])];
  const english = new Map((doc.english?.content || []).map(n => [n.attrs?.blockId, n]));
  const chinese = new Map((doc.chinese?.content || []).map(n => [n.attrs?.blockId, n]));
  const marked = node => node && ((node.marks || []).some(m => ['annotation', 'highlight'].includes(m.type)) || (node.content || []).some(marked));
  const clean = value => value.replace(/\s+/g, ' ').trim();
  for (const block of plan.oldBlocks || []) {
    if (block.kind !== 'text') continue;
    const inFigure = /^FIGURE\s+\d+[.:]/.test(block.text || '') || (plan.figures || []).some(f => f.page === block.page && block.bbox[0] >= f.bbox[0]-5 && block.bbox[0] < f.bbox[2] &&
      block.bbox[1] >= (f.caption?.bbox[1] || f.bbox[1])-1 && block.bbox[3] <= f.bbox[3]+1);
    const node = english.get(block.id);
    // Remove duplicated source labels only when the saved English is still the
    // extraction result and neither language has a note/highlight on that block.
    if (inFigure && node && clean(text(node)) === clean(block.text || '') && !marked(node) && !marked(chinese.get(block.id))) plan.remove.push(block.id);
  }
  return { ...doc, english: reflow(doc.english, plan, 'english'), chinese: reflow(doc.chinese, plan, 'chinese'),
    stats: plan.stats || doc.stats, warnings: plan.warnings ? [...plan.warnings, ...(doc.warnings || []).filter(w => w.kind.startsWith('translation-'))] : doc.warnings,
    pageFurniture: plan.pageFurniture || doc.pageFurniture, layoutVersion: plan.version };
}
function separateAuxiliary(doc, plan) {
  const selected = new Set(plan.ids || []), old = new Map((doc.blocks || []).map(b => [b.id, b]));
  const clean = value => value.replace(/\s+/g, ' ').trim();
  const marked = node => (node.marks || []).some(m => ['annotation', 'highlight'].includes(m.type)) || (node.content || []).some(marked);
  const sourceIds = node => node.attrs?.sourceIds || (node.attrs?.blockId ? [node.attrs.blockId] : []);
  const accepted = new Set(), archived = { english: [], chinese: [] };
  const cnNodes = (doc.chinese?.content || []);
  let retained = 0;
  const english = doc.english && { ...structuredClone(doc.english), content: [] };
  for (const node of doc.english?.content || []) {
    const ids = sourceIds(node);
    if (!ids.some(id => selected.has(id))) { english.content.push(structuredClone(node)); continue; }
    const originals = ids.map(id => old.get(id));
    const unchanged = originals.every(b => b?.kind === 'text') && clean(text(node)) === clean(originals.map(b => b.text).join(' '));
    const cnMarked = cnNodes.some(n => sourceIds(n).some(id => ids.includes(id)) && marked(n));
    if (ids.every(id => selected.has(id)) && unchanged && !marked(node) && !cnMarked) {
      ids.forEach(id => accepted.add(id)); archived.english.push(structuredClone(node));
    } else { english.content.push(structuredClone(node)); retained++; }
  }
  const chinese = doc.chinese && { ...structuredClone(doc.chinese), content: cnNodes.filter(node => {
    const ids = sourceIds(node);
    if (ids.length && ids.every(id => accepted.has(id))) { archived.chinese.push(structuredClone(node)); return false; }
    return true;
  }).map(n => structuredClone(n)) };
  const auxiliary = [...(doc.auxiliary || []), ...(plan.regions || []).map(region => ({ ...region, savedContent: {
    english: archived.english.filter(n => n.attrs?.page === region.page), chinese: archived.chinese.filter(n => n.attrs?.page === region.page)
  } }))];
  const warnings = [...(doc.warnings || [])];
  if (plan.regions?.length) warnings.push({ page: plan.regions[0].page, kind: 'auxiliary', message: '目录侧栏已单独保留，可在原页查看。' });
  if (retained) warnings.push({ page: 1, kind: 'auxiliary-edited', message: '部分侧栏与正文合并或已有编辑、批注，已保留供手动检查。' });
  return { ...doc, english, chinese, auxiliary, warnings, layoutVersion: plan.version };
}
module.exports = { migrateDocument, separateAuxiliary, reflow, text };
