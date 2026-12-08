const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { prepareSelection, validatePlan, applyPlan, inlineText } = require('../electron/selection-format.cjs');
const { AiService } = require('../electron/ai.cjs');
const { responseFormat } = require('../electron/format-policy.cjs');
const text = (text, marks) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const p = (...content) => ({ type: 'paragraph', content });
const tree = (...content) => ({ type: 'doc', content });
const document = english => ({ id: 'selection', english, chinese: tree(p(text('保留中文'))), comments: [], notes: '保留笔记' });
const select = (doc, paths = [[0]], language = 'english') => ({ language, blocks: paths.map(location => {
  const source = inlineText(location.reduce((node, i) => node.content[i], doc[language]));
  return { path: location, source, start: 0, end: source.length };
}) });
const plan = context => ({ summary: '整理所选内容', items: context.items.map(item => ({ id: item.id, spans: item.spans, kind: 'keep', level: null, mergeNext: false })) });
function run(original, payload, change) {
  const context = prepareSelection(original, payload), output = structuredClone(plan(context));
  change(output.items, context);
  return { context, ...applyPlan(original, context, validatePlan(context, output, {})) };
}

test('selected substring is the only text sent and changed, preserving prefix, suffix, marks and other documents', () => {
  const original = document(tree(p(text('before '), text('corrupt�', [{ type: 'bold' }, { type: 'annotation', attrs: { id: 'n' } }]), text(' after')), p(text('untouched'))));
  original.comments = [{ id: 'n', language: 'english', quote: 'corrupt�', body: '备注', orphaned: false }];
  const source = inlineText(original.english.content[0]);
  const result = run(original, { language: 'english', blocks: [{ path: [0], source, start: 7, end: 15 }] }, items => { items[0].spans = ['corrupt']; });
  assert.equal(result.doc.english.content[0].content.map(n => n.text).join(''), 'before corrupt after');
  assert.deepEqual(result.doc.english.content[0].content[1].marks, original.english.content[0].content[1].marks);
  assert.deepEqual(result.doc.english.content[1], original.english.content[1]);
  assert.deepEqual(result.doc.chinese, original.chinese); assert.equal(result.doc.chineseStale, true);
  assert.deepEqual(result.doc.comments, original.comments); assert.equal(result.doc.notes, original.notes);
  assert.doesNotMatch(JSON.stringify(result.context.items), /before|after|untouched|备注|保留中文/);
  assert.equal(original.english.content[0].content[1].text, 'corrupt�');
});

test('hard breaks and garbled-only marked spans clean up without losing adjacent style', () => {
  const original = document(tree(p(text('First', [{ type: 'bold' }]), { type: 'hardBreak' }, text('line.�'))));
  const result = run(original, select(original), items => { items[0].spans = ['First', ' ', 'line.']; });
  assert.equal(inlineText(result.doc.english.content[0]), 'First line.');
  assert.deepEqual(result.doc.english.content[0].content[0].marks, original.english.content[0].content[0].marks);
  const garbage = document(tree(p(text('�\ue001'))));
  assert.equal(run(garbage, select(garbage), items => { items[0].spans = ['']; }).doc.english.content[0].content.length, 0);
});

test('nested list and table cell selections preserve container shape and unselected cells', () => {
  const original = document(tree({ type: 'bulletList', content: [{ type: 'listItem', content: [p(text('Item�'))] }] },
    { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [p(text('Cell�'))] }, { type: 'tableCell', content: [p(text('Other cell'))] }] }] }));
  const result = run(original, select(original, [[0, 0, 0], [1, 0, 0, 0]]), items => { items[0].spans = ['Item']; items[1].spans = ['Cell']; });
  assert.equal(inlineText(result.doc.english.content[0].content[0].content[0]), 'Item');
  assert.deepEqual(result.doc.english.content[1].content[0].content[1], original.english.content[1].content[0].content[1]);
  assert.equal(result.context.items[0].canMergeNext, false); assert.equal(result.context.items[1].canSetKind, false);
});

test('full adjacent paragraphs can join a hyphenated line without moving unrelated paragraphs', () => {
  const original = document(tree({ ...p(text('An econo-')), attrs: { blockId: 'a' } }, { ...p(text('my expands.')), attrs: { blockId: 'b' } }, p(text('Later paragraph'))));
  const result = run(original, select(original, [[0], [1]]), items => { items[0].spans = ['An econo']; items[0].mergeNext = true; });
  assert.equal(inlineText(result.doc.english.content[0]), 'An economy expands.');
  assert.deepEqual(result.doc.english.content[0].attrs.sourceIds, ['a', 'b']);
  assert.deepEqual(result.doc.english.content[1], original.english.content[2]);
  assert.equal(original.english.content.length, 3);
});

test('selected headings can be restored but partial selections and verified headings cannot be restructured', () => {
  const original = document(tree(p(text('Research outlook'))));
  const result = run(original, select(original), items => { items[0].kind = 'heading'; items[0].level = 2; });
  assert.equal(result.doc.english.content[0].type, 'heading'); assert.equal(result.doc.english.content[0].attrs.level, 2);
  const partial = select(original); partial.blocks[0].end = 8;
  assert.throws(() => run(original, partial, items => { items[0].kind = 'heading'; items[0].level = 2; }), /超出/);
  const verified = document(tree({ type: 'heading', attrs: { sourceHeading: true, level: 3 }, content: [text('Research outlook')] }));
  assert.throws(() => run(verified, select(verified), items => { items[0].kind = 'paragraph'; }), /受保护/);
});

