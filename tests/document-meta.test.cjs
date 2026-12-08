const test = require('node:test');
const assert = require('node:assert/strict');
const { documentMeta, findDate, firstLine } = require('../electron/document-meta.cjs');

test('the organisation and author come from information already separated locally', () => {
  const meta = documentMeta({
    title: 'Global Rates Outlook',
    auxiliary: [
      { kind: 'running-furniture', text: 'Strictly private' },
      { kind: 'publisher-label', text: 'GOLDMAN SACHS\nGlobal Investment Research' },
      { kind: 'author-block', text: 'Jane Doe\nChief Rates Strategist' },
    ],
  });
  assert.equal(meta.org, 'GOLDMAN SACHS');
  assert.equal(meta.author, 'Jane Doe');
});

test('a long disclosure block is never mistaken for an organisation', () => {
  const meta = documentMeta({
    title: 'Report',
    auxiliary: [{ kind: 'publisher-label', text: 'This document is a marketing communication and must not be redistributed in any form whatsoever.' }],
  });
  assert.equal(meta.org, '');
});

test('a plausible report date is read from the title', () => {
  assert.equal(findDate('中国宏观_2024年5月'), '2024-05');
  assert.equal(findDate('rates-20240515'), '2024-05');
  assert.equal(findDate('2026/9 月报'), '2026-09');
});

test('an implausible number is not treated as a date', () => {
  assert.equal(findDate('Volume 20241399'), '');
  assert.equal(findDate('no date here'), '');
});

test('missing auxiliary leaves every field empty instead of guessing', () => {
  assert.deepEqual(documentMeta({ title: 'Untitled' }), { org: '', author: '', docDate: '' });
  assert.deepEqual(documentMeta(null), { org: '', author: '', docDate: '' });
});

test('firstLine collapses whitespace and skips empty leading lines', () => {
  assert.equal(firstLine('\n  Acme   Research \nsecond'), 'Acme Research');
});
