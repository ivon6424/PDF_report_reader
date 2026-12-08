// A person may overrule the independent checks. Nothing here re-runs them: the
// plan is applied exactly as the model wrote it, and every consequence is
// reported back as a warning the reader can read and undo. The audit record is
// never edited — a manual decision is stored beside it, keyed by the proposal's
// identity, so a rebuild cannot launder a refusal into an acceptance.
const { text } = require('./layout.cjs');
const { archiveNodes, restoreAuxiliary, hash } = require('./cleanup.cjs');
const { sourceIds, semanticHash } = require('./reading.cjs');

const EXCLUDE = new Set(['author', 'publication', 'legal', 'decoration']);
const GRAPHIC = new Set(['figure', 'table', 'asset']);
const normalize = value => String(value || '').replace(/\s+/g, ' ').trim();

// Ledger units carry a finished node; inspection units carry plain spans. Both
// become the same thing here so one builder serves preflight and visual plans.
function spansOf(unit) {
  if (unit.node) return structuredClone(unit.node.content || []);
  if (Array.isArray(unit.content) && unit.content.length) return structuredClone(unit.content);
  return [{ type: 'text', text: unit.text || '' }];
}

function nodeFromGroup(page, group, units) {
  const heading = group.role === 'heading';
  const level = heading ? Math.min(6, Math.max(1, Number(group.level) || 1)) : undefined;
  const node = {
    type: heading ? 'heading' : 'paragraph',
    attrs: { page, blockId: units[0].id, sourceIds: units.map(u => u.id), readingRole: group.role, ...(heading ? { level, sourceHeading: true } : {}) },
    content: [],
  };
  for (const unit of units) {
    // Same join rule the validators use: a space only where the source did not
    // already break the line at a hyphen or a space.
    if (node.content.length && !/[-\s]$/.test(text(node))) node.content.push({ type: 'text', text: ' ' });
    node.content.push(...spansOf(unit));
  }
  return node;
}

function pageAssetNodes(doc, page) {
  const nodes = (doc.english?.content || []).filter(node => node.attrs?.page === page && node.type === 'image');
  return nodes.map(node => structuredClone(node));
}

// Applies `groups` (in the order the model returned them) to one page. Every
// unit the plan does not mention is reported, never silently kept or dropped:
// the reader chose to apply the plan as it stands.
function buildPage(doc, page, groups, units) {
  const byId = new Map(units.map(unit => [unit.id, unit]));
  const nodes = [], removed = [], warnings = [], used = new Set();
  const assets = pageAssetNodes(doc, page);
  let assetIndex = 0, unmatchedGraphics = 0;
  for (const group of groups) {
    const items = (group.ids || []).map(id => byId.get(id)).filter(Boolean);
    if (!items.length) continue;
    items.forEach(unit => used.add(unit.id));
    if (EXCLUDE.has(group.role)) {
      removed.push({ ids: items.map(u => u.id), role: group.role, text: items.map(u => u.text || '').join('\n') });
      continue;
    }
    const graphic = GRAPHIC.has(group.role) || items.some(unit => unit.kind && unit.kind !== 'text');
    if (graphic) {
      // Charts and tables are page crops made by the importer. A forced plan
      // cannot re-cut them, so the picture already on this page is reused in
      // place; a plan with more figures than the page has is reported.
      if (assetIndex < assets.length) nodes.push(assets[assetIndex++]);
      else if (items[0]?.node) nodes.push(structuredClone(items[0].node));
      else unmatchedGraphics++;
      continue;
    }
    nodes.push(nodeFromGroup(page, group, items));
  }
  while (assetIndex < assets.length) nodes.push(assets[assetIndex++]);
  if (unmatchedGraphics) warnings.push(`方案里有 ${unmatchedGraphics} 处图表没有对应的原页图像，这一处只跳过了它的文字。`);
  const missing = units.filter(unit => !used.has(unit.id));
  if (missing.length) {
    const chars = missing.reduce((total, unit) => total + normalize(unit.text).length, 0);
    warnings.push(`方案没有覆盖这一页的 ${missing.length} 行文字（约 ${chars} 字），按你的选择原样执行，这些文字不会出现在正文里。原 PDF 仍可查看。`);
  }
  return { nodes, removed, warnings };
}

function splicePage(doc, page, nodes) {
  const result = structuredClone(doc);
  const blocks = new Map((doc.blocks || []).map(block => [block.id, block]));
  const pagesOf = node => [...new Set([node.attrs?.page, ...sourceIds(node).map(id => blocks.get(id)?.page)].filter(Boolean))];
  const output = [];
  let inserted = false;
  for (const node of result.english.content || []) {
    const pages = pagesOf(node);
    if (pages.includes(page)) { if (!inserted) { output.push(...nodes.map(node => structuredClone(node))); inserted = true; } continue; }
    if (!inserted) {
      const first = Math.min(...pages);
      if (Number.isFinite(first) && first > page) { output.push(...nodes.map(node => structuredClone(node))); inserted = true; }
    }
    output.push(node);
  }
  if (!inserted) output.push(...nodes.map(node => structuredClone(node)));
  result.english.content = output.length ? output : [{ type: 'paragraph' }];
  require('./reading.cjs').setAssets(result.english, doc.id);
  const bodyPages = [...new Set(result.english.content.map(node => node.attrs?.page).filter(Boolean))].sort((a, b) => a - b);
  result.readingAudit = { ...result.readingAudit, bodyPages, excludedPages: (result.readingAudit?.excludedPages || []).filter(item => !bodyPages.includes(item.page)) };
  result.readingBaseline = result.english.content.map(node => ({ key: sourceIds(node).join('|'), hash: hash(node), semanticHash: semanticHash(node) }));
  result.readingSourceHash = hash(result.english);
  result.chineseStale = !!result.chinese;
  return result;
}

