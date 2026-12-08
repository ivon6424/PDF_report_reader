const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./ts-loader.cjs');
const { decisionReport, acceptKey } = load('src/ai-decisions.tsx');
const { adoptExclusion, adoptPagePlan, undoAccept } = require('../electron/decision-apply.cjs');

const paragraph = (page, blockId, value) => ({ type: 'paragraph', attrs: { page, blockId }, content: [{ type: 'text', text: value }] });
const fixture = () => ({
  id: 'doc-1',
  english: { content: [
    paragraph(1, 'p1-b1', 'Tiffany Wilding 11/10/2026 | 6 min read'),
    paragraph(1, 'p1-b2', 'Inflation is sticky, but this isn\u2019t 2022 all over again.'),
  ] },
  blocks: [{ id: 'p1-b1', page: 1, kind: 'text', bbox: [40, 30, 400, 42], text: 'Tiffany Wilding', font: { size: 9 } }],
  auxiliary: [],
  warnings: [],
  readingAudit: { bodyPages: [1], excludedPages: [], removed: {}, retained: { textBlocks: 0, tables: 0, figures: 0 }, status: 'ok', scope: '' },
});

test('a refused exclusion can be adopted: the text leaves the body but is archived, not deleted', () => {
  const doc = fixture();
  const result = adoptExclusion(doc, { key: 'k1', page: 1, source: 'visual', kind: 'exclusion', role: 'author', text: 'Tiffany Wilding 11/10/2026 | 6 min read' });
  assert.equal(result.removed, 1);
  assert.equal(result.doc.english.content.length, 1);
  assert.match(result.doc.english.content[0].content[0].text, /Inflation is sticky/);
  assert.equal(result.doc.auxiliary.length, 1);
  assert.match(result.doc.auxiliary[0].text, /Tiffany Wilding/);
  assert.equal(result.doc.auxiliary[0].kind, 'manual-author');
  assert.equal(result.doc.decisionAccepts.length, 1);
  assert.equal(result.doc.decisionAccepts[0].auxIds.length, 1);
  // The original document is untouched: the caller decides when to persist.
  assert.equal(doc.english.content.length, 2);
});

test('undo puts an adopted exclusion back where it was', () => {
  const doc = fixture();
  const adopted = adoptExclusion(doc, { key: 'k1', page: 1, source: 'visual', kind: 'exclusion', role: 'author', text: 'Tiffany Wilding 11/10/2026 | 6 min read' }).doc;
  const restored = undoAccept(adopted, 'k1');
  assert.equal(restored.english.content.length, 2);
  assert.match(restored.english.content[0].content[0].text, /Tiffany Wilding/);
  assert.deepEqual(restored.decisionAccepts, []);
  assert.equal(restored.auxiliary.every(item => item.restored), true);
});

test('adoption fails loudly instead of guessing when the text is gone', () => {
  const doc = fixture();
  assert.throws(() => adoptExclusion(doc, { key: 'k1', page: 1, source: 'visual', kind: 'exclusion', role: 'author', text: 'some text that is not in this document at all' }), /没有在正文里找到/);
});

test('a refused whole-page plan is applied as written, and the page keeps the plan order', () => {
  const doc = fixture();
  const units = [
    { id: 'p1l0', kind: 'text', text: 'Inflation is sticky', bbox: [40, 100, 400, 112], content: [{ type: 'text', text: 'Inflation is sticky' }] },
    { id: 'p1l1', kind: 'text', text: 'But this isn\u2019t 2022', bbox: [40, 120, 400, 132], content: [{ type: 'text', text: 'But this isn\u2019t 2022' }] },
  ];
  const groups = [{ ids: ['p1l0'], role: 'heading', level: 1 }, { ids: ['p1l1'], role: 'body' }];
  const result = adoptPagePlan(doc, { key: 'k2', page: 1, source: 'preflight', kind: 'page', }, groups, units);
  assert.deepEqual(result.warnings, []);
  const nodes = result.doc.english.content;
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].type, 'heading');
  assert.equal(nodes[0].attrs.level, 1);
  assert.equal(nodes[1].type, 'paragraph');
  assert.deepEqual(nodes[1].attrs.sourceIds, ['p1l1']);
  assert.equal(result.doc.chinese, undefined);
});

test('a plan that leaves text out says so, and still applies exactly what the reader asked for', () => {
  const doc = fixture();
  const units = [
    { id: 'p1l0', kind: 'text', text: 'Covered line', bbox: [40, 100, 400, 112], content: [{ type: 'text', text: 'Covered line' }] },
    { id: 'p1l1', kind: 'text', text: 'Forgotten line with real analysis', bbox: [40, 120, 400, 132], content: [{ type: 'text', text: 'Forgotten line with real analysis' }] },
  ];
  const result = adoptPagePlan(doc, { key: 'k3', page: 1, source: 'preflight', kind: 'page' }, [{ ids: ['p1l0'], role: 'body', level: 0 }], units);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /没有覆盖这一页的 1 行文字/);
  assert.doesNotMatch(JSON.stringify(result.doc.english), /Forgotten line/);
  assert.match(result.doc.warnings.at(-1).message, /强行采用/);
  assert.equal(result.doc.decisionAccepts[0].warnings.length, 1);
});

test('undoing a page plan restores the previous body for that page', () => {
  const doc = fixture();
  const units = [{ id: 'p1l0', kind: 'text', text: 'Replacement text', bbox: [40, 100, 400, 112], content: [{ type: 'text', text: 'Replacement text' }] }];
  const adopted = adoptPagePlan(doc, { key: 'k4', page: 1, source: 'preflight', kind: 'page' }, [{ ids: ['p1l0'], role: 'body', level: 0 }], units).doc;
  assert.doesNotMatch(JSON.stringify(adopted.english), /Inflation is sticky/);
  const restored = undoAccept(adopted, 'k4');
  assert.match(JSON.stringify(restored.english), /Inflation is sticky/);
  assert.equal(restored.decisionAccepts.length, 0);
  assert.equal(restored.warnings.some(item => item.kind === 'manual-plan'), false);
});

test('the panel moves a manually adopted refusal into the adopted group and keeps the audit intact', () => {
  const decision = { scope: 'region', role: 'legal', code: 'exclusion', verdict: 'downgraded', reason: '独立检查认为排除依据不足，已按正文保留', text: 'This report is for professional clients only' };
  const doc = {
    preflightAudit: { pages: [{ page: 3, status: 'accepted', decisions: [decision] }] },
    decisionAccepts: [{ key: acceptKey({ source: 'preflight', page: 3, kind: 'exclusion', role: 'legal', text: 'This report is for professional clients only' }), page: 3, source: 'preflight', kind: 'exclusion', role: 'legal', text: 'This report is for professional clients only', at: '2026-11-12T00:00:00.000Z' }],
  };
  const report = decisionReport(doc);
  assert.equal(report.refused.length, 0);
  assert.equal(report.adopted.length, 1);
  assert.equal(report.adopted[0].manual.key, doc.decisionAccepts[0].key);
  assert.match(report.adopted[0].title, /免责声明与披露/);
  // The card carries the human verdict as a tag; the headline stays the plain
  // description of what was actually done to the text.
  assert.doesNotMatch(report.adopted[0].title, /没同意|采纳的/);
  // The validators' own record is never rewritten by a human decision.
  assert.equal(doc.preflightAudit.pages[0].decisions[0].verdict, 'downgraded');
});
