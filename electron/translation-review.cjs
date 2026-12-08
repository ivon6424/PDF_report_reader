// A rejected translation draft may only reach the document through an explicit
// human decision. This module owns the one invariant that decision depends on:
// the draft must still belong to the same source text, and it must fit the same
// source locations. Nothing here re-validates numbers or terms — the person already
// read them, and the accepted segment is recorded as a manual decision.
const { prepareTranslation } = require('./translation.cjs');
const { translationItems } = require('./ai.cjs');
const { buildLocations, replaceLocated, nodesAt } = require('./translation-locations.cjs');

// Canonical ids come from the prepared tree, exactly as translation produced
// them: the raw English tree can split text leaves differently and shift ids.
function locateSegment(english, segmentId, source) {
  const prepared = prepareTranslation(structuredClone(english));
  const canonical = translationItems(prepared);
  const index = canonical.items.findIndex(item => item.id === segmentId);
  if (index < 0) throw new Error('原文结构已变化，无法定位该片段，请重新翻译。');
  if (Array.isArray(source) && JSON.stringify(canonical.items[index].spans) !== JSON.stringify(source))
    throw new Error('该片段原文已被修改，草稿不再对应，请重新翻译该片段。');
  return { prepared, canonical, index };
}

// Writes the draft into the span slots that produced it. Returns the Chinese tree;
// the caller decides when to persist it.
function applyReviewDraft(english, chinese, segmentId, source, draft) {
  if (!Array.isArray(draft) || !draft.length) throw new Error('该片段没有可采纳的译文草稿，请重新翻译。');
  const { prepared, canonical, index } = locateSegment(english, segmentId, source);
  const target = chinese ? structuredClone(chinese) : prepared;
  const slots = (chinese ? translationItems(target) : canonical);
  if (slots.items.length !== canonical.items.length || !slots.refs[index] || slots.refs[index].length !== draft.length)
    throw new Error('译文结构已变化，无法写入该片段，请重新翻译。');
  draft.forEach((text, position) => { if (typeof text !== 'string') throw new Error('译文草稿内容无效，请重新翻译。'); });
  draft.forEach((text, position) => { slots.refs[index][position].text = text; });
  return target;
}


// New records carry exact text-node paths so translated lengths and cosmetic
// fallbacks cannot shift the target segment. Old records use the guarded legacy
// mapping only while their item/span counts still agree.
function reviewLocations(english, chinese, locations) {
  if (locations) return locations;
  const canonical = translationItems(prepareTranslation(english));
  const target = translationItems(structuredClone(chinese));
  if (canonical.items.length !== target.items.length || canonical.refs.some((refs, i) => refs.length !== target.refs[i].length))
    throw Error('旧译文对应关系已变化，请先继续全文翻译以刷新位置记录。');
  // Rebuild on the real tree, since path discovery uses object identity.
  const actual = translationItems(chinese);
  return buildLocations(chinese, canonical.items, actual.refs);
}
function applyLocatedReview(english, chinese, segmentId, source, draft, locations) {
  const { canonical, index } = locateSegment(english, segmentId, source);
  const mapped = reviewLocations(english, chinese, locations);
  if (!locations && nodesAt(chinese, mapped[segmentId]).map(n => n.text).join('') !== canonical.items[index].spans.join(''))
    throw Error('旧译文缺少可靠的位置记录，且该位置不再是原文；未覆盖现有内容，请先继续全文翻译以刷新对应关系。');
  return replaceLocated(chinese, mapped, canonical.items[index], draft);
}
function manualEntries(doc) {
  const result = [];
  for (const entry of doc.translation?.manualAccepts || []) {
    try {
      locateSegment(doc.english, entry.id, entry.source);
      const locations = reviewLocations(doc.english, doc.chinese, doc.translation.segmentLocations);
      result.push({ ...entry, draft: nodesAt(doc.chinese, locations[entry.id]).map(n => n.text) });
    } catch { /* Never restore a manual decision onto changed source or target. */ }
  }
  return result;
}
// The bulk form of the per-segment decision. One segment that no longer matches
// its source must not abort the rest: it is reported back and stays in the queue,
// while every segment that still applies is written. Nothing here re-validates
// numbers or terms — the person accepted the list.
function applyAllReviews(english, chinese, locations, reviews) {
  let content = chinese, mapped = locations;
  const accepted = [], failed = [];
  for (const entry of reviews) {
    try {
      const applied = applyLocatedReview(english, content, entry.id, entry.source, entry.draft, mapped);
      content = applied.content; mapped = applied.segmentLocations;
      accepted.push(entry);
    } catch (error) { failed.push({ id: entry.id, page: entry.page, reason: error.message }); }
  }
  return { content, segmentLocations: mapped, accepted, failed };
}
module.exports = { applyReviewDraft, locateSegment, reviewLocations, applyLocatedReview, applyAllReviews, manualEntries };
