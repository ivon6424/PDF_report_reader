const test = require('node:test');
const assert = require('node:assert/strict');
const { groupDuplicates, normalizeTitle } = require('../electron/duplicates.cjs');

const hash = value => value.repeat(64);

test('the same PDF imported twice is one file group', () => {
  const groups = groupDuplicates([
    { id: 'a', title: '中国宏观 2026', pages: 20, sha256: hash('a'), updatedAt: '2026-10-01' },
    { id: 'b', title: '中国宏观 2026 副本', pages: 20, sha256: hash('a'), updatedAt: '2026-10-02' },
    { id: 'c', title: '其他报告', pages: 10, sha256: hash('c'), updatedAt: '2026-10-03' },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].kind, 'file');
  assert.deepEqual(groups[0].documents.map(item => item.id), ['a', 'b']);
});

test('a re-downloaded report is caught by the normalised title', () => {
  const groups = groupDuplicates([
    { id: 'a', title: 'Global Rates Outlook.pdf', pages: 30, sha256: hash('a') },
    { id: 'b', title: 'Global Rates Outlook (1)', pages: 30, sha256: hash('b') },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].kind, 'title');
});

test('the same finding is not reported twice', () => {
  const groups = groupDuplicates([
    { id: 'a', title: '同名报告', sha256: hash('a') },
    { id: 'b', title: '同名报告', sha256: hash('a') },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].kind, 'file');
});

test('documents without a hash are still compared by title', () => {
  const groups = groupDuplicates([
    { id: 'a', title: '利率月报', sha256: '' },
    { id: 'b', title: '利率月报', sha256: '' },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].kind, 'title');
});

test('distinct titles and singletons produce no groups', () => {
  assert.deepEqual(groupDuplicates([
    { id: 'a', title: 'Alpha', sha256: hash('a') },
    { id: 'b', title: 'Beta', sha256: hash('b') },
  ]), []);
});

test('title normalisation removes spacing, punctuation and copy suffixes', () => {
  assert.equal(normalizeTitle('Global Rates Outlook (2).pdf'), normalizeTitle('global  rates-outlook'));
});
