const { test } = require('node:test');
const assert = require('node:assert/strict');
const { prepareSelection, validatePlan, applyPlan, promptFor, factsHold, inlineText: inline } = require('../electron/selection-format.cjs');

const ZH = '提议逆转去年财政方案中的支出削减，这将使2027年支出增加约GDP的0.25%。就自主支出和/或扩大医疗保险补贴达成协议，可能使该总额略有增加。';

const text = value => ({ type: 'text', text: value });
const p = (...content) => ({ type: 'paragraph', content });
const tree = (...content) => ({ type: 'doc', content });
const page = chinese => ({
  id: 'repair',
  english: tree(p(text('Repair mode must never touch the English column.'))),
  chinese: tree(p(text(chinese))),
  comments: [], notes: '',
});

function attempt(chinese, replacement, repair = true) {
  const doc = page(chinese);
  const payload = { language: 'chinese', repair, blocks: [{ path: [0], source: chinese, start: 0, end: chinese.length }] };
  const context = prepareSelection(doc, payload);
  const output = { summary: '修正表述', items: context.items.map(item => ({ id: item.id, spans: [replacement], kind: 'keep', level: null, mergeNext: false })) };
  try {
    const plans = validatePlan(context, output, {});
    const applied = applyPlan(doc, context, plans);
    return { context, plans, applied };
  } catch (error) {
    return { context, error };
  }
}

test('repair mode is on for both columns unless the caller turns it off', () => {
  const doc = page(ZH);
  const payload = { language: 'chinese', blocks: [{ path: [0], source: ZH, start: 0, end: ZH.length }] };
  assert.equal(prepareSelection(doc, payload).repair, true);
  assert.equal(prepareSelection(doc, { ...payload, repair: false }).repair, false);
  const source = 'Demand is falling.';
  const english = { id: 'repair', english: tree(p(text(source))), chinese: tree(p(text(ZH))), comments: [], notes: '' };
  assert.equal(prepareSelection(english, { language: 'english', blocks: [{ path: [0], source, start: 0, end: source.length }] }).repair, true,
    'the reader selects a passage and invokes the pass themselves');
});

test('an English rewording is applied, and the trade-off is the reader\'s to accept', () => {
  const source = 'Demand is falling and the outlook is weakening.';
  const english = { id: 'repair', english: tree(p(text(source))), chinese: tree(p(text(ZH))), comments: [], notes: '' };
  const payload = { language: 'english', blocks: [{ path: [0], source, start: 0, end: source.length }] };
  const context = prepareSelection(english, payload);
  const output = { summary: 'x', items: [{ id: context.items[0].id, spans: ['Demand is rising and the outlook is strengthening.'], kind: 'keep', level: null, mergeNext: false }] };
  const plans = validatePlan(context, output, {});
  const applied = applyPlan(english, context, plans);
  assert.equal(applied.repaired, 1);
  assert.match(inline(applied.doc.english.content[0]), /rising/);
  // Rewriting the source column invalidates the translation, and says so.
  assert.equal(applied.doc.chineseStale, true);
});

test('an English repair still cannot drop a capitalised identifier', () => {
  assert.equal(factsHold('The FOMC meeting is on 5 November.', 'The Fed meeting is on 5 November.', {}), false);
  assert.equal(factsHold('The FOMC meeting is on 5 November.', 'The FOMC meets on 5 November.', {}), true);
});

test('a Chinese paragraph may spell an English acronym out in Chinese', () => {
  assert.equal(factsHold('GDP增速为0.25%。', '国内生产总值增速为0.25%。', {}), true);
});

test('the repair prompt is added on top of the cleaning contract, not instead of it', () => {
  assert.match(promptFor(true), /Repair mode is ON/);
  assert.match(promptFor(true), /delete corrupted encoding/, 'the cleaning rules still apply');
  assert.doesNotMatch(promptFor(false), /Repair mode is ON/);
});

test('a repaired sentence with the same numbers is accepted and applied', () => {
  const repaired = '我们提议逆转去年财政方案中的支出削减，此举将使2027年支出增加约GDP的0.25%。就自主支出和/或扩大医疗保险补贴达成协议，可能使该总额略有增加。';
  const result = attempt(ZH, repaired);
  assert.ok(result.applied, result.error?.message);
  assert.equal(result.applied.repaired, 1);
  assert.match(result.applied.doc.chinese.content[0].content[0].text, /我们提议逆转/);
  assert.deepEqual(result.applied.doc.english, page(ZH).english, 'the other column is untouched');
});

test('a repair that changes a figure is refused and the paragraph keeps its text', () => {
  const wrong = '我们提议逆转去年财政方案中的支出削减，此举将使2028年支出增加约GDP的0.3%。就自主支出和/或扩大医疗保险补贴达成协议，可能使该总额略有增加。';
  const result = attempt(ZH, wrong);
  assert.ok(result.error, 'the only block was refused, so the run is refused as a whole');
  assert.match(result.error.message, /数字、单位、名称或篇幅/);
});

test('dropping a percentage is refused', () => {
  const dropped = '我们提议逆转去年财政方案中的支出削减，此举将使2027年支出增加。就自主支出和/或扩大医疗保险补贴达成协议，可能使该总额略有增加。';
  assert.equal(attempt(ZH, dropped).applied, undefined);
});

test('a language switch is refused', () => {
  const english = 'We propose reversing the spending cuts in last year fiscal package, which would boost spending by an estimated 0.25% of GDP in 2027.';
  assert.equal(attempt(ZH, english).applied, undefined);
});

test('a summary is refused because it is no longer the same paragraph', () => {
  assert.equal(attempt(ZH, '提议逆转削减，支出略增。').applied, undefined);
});

test('repair off restores the literal contract', () => {
  const repaired = '我们提议逆转去年财政方案中的支出削减，此举将使2027年支出增加约GDP的0.25%。就自主支出和/或扩大医疗保险补贴达成协议，可能使该总额略有增加。';
  assert.equal(attempt(ZH, repaired, false).applied, undefined);
});

test('a partial selection may be cleaned but not rewritten', () => {
  const doc = page(ZH);
  const payload = { language: 'chinese', blocks: [{ path: [0], source: ZH, start: 2, end: 30 }] };
  const context = prepareSelection(doc, payload);
  const output = { summary: '修正表述', items: context.items.map(item => ({ id: item.id, spans: ['去年财政方案中的支出削减，此举将使2027年'], kind: 'keep', level: null, mergeNext: false })) };
  assert.throws(() => validatePlan(context, output, {}), /整段选中/);
});

test('factsHold keeps wording changes and rejects fact changes', () => {
  const base = '支出增加约GDP的0.25%，影响有限。';
  assert.equal(factsHold(base, '支出增幅约为GDP的0.25%，因此影响有限。', {}), true);
  assert.equal(factsHold(base, '支出增加约GDP的0.5%，影响有限。', {}), false);
  assert.equal(factsHold(base, '支出增加约GDP的0.25%。', {}), true, 'dropping a clause of the same paragraph is allowed by size');
});
