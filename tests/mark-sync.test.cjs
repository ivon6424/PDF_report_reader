const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./ts-loader.cjs');
const { mapRanges } = load('src/mark-sync.ts');

// Leaves are the inline children of one paragraph: offsets inside its content,
// plus the text each one carries (a hardBreak carries none).
const leaf = (start, text) => ({ start, end: start + Math.max(1, text.length), text });

test('a fully selected paragraph maps to the whole counterpart paragraph', () => {
  const english = [leaf(0, 'Revenue growth ')];
  const chinese = [leaf(0, '收入增长')];
  assert.deepEqual(mapRanges(english, chinese, 0, 15), [[0, 4]]);
});

test('a whole span selects the counterpart span without borrowing its neighbours', () => {
  const english = [leaf(0, 'Revenue '), leaf(8, '12%'), leaf(11, ' in Asia')];
  const chinese = [leaf(0, '收入'), leaf(2, '12%'), leaf(5, '来自亚洲')];
  // Select exactly the middle span ("12%").
  assert.deepEqual(mapRanges(english, chinese, 8, 11), [[2, 5]]);
});

test('a partial selection maps proportionally inside the paired span only', () => {
  const english = [leaf(0, 'Revenue growth remains strong')];
  const chinese = [leaf(0, '收入增长依然强劲')];
  const [[start, stop]] = mapRanges(english, chinese, 0, 7);
  assert.equal(start, 0);
  assert.ok(stop > 0 && stop < 8, `partial selection must stay inside the translation, got ${stop}`);
  const [[tailStart, tailStop]] = mapRanges(english, chinese, 20, 27);
  assert.ok(tailStart > 0 && tailStop === 8, `the tail maps to the end of the translation, got ${tailStart}-${tailStop}`);
});

test('a span count mismatch produces no ranges at all', () => {
  const english = [leaf(0, 'Revenue '), leaf(8, '12%')];
  const chinese = [leaf(0, '收入12%')];
  assert.deepEqual(mapRanges(english, chinese, 0, 11), []);
});

test('empty counterpart spans and selections outside the paragraph are skipped', () => {
  const english = [leaf(0, 'Revenue '), leaf(8, '12%')];
  const chinese = [leaf(0, ''), leaf(0, '12%')];
  // The first span has no text (translation fallback), so only the second maps.
  assert.deepEqual(mapRanges(english, chinese, 0, 11), [[0, 3]]);
  assert.deepEqual(mapRanges(english, chinese, 30, 40), []);
  assert.deepEqual(mapRanges([], [], 0, 10), []);
});

test('the mirrored range never crosses a paragraph boundary', () => {
  const english = [leaf(0, 'One'), leaf(3, ' two')];
  const chinese = [leaf(0, '一'), leaf(1, ' 二')];
  const ranges = mapRanges(english, chinese, 0, 7);
  for (const [start, stop] of ranges) assert.ok(start < 4 && stop <= 4);
});
