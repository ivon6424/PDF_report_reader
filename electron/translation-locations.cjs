const { createHash } = require('node:crypto');
const { normalizeEntry, finishPlainFallbacks } = require('./translation-format.cjs');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function pathsOf(content) {
  const paths = new Map();
  function walk(node, location) { paths.set(node, location); (node.content || []).forEach((child, i) => walk(child, [...location, i])); }
  walk(content, []); return paths;
}
function buildLocations(content, items, refs) {
  const paths = pathsOf(content);
  return Object.fromEntries(items.map((item, i) => {
    const nodes = refs[i].filter(node => paths.has(node));
    return [item.id, { sourceHash: hash(item.spans), targetHash: hash(nodes), paths: nodes.map(n => paths.get(n)) }];
  }));
}
function nodesAt(content, entry) {
  if (!entry?.paths?.length) throw Error('译文位置记录缺失，请先继续全文翻译以刷新对应关系。');
  const nodes = entry.paths.map(location => location.reduce((node, i) => node?.content?.[i], content));
  if (nodes.some(node => node?.type !== 'text') || hash(nodes) !== entry.targetHash) throw Error('该段译文或位置已被编辑，未覆盖现有内容；请先继续全文翻译以刷新对应关系。');
  return nodes;
}
function replaceLocated(content, locations, item, draft) {
  const entry = locations[item.id];
  if (entry?.sourceHash !== hash(item.spans)) throw Error('该片段原文已变化，无法应用旧结果。');
  const target = structuredClone(content), refs = nodesAt(target, entry);
  const tracked = new Map();
  for (const [id, location] of Object.entries(locations)) {
    try { tracked.set(id, nodesAt(target, location)); } catch { /* Leave stale mappings invalid. */ }
  }
  // Validate protected marks against the actual target slots; prose/values are
  // either already checked or explicitly accepted by the person.
  const normalized = normalizeEntry({ ...item, spans: refs.map(n => n.text) }, { id: item.id, spans: draft }, refs);
  const spans = normalized.fallback ? refs.map((_, i) => i ? '' : normalized.spans.join('')) : normalized.spans;
  refs.forEach((node, i) => { node.text = spans[i]; });
  finishPlainFallbacks(target, new Set(normalized.fallback ? refs : []));
  const paths = pathsOf(target), updated = structuredClone(locations);
  for (const [id, nodes] of tracked) {
    const present = nodes.filter(node => paths.has(node));
    updated[id] = { ...updated[id], paths: present.map(node => paths.get(node)), targetHash: hash(present) };
  }
  return { content: target, segmentLocations: updated };
}
module.exports = { buildLocations, nodesAt, replaceLocated };