// Which body nodes belong to the refused proposal? Ids are exact; the page
// region index is exact; the quoted text is the only fallback old records have.
function locateNodes(doc, payload) {
  const nodes = doc.english?.content || [];
  const wanted = new Set(payload.ids || []);
  const prefixes = Number.isInteger(payload.region) ? [`preflight-p${payload.page}-r${payload.region}`] : [];
  const found = [];
  for (const [index, node] of nodes.entries()) {
    if (node.attrs?.page !== payload.page || !['paragraph', 'heading'].includes(node.type)) continue;
    const ids = sourceIds(node);
    if (wanted.size && ids.some(id => wanted.has(id))) { found.push(index); continue; }
    if (prefixes.length && ids.some(id => prefixes.some(prefix => id === prefix || id.startsWith(prefix + '-')))) { found.push(index); continue; }
  }
  if (found.length) return found;
  const target = normalize(payload.text).slice(0, 40);
  if (target.length < 8) return [];
  for (const [index, node] of nodes.entries()) {
    if (node.attrs?.page !== payload.page || !['paragraph', 'heading'].includes(node.type)) continue;
    if (normalize(text(node)).includes(target)) found.push(index);
  }
  return found;
}

function recordAccept(doc, payload) {
  const accept = {
    key: payload.key, page: payload.page, source: payload.source, kind: payload.kind,
    role: payload.role, text: payload.text, at: new Date().toISOString(),
  };
  return { ...doc, decisionAccepts: [...(doc.decisionAccepts || []).filter(item => item.key !== accept.key), accept] };
}

function adoptExclusion(doc, payload) {
  const indexes = locateNodes(doc, payload);
  if (!indexes.length) throw new Error('没有在正文里找到这段内容，可能已经重建或改动过；请先重建阅读稿再试。');
  const archived = archiveNodes(doc, indexes, {
    kind: 'manual-' + (payload.role || 'unknown'),
    reason: '你在「AI 判断」里采纳了 AI 的意见，把这处移出正文',
  });
  const added = archived.auxiliary.slice(-indexes.length);
  const next = recordAccept(archived, payload);
  next.decisionAccepts[next.decisionAccepts.length - 1].auxIds = added.map(item => item.id);
  return { doc: next, removed: indexes.length };
}

// Applies a stored whole-page plan. `units` describes the page as it is now, so
// a plan for a page that has since changed cannot be applied to the wrong text.
function adoptPagePlan(doc, payload, groups, units, notes = []) {
  if (!Array.isArray(groups) || !groups.length) throw new Error('这一页没有留下可用的 AI 方案。');
  const before = (doc.english?.content || []).filter(node => node.attrs?.page === payload.page);
  if (!before.length) throw new Error('这一页当前没有正文，无法应用 AI 方案。');
  const built = buildPage(doc, payload.page, groups, units);
  if (!built.nodes.length) throw new Error('AI 方案应用后这一页没有剩下任何内容，已放弃，未改动正文。');
  let next = splicePage(doc, payload.page, built.nodes);
  next.auxiliary = [...(next.auxiliary || []), ...built.removed.map(item => ({
    id: `manual-p${payload.page}-${item.role}-${Math.random().toString(16).slice(2, 10)}`,
    page: payload.page, kind: 'manual-' + item.role, text: item.text, bbox: [], restored: false,
    reason: '你强行采用整页 AI 方案时，这段被判为非正文并移出',
  }))];
  const warnings = [...built.warnings, ...notes];
  next = recordAccept(next, payload);
  const accept = next.decisionAccepts[next.decisionAccepts.length - 1];
  accept.warnings = warnings;
  accept.saved = { nodes: before.map(node => structuredClone(node)) };
  next.warnings = [...(next.warnings || []), { page: payload.page, kind: 'manual-plan', message: '这一页按你的选择强行采用了 AI 方案' + (warnings.length ? '：' + warnings.join('；') : '。') + ' 可在这条建议下撤回。' }];
  return { doc: next, warnings };
}

function undoAccept(doc, key) {
  const accept = (doc.decisionAccepts || []).find(item => item.key === key);
  if (!accept) throw new Error('没有找到这条人工采纳记录，可能已经撤回过了。');
  if (accept.kind === 'page' && accept.saved?.nodes?.length) {
    let next = splicePage(doc, accept.page, accept.saved.nodes);
    next.warnings = (next.warnings || []).filter(item => !(item.kind === 'manual-plan' && item.page === accept.page));
    next.decisionAccepts = (doc.decisionAccepts || []).filter(item => item.key !== key);
    return next;
  }
  // Region decisions put the text in the auxiliary archive; restoring it reuses
  // the same path as the button in the 核对 panel.
  let next = doc;
  for (const identifier of accept.auxIds || []) {
    if (!(next.auxiliary || []).some(item => (item.id || '') === identifier && !item.restored)) continue;
    next = restoreAuxiliary(next, identifier);
  }
  next.decisionAccepts = (next.decisionAccepts || []).filter(item => item.key !== key);
  return next;
}

module.exports = { adoptExclusion, adoptPagePlan, undoAccept, locateNodes, buildPage, normalize };
