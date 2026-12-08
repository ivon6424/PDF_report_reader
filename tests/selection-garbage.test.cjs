const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sanitize, garbageSpans, countGarbage } = require('../electron/garbage-spans.cjs');
const { prepareSelection, validatePlan, applyPlan, inlineText } = require('../electron/selection-format.cjs');

const text = value => ({ type: 'text', text: value });
const p = (...content) => ({ type: 'paragraph', content });
const tree = (...content) => ({ type: 'doc', content });
const document = english => ({ id: 'garbage', english, chinese: tree(p(text('保留中文'))), comments: [], notes: '' });
const select = (doc, paths = [[0]]) => ({ language: 'english', blocks: paths.map(path => {
  const source = inlineText(path.reduce((node, index) => node.content[index], doc.english));
  return { path, source, start: 0, end: source.length };
}) });
function run(original, paths, change) {
  const context = prepareSelection(original, select(original, paths));
  const items = context.items.map(item => ({ id: item.id, spans: [...item.spans], kind: 'keep', level: null, mergeNext: false }));
  change(items, context);
  const plans = validatePlan(context, { summary: '整理', items }, {});
  return { context, plans, ...applyPlan(original, context, plans) };
}

test('the program repairs known mojibake and drops unreadable bytes without a model', () => {
  assert.equal(sanitize('Donâ€™t â€œquoteâ€\u009d'), 'Don’t “quote”');
  assert.equal(sanitize('Value 12%.\ufffd\ue001\u200b'), 'Value 12%.');
  const result = run(document(tree(p(text('Donâ€™t touch')))), [[0]], () => {});
  // The model echoed the cleaned span, and the repair still reaches the document.
  assert.equal(inlineText(result.doc.english.content[0]), 'Don’t touch');
  assert.equal(result.changed, true);
  assert.equal(result.cleaned, 1);
});

test('unrecoverable runs are announced to the model and may be deleted, and only they', () => {
  const source = '成本 ÐŸÑ€Ð¸Ð²ÐµÑ‚ 上升';
  const spans = garbageSpans(source);
  assert.equal(spans.length, 1);
  assert.equal(spans[0].kind, 'mojibake');
  const context = prepareSelection(document(tree(p(text(source)))), select(document(tree(p(text(source))))));
  assert.equal(context.items[0].garbage.length, 1);
  assert.equal(context.items[0].garbage[0].kind, 'mojibake');
  const result = run(document(tree(p(text(source)))), [[0]], items => { items[0].spans = ['成本  上升']; });
  assert.equal(inlineText(result.doc.english.content[0]), '成本  上升');
  assert.equal(result.cleaned, 1);
});

test('a selection that is nothing but garbage is still a valid request', () => {
  const original = document(tree(p(text('\ufffd\ue001'))));
  const context = prepareSelection(original, select(original));
  assert.equal(context.items[0].spans.length, 1);
  const plans = validatePlan(context, { summary: '清理', items: context.items.map(item => ({ id: item.id, spans: [''], kind: 'keep', level: null, mergeNext: false })) }, {});
  assert.equal(applyPlan(original, context, plans).doc.english.content[0].content.length, 0);
});

test('deleting a repaired apostrophe is a content change when repair is off', () => {
  const original = document(tree(p(text('Donâ€™t touch'))));
  const payload = select(original); payload.repair = false;
  const context = prepareSelection(original, payload);
  const items = context.items.map(item => ({ id: item.id, spans: [...item.spans], kind: 'keep', level: null, mergeNext: false }));
  items[0].spans = ['Dont touch'];
  assert.throws(() => validatePlan(context, { summary: '整理', items }, {}), /改写/);
});

test('with repair on, a punctuation fix is applied rather than refused', () => {
  // Repair mode is the reader's own call on a selection they are reading; a
  // dropped apostrophe is a wording change, not a fact change.
  const original = document(tree(p(text('Donâ€™t touch'))));
  const result = run(original, [[0]], items => { items[0].spans = ['Dont touch']; });
  assert.equal(result.doc.english.content[0].content[0].text, 'Dont touch');
  assert.equal(result.plans[0].repaired, true);
});

test('one risky paragraph no longer discards the rest of the selection', () => {
  const original = document(tree(p(text('Keep these  words')), p(text('Revenue 12%')), p(text('Costs  3%'))));
  const result = run(original, [[0], [1], [2]], items => { items[0].spans = ['Keep these words']; items[1].spans = ['Revenue 13%']; items[2].spans = ['Costs 3%']; });
  assert.equal(result.refused, 1);
  assert.equal(result.doc.english.content[0].content[0].text, 'Keep these words', 'a whitespace repair still applies');
  assert.equal(result.doc.english.content[1].content[0].text, 'Revenue 12%', 'a refused paragraph keeps its original text');
  assert.equal(result.doc.english.content[2].content[0].text, 'Costs 3%', 'the other paragraphs still apply');
  assert.match(result.plans[1].refused, /改写/);
  assert.match(result.edits.map(edit => edit.reason).join('|'), /清理所选文字的换行/);
  assert.equal(result.edits.length, 2, 'only the two accepted paragraphs are recorded as edits');
});

test('when nothing survives the checks the whole selection is refused without touching the document', () => {
  const original = document(tree(p(text('Revenue 12%.')), p(text('Costs 3%.'))));
  assert.throws(() => run(original, [[0], [1]], items => { items[0].spans = ['Revenue 13%.']; items[1].spans = ['Costs 4%.']; }), /改写/);
  assert.equal(inlineText(original.english.content[0]), 'Revenue 12%.');
});

test('whitespace repair, wraps and garbage can be combined in one paragraph', () => {
  const original = document(tree(p(text('Demand  is'), { type: 'hardBreak' }, text('growing. ÐŸÑ€Ð¸\ufffd'))));
  const result = run(original, [[0]], items => { items[0].spans = ['Demand is', ' ', 'growing. ']; });
  assert.equal(inlineText(result.doc.english.content[0]), 'Demand is growing. ');
  assert.equal(countGarbage(original.english.content[0].content.map(node => node.text || '').join('')), 2);
  assert.equal(result.cleaned, 2);
});
