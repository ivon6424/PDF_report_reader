const { test } = require('node:test');
const assert = require('node:assert/strict');
const { applyAllReviews, applyLocatedReview } = require('../electron/translation-review.cjs');
const { prepareTranslation } = require('../electron/translation.cjs');
const { translationItems, plain } = require('../electron/ai.cjs');
const { buildLocations } = require('../electron/translation-locations.cjs');

const text = (value, marks) => ({ type: 'text', text: value, ...(marks ? { marks } : {}) });
const p = (...content) => ({ type: 'paragraph', content });
const tree = (...content) => ({ type: 'doc', content });

function fixture(sources, targets) {
  const english = tree(...sources.map(value => p(text(value))));
  const chinese = tree(...targets.map(value => p(text(value))));
  const canonical = translationItems(prepareTranslation(english));
  const target = translationItems(chinese);
  const locations = buildLocations(chinese, canonical.items, target.refs);
  const reviews = canonical.items.map((item, index) => ({ id: item.id, page: 1, reason: '数字与原文不一致', source: item.spans, draft: [`译${index}`] }));
  return { english, chinese, canonical, locations, reviews };
}

test('bulk acceptance writes every segment that still applies in one pass', () => {
  const { english, chinese, locations, reviews } = fixture(['Revenue 12%', 'Costs 3%'], ['收入99%', '成本99%']);
  const result = applyAllReviews(english, chinese, locations, reviews);
  assert.equal(result.accepted.length, 2);
  assert.equal(result.failed.length, 0);
  assert.equal(plain(result.content), '译0译1');
  assert.deepEqual(reviews.map(entry => entry.id), ['t0', 't1']);
});

test('a stale or empty candidate is reported and left in the queue without blocking the rest', () => {
  const { english, chinese, canonical, locations, reviews } = fixture(['Revenue 12%', 'Costs 3%', 'Margin 4%'], ['收入99%', '成本99%', '毛利99%']);
  const stale = { ...reviews[2], source: ['Margin 9%'] };
  const request = [reviews[0], { ...reviews[1], draft: null }, stale];
  const result = applyAllReviews(english, chinese, locations, request);
  assert.deepEqual(result.accepted.map(entry => entry.id), [reviews[0].id]);
  assert.deepEqual(result.failed.map(entry => entry.id), [reviews[1].id, stale.id]);
  assert.match(result.failed[0].reason, /草稿|对应关系/);
  assert.match(result.failed[1].reason, /修改|变化/);
  assert.equal(plain(result.content), '译0成本99%毛利99%', 'the untouched paragraphs keep their text');
  assert.equal(canonical.items.length, 3);
});

test('locations keep tracking after a segment changes length', () => {
  const { english, chinese, locations, reviews } = fixture(['Revenue 12%', 'Costs 3%'], ['收入99%', '成本99%']);
  const longer = [{ ...reviews[0], draft: ['营收一百二十三亿元'] }, reviews[1]];
  const result = applyAllReviews(english, chinese, locations, longer);
  assert.equal(result.failed.length, 0);
  assert.equal(plain(result.content), '营收一百二十三亿元译1');
  // The second segment still maps onto the node it belongs to, not the first.
  const single = applyLocatedReview(english, result.content, 't1', reviews[1].source, ['成本3%'], result.segmentLocations);
  assert.equal(plain(single.content), '营收一百二十三亿元成本3%');
});