test('one-click formatting rejects number, identifier, markup and structure changes', () => {
  // Wording rewrites are repair mode's job and are covered in
  // selection-repair.test.cjs. This loop is the factual floor, which no mode
  // lifts: numbers, capitalised identifiers, links, markup and structure.
  for (const [source, after] of [['Revenue 12%.', 'Revenue 13%.'], ['FOMC 12%.', 'Fed 12%.'], ['1 2', '12'], ['Read https://example.com/a', 'Read https://example.com/b'], ['Heading', '**Heading**']]) {
    const original = document(tree(p(text(source))));
    assert.throws(() => run(original, select(original), items => { items[0].spans = [after]; }), /正文|文字|排版|链接|名称|数字|改写/);
  }
  const boundary = document(tree(p(text('now here')))), payload = select(boundary); payload.blocks[0].end = 4;
  assert.throws(() => run(boundary, payload, items => { items[0].spans = ['now']; }), /边界|整段/);
  const numbers = document(tree(p(text('1 2')))), numberSelection = select(numbers); numberSelection.blocks[0].end = 2;
  assert.throws(() => run(numbers, numberSelection, items => { items[0].spans = ['1']; }), /边界|整段/);
});

test('old text, duplicate targets, out of order, code and oversized regions are refused before any request', () => {
  const original = document(tree(p(text('One')), p(text('Two'))));
  const stale = select(original); stale.blocks[0].source = 'Changed'; assert.throws(() => prepareSelection(original, stale), /变化/);
  assert.throws(() => prepareSelection(original, select(original, [[0], [0]])), /重复/);
  assert.throws(() => prepareSelection(original, select(original, [[1], [0]])), /顺序/);
  const code = document(tree({ type: 'codeBlock', content: [text('x = 1')] })); assert.throws(() => prepareSelection(code, select(code)), /不支持/);
  const huge = document(tree(p(text('A'.repeat(8001))))); assert.throws(() => prepareSelection(huge, select(huge)), /较大/);
  const empty = document(tree(p(text('   ')))); assert.throws(() => prepareSelection(empty, select(empty)), /空白/);
});

test('same output is a no-op; later document edits refuse stale application', () => {
  const original = document(tree(p(text('An unchanged English paragraph with enough words to verify formatting is not mistaken for a failed Chinese translation.'))));
  const context = prepareSelection(original, select(original)), plans = validatePlan(context, plan(context), {});
  const result = applyPlan(original, context, plans);
  assert.equal(result.changed, false); assert.deepEqual(result.doc, original); assert.equal(result.edits.length, 0);
  const edited = structuredClone(original); edited.english.content.push(p(text('New paragraph')));
  assert.throws(() => applyPlan(edited, context, plans), /变化/);
});

test('Chinese selection changes only Chinese and does not mark the English document stale', () => {
  const original = document(tree(p(text('English untouched')))); original.chinese = tree(p(text('收入�增长12%。')));
  const result = run(original, select(original, [[0]], 'chinese'), items => { items[0].spans = ['收入增长12%。']; });
  assert.deepEqual(result.doc.english, original.english); assert.equal(result.doc.chineseStale, undefined);
  assert.equal(inlineText(result.doc.chinese.content[0]), '收入增长12%。');
});

test('schema and JSON modes share exactly one selection-only AI request and no automatic retry', async () => {
  const secure = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
  for (const structuredOutput of ['json', 'schema']) {
    const root = await fs.mkdtemp(path.join(__dirname, '../tmp/selection-format-unit-')), calls = [];
    const ai = new AiService(root, secure, { fetch: async (_, options) => {
      const body = JSON.parse(options.body), items = JSON.parse(body.messages[1].content); calls.push(body);
      assert.equal(items.length, 1); assert.doesNotMatch(JSON.stringify(items), /Neighbor/);
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ summary: '清理乱码', items: items.map(item => ({ id: item.id, spans: ['Value 12%.'], kind: 'keep', level: null, mergeNext: false })) }) } }] });
    } });
    await ai.save({ enabled: true, provider: 'custom', baseUrl: 'https://example.test', model: 'mock', apiKey: 'fake', structuredOutput });
    const original = document(tree(p(text('Value 12%.�')), p(text('Neighbor'))));
    const result = await ai.organizeSelection(original, select(original));
    assert.equal(calls.length, 1); assert.equal(result.plans[0].after, 'Value 12%.');
    if (structuredOutput === 'schema') assert.equal(calls[0].response_format.json_schema.name, 'reader_selection_format');
    assert.equal(ai.controller, null);
  }
  for (const handler of [() => new Response('', { status: 503 }), () => new Response('not json'), () => Response.json({ choices: [{ finish_reason: 'length', message: { content: '{}' } }] })]) {
    const root = await fs.mkdtemp(path.join(__dirname, '../tmp/selection-format-error-')); let calls = 0;
    const ai = new AiService(root, secure, { fetch: async () => { calls++; return handler(); } });
    await ai.save({ enabled: true, provider: 'custom', baseUrl: 'https://example.test', model: 'mock', apiKey: 'fake' });
    const original = document(tree(p(text('Value 12%.�'))));
    await assert.rejects(ai.organizeSelection(original, select(original))); assert.equal(calls, 1); assert.equal(ai.controller, null);
  }
  assert.equal(responseFormat({ structuredOutput: 'schema' }, 'selection-format', [{ id: 's0' }]).json_schema.strict, true);
});
