const { test } = require('node:test');
const assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path');
const { AiService, plain } = require('../electron/ai.cjs');
const { applyLocatedReview } = require('../electron/translation-review.cjs');
const secure = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
const text = (text, marks = []) => ({ type: 'text', text, marks });
const p = (...content) => ({ type: 'paragraph', content });
const doc = (...content) => ({ type: 'doc', content });
const response = items => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items }) } }] });
async function setup(handler) {
  const root = await fs.mkdtemp(path.join(__dirname, '../tmp/manual-translation-')), calls = [];
  const ai = new AiService(root, secure, { fetch: async (_, options) => {
    const body = JSON.parse(options.body), items = JSON.parse(body.messages[1].content);
    calls.push(items); assert.doesNotMatch(body.messages[0].content, /FORMAT CORRECTION/);
    return handler(items, calls.length);
  } });
  await ai.save({ enabled: true, provider: 'custom', baseUrl: 'https://example.test', model: 'mock', apiKey: 'fake' });
  return { ai, root, calls };
}
test('wrong facts are retained as candidates once; ordinary continue never retries them', async () => {
  const { ai, calls } = await setup(items => response(items.map(i => ({ id: i.id, spans: [i.id === 't0' ? '收入13%' : '成本3%'] }))));
  const source = doc(p(text('Revenue 12%')), p(text('Costs 3%'))), before = structuredClone(source);
  const first = await ai.translate(source);
  assert.equal(calls.length, 1); assert.equal(first.validation.corrections, 0); assert.equal(first.translatedSegments, 1);
  assert.equal(plain(first.content), 'Revenue 12%成本3%'); assert.deepEqual(first.unresolvedSegments[0].draft, ['收入13%']);
  const continued = await ai.translate(source);
  assert.equal(calls.length, 1); assert.equal(continued.requests, 0); assert.equal(continued.unresolvedSegments.length, 1); assert.deepEqual(source, before);
  const retried = await ai.translate(source, undefined, [], { selectedIds: ['t0'], recoveryRecord: first });
  assert.equal(calls.length, 2); assert.deepEqual(calls[1].map(i => i.id), ['t0']); assert.equal(retried.validation.corrections, 0);
});
test('malformed, truncated, missing and duplicate output never splits or regenerates automatically', async () => {
  for (const handler of [
    () => new Response('invalid json'),
    () => Response.json({ choices: [{ finish_reason: 'length', message: { content: '{"items":[]}' } }] }),
    () => response([]),
    () => response([{ id: 't0', spans: ['收入12%'] }, { id: 't0', spans: ['收入12%'] }])
  ]) {
    const { ai, calls } = await setup(handler), source = doc(p(text('Revenue 12%')), p(text('Costs 3%')));
    const result = await ai.translate(source); assert.equal(calls.length, 1); assert.equal(result.validation.corrections, 0);
    assert.equal(result.unresolvedSegments.length, 2); assert.equal(result.translatedSegments, 0);
    assert.equal((await ai.translate(source)).requests, 0); assert.equal(calls.length, 1);
  }
});
test('network/429 failures pause without automatic retry', async () => {
  for (const handler of [() => { throw new TypeError('offline'); }, () => new Response('', { status: 429 })]) {
    const { ai, calls } = await setup(handler);
    const result = await ai.translate(doc(p(text('Revenue 12%'))));
    assert.equal(calls.length, 1); assert.equal(result.validation.status, 'paused'); assert.equal(result.pendingSegments.length, 1);
  }
});
test('manual adoption handles cosmetic span mismatches and never overwrites neighboring edits', async () => {
  const { ai } = await setup(items => response(items.map(i => ({ id: i.id, spans: [i.id === 't0' ? '收入13%' : '成本3%'] }))));
  const source = doc(p(text('Revenue '), text('12%', [{ type: 'bold' }])), p(text('Costs 3%')));
  const result = await ai.translate(source), candidate = result.unresolvedSegments[0];
  result.content.content[1].content[0].text = '用户编辑的其他段落';
  const accepted = applyLocatedReview(source, result.content, 't0', candidate.source, candidate.draft, result.segmentLocations);
  assert.equal(plain(accepted.content), '收入13%用户编辑的其他段落'); assert.equal(accepted.content.content[0].content.length, 1);
  const retained = await ai.translate(source, undefined, [], { manualEntries: [{ ...candidate }] });
  assert.equal(retained.requests, 0); assert.equal(retained.manualSegments, 1); assert.equal(retained.translatedSegments, 1);
  assert.equal(retained.validation.status, 'passed-with-warnings'); assert.match(plain(retained.content), /^收入13%/);
});
test('edited target or changed original is refused before replacing a selected segment', async () => {
  const { ai } = await setup(items => response(items.map(i => ({ id: i.id, spans: ['收入13%'] }))));
  const source = doc(p(text('Revenue 12%'))), result = await ai.translate(source), candidate = result.unresolvedSegments[0];
  const edited = structuredClone(result.content); edited.content[0].content[0].text = '已手动编辑';
  assert.throws(() => applyLocatedReview(source, edited, 't0', candidate.source, candidate.draft, result.segmentLocations), /编辑/);
  assert.throws(() => applyLocatedReview(doc(p(text('Revenue 15%'))), result.content, 't0', candidate.source, candidate.draft, result.segmentLocations), /修改/);
});

test('removing cosmetic slots updates later segment locations in the same paragraph', () => {
  const { buildLocations, replaceLocated, nodesAt } = require('../electron/translation-locations.cjs');
  const content = doc(p(text('First '), text('12%', [{ type: 'bold' }]), text('Second 3%')));
  const nodes = content.content[0].content;
  const items = [{ id: 't0', spans: ['First ', '12%'] }, { id: 't1', spans: ['Second 3%'] }];
  const locations = buildLocations(content, items, [[nodes[0], nodes[1]], [nodes[2]]]);
  const first = replaceLocated(content, locations, items[0], ['第一12%']);
  assert.deepEqual(first.segmentLocations.t1.paths, [[0, 1]]);
  const second = replaceLocated(first.content, first.segmentLocations, items[1], ['第二3%']);
  assert.equal(plain(second.content), '第一12%第二3%');
  assert.equal(nodesAt(second.content, second.segmentLocations.t0)[0].text, '第一12%');
  assert.equal(plain(content), 'First 12%Second 3%');
});

test('document review candidates survive changed generation settings without automatic retry', async () => {
  const { ai, calls } = await setup(items => response(items.map(i => ({ id: i.id, spans: ['收入13%'] }))));
  const source = doc(p(text('Revenue 12%'))), first = await ai.translate(source);
  await ai.save({ ...await ai.settings(), translationInstructions: 'New style' });
  const resumed = await ai.translate(source, undefined, [], { recoveryRecord: first, reviewEntries: first.unresolvedSegments });
  assert.equal(calls.length, 1); assert.equal(resumed.requests, 0);
  assert.deepEqual(resumed.unresolvedSegments[0].draft, ['收入13%']);
});

test('legacy adoption refuses a target that is no longer the retained English source', () => {
  assert.throws(() => applyLocatedReview(doc(p(text('Revenue 12%'))), doc(p(text('用户已编辑'))), 't0', ['Revenue 12%'], ['收入13%']), /不再是原文/);
});
