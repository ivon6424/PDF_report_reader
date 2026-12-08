const test = require('node:test');
const assert = require('node:assert');
const visual = require('../electron/visual.cjs');

const page = (number, risks) => ({ page: number, risks });

test('page-top candidates outrank ordinary risky pages', () => {
  const queue = visual.rank([page(4, ['multiple-columns']), page(50, ['multiple-columns'])], {
    headerPages: new Set([50]),
  });
  assert.deepStrictEqual(queue.map(p => p.page), [50, 4]);
});

test('a rejected preflight page outranks one that was never sent', () => {
  const queue = visual.rank([page(3, []), page(9, []), page(12, [])], {
    preflightPages: new Map([[9, 'local'], [12, 'skipped']]),
  });
  assert.deepStrictEqual(queue.map(p => p.page), [9, 12, 3]);
});

test('evidence of local rules failing outranks a bare table warning', () => {
  const queue = visual.rank([page(2, ['extraction-review']), page(40, ['cover-with-metadata'])], {});
  assert.deepStrictEqual(queue.map(p => p.page), [40, 2]);
});

test('the first pages no longer swallow the budget', () => {
  // The regression this ranking exists for: pages 4-6 were ordinary risky pages
  // and took every request, while page 50 carried the only real evidence.
  const queue = visual.rank([
    page(4, ['multiple-columns']),
    page(5, ['multiple-columns']),
    page(6, ['extraction-review']),
    page(50, ['excluded-text-review']),
  ], {});
  assert.strictEqual(queue[0].page, 50);
});

test('pages that can never be requested rank last, even with a page-top hit', () => {
  const queue = visual.rank([page(1, ['no-text-layer']), page(30, ['multiple-columns'])], {
    headerPages: new Set([1]),
  });
  assert.deepStrictEqual(queue.map(p => p.page), [30, 1]);
});

test('equal scores keep page order so a rerun is identical', () => {
  const input = [page(7, ['multiple-columns']), page(3, ['multiple-columns']), page(5, ['multiple-columns'])];
  assert.deepStrictEqual(visual.rank(input, {}).map(p => p.page), [3, 5, 7]);
  assert.deepStrictEqual(visual.rank(input, {}).map(p => p.page), [3, 5, 7]);
});

test('the input array is left alone', () => {
  const input = [page(2, ['multiple-columns']), page(1, ['cover-with-metadata'])];
  visual.rank(input, {});
  assert.deepStrictEqual(input.map(p => p.page), [2, 1]);
});

test('empty and option-less input is safe', () => {
  assert.deepStrictEqual(visual.rank([], {}), []);
  assert.deepStrictEqual(visual.rank([page(1, ['multiple-columns'])]).map(p => p.page), [1]);
});

test('an unknown risk label neither throws nor scores', () => {
  const queue = visual.rank([page(8, ['something-new']), page(9, ['multiple-columns'])], {});
  assert.deepStrictEqual(queue.map(p => p.page), [9, 8]);
});
