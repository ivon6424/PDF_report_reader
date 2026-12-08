const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path');
const { AiService, plain } = require('../electron/ai.cjs');
const { cleanInline } = require('../electron/translation-format.cjs');
const secure = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
const text = (value, marks = []) => ({ type: 'text', text: value, marks });
const paragraph = (...content) => ({ type: 'paragraph', content });
const document = (...content) => ({ type: 'doc', content });
async function setup(handler, settings = {}) {
  const root = await fs.mkdtemp(path.join(__dirname, '../tmp/translation-tiers-')), calls = [];
  const ai = new AiService(root, secure, { fetch: async (_, options) => {
    const body = JSON.parse(options.body), input = JSON.parse(body.messages[1].content); calls.push(input);
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items: handler(input, calls.length) }) } }] });
  } });
  await ai.save({ enabled: true, provider: 'custom', baseUrl: 'https://example.test', model: 'mock', apiKey: 'fake', ...settings });
  return { ai, calls, root };
}
test('cosmetic markup and paragraph breaks are repaired without a correction request', async () => {
  const { ai, calls } = await setup(input => input.map(i => ({ id: i.id, spans: ['## **收入**\n\n<b>增长12%</b>。'] })));
  const source = document(paragraph(text('Revenue grew 12%.'))), before = structuredClone(source);
  const result = await ai.translate(source);
  assert.equal(plain(result.content), '收入增长12%。'); assert.equal(calls.length, 1);
  assert.equal(result.validation.corrections, 0); assert.equal(result.localRepairs, 1); assert.deepEqual(source, before);
  const repeated = await ai.translate(source); assert.equal(repeated.requests, 0); assert.deepEqual(repeated.content, result.content);
});
test('cosmetic span mismatch keeps every returned character as plain text and survives restart', async () => {
  const { ai, root, calls } = await setup(input => input.map(i => ({ id: i.id, spans: ['收入增长12%，前景稳定。'] })));
  const source = document(paragraph(text('Revenue '), text('grew 12%', [{ type: 'bold' }]), text(', with a stable outlook.'))), before = structuredClone(source);
  const result = await ai.translate(source);
  assert.equal(calls.length, 1); assert.equal(result.translatedSegments, 1); assert.equal(result.validation.corrections, 0);
  assert.equal(plain(result.content), '收入增长12%，前景稳定。'); assert.equal(result.content.content[0].content.length, 1);
  assert.ok(result.warnings.some(w => w.kind === 'translation-plain-format')); assert.deepEqual(source, before);
  const resumed = new AiService(root, secure, { fetch: () => { throw Error('Must use cache'); } });
  assert.deepEqual((await resumed.translate(source)).content, result.content);
  const { getSchema } = require('@tiptap/core');
  const StarterKit = require('@tiptap/starter-kit').default;
  getSchema([StarterKit]).nodeFromJSON(result.content).check();
});
test('style fallback cannot excuse actual values and only explicit selected retry regenerates the failed item', async () => {
  const { ai, calls } = await setup((input, n) => input.map(i => ({ id: i.id, spans: [i.id === 't0' && n === 1 ? '收入13%' : i.id === 't0' ? '收入12%' : '成本3%'] })));
  const source = document(paragraph(text('Revenue '), text('12%', [{ type: 'bold' }])), paragraph(text('Costs 3%')));
  const initial=await ai.translate(source); assert.equal(initial.requests,1);assert.equal(initial.unresolvedSegments.length,1);
  const result = await ai.translate(source,undefined,[],{selectedIds:['t0']});
  assert.deepEqual(calls.map(c => c.map(i => i.id)), [['t0', 't1'], ['t0']]);
  assert.equal(plain(result.content), '收入12%成本3%'); assert.equal(result.validation.corrections, 0);
});
test('plain fallback stays within each table cell and leaves images and source unchanged', async () => {
  const { ai } = await setup(input => input.map(i => ({ id: i.id, spans: [i.tableContext.column === 0 ? '收入12%' : '成本3%'] })));
  const source = document({ type: 'table', content: [{ type: 'tableRow', content: [12, 3].map((n, i) => ({ type: 'tableCell', content: [paragraph(text(i ? 'Costs ' : 'Revenue '), text(n + '%', [{ type: 'bold' }]))] })) }] }, { type: 'image', attrs: { src: 'original.png' } });
  const before = structuredClone(source), result = await ai.translate(source);
  const cells = result.content.content[0].content[0].content;
  assert.deepEqual(cells.map(plain), ['收入12%', '成本3%']); assert.deepEqual(result.content.content[1], source.content[1]); assert.deepEqual(source, before);
});
test('link span mismatches remain blocking while matching link slots retain targets', async () => {
  const { ai, calls } = await setup((input, n) => input.map(i => ({ id: i.id, spans: n === 1 ? ['阅读报告'] : ['阅读', '报告'] })));
  const source = document(paragraph(text('Read '), text('report', [{ type: 'link', attrs: { href: 'https://example.test/report' } }])));
  const initial=await ai.translate(source);assert.equal(initial.unresolvedSegments.length,1);assert.equal(calls.length,1);
  const result = await ai.translate(source,undefined,[],{selectedIds:['t0']}); assert.equal(calls.length, 2);
  assert.equal(result.content.content[0].content[1].marks[0].attrs.href, 'https://example.test/report');
});
test('preferred terms prompt review; mandatory terms and unchanged English require review', async () => {
  const { ai, calls } = await setup(input => input.map(i => ({ id: i.id, spans: ['债券回报'] })), { glossary: '? yield = 收益率' });
  const result = await ai.translate(document(paragraph(text('Bond yield'))));
  assert.equal(calls.length, 1); assert.equal(result.validation.status, 'passed-with-warnings'); assert.equal(result.validation.corrections, 0);
  assert.ok(result.warnings.some(w => w.kind === 'translation-glossary'));
  const mandatory = await setup(input => input.map(i => ({ id: i.id, spans: ['债券回报'] })), { glossary: 'yield = 收益率' });
  assert.equal((await mandatory.ai.translate(document(paragraph(text('Bond yield'))))).validation.status, 'partial'); assert.equal(mandatory.calls.length, 1);
  const prose = 'The economy continues to expand at a steady pace, although household spending is beginning to slow.';
  const unchanged = await setup(input => input.map(i => ({ id: i.id, spans: [prose] })), { strictValidation: false });
  assert.equal((await unchanged.ai.translate(document(paragraph(text(prose))))).validation.status, 'partial');
});
test('cosmetic cleanup preserves signs, quantities, URLs and unknown literal markup', () => {
  assert.equal(cleanInline('- 5%'), '- 5%'); assert.equal(cleanInline('+ 5%'), '+ 5%');
  assert.equal(cleanInline('**-5%**'), '-5%'); assert.equal(cleanInline('1. 展望'), '1. 展望');
  assert.equal(cleanInline('[报告](https://example.test/12)'), '[报告](https://example.test/12)');
  assert.equal(cleanInline('<custom>12%</custom>'), '<custom>12%</custom>');
});
test('missing, duplicate and empty items still cannot be accepted as cosmetic repairs', async () => {
  for (const entries of [[], [{ id: 't0', spans: [] }], [{ id: 't0', spans: [''] }], [{ id: 't0', spans: ['译文'] }, { id: 't0', spans: ['译文'] }]]) {
    const { ai, calls } = await setup(() => entries);
    const result = await ai.translate(document(paragraph(text('Outlook'))));
    assert.equal(result.translatedSegments, 0); assert.equal(result.validation.status, 'partial'); assert.equal(calls.length, 1);
  }
});
