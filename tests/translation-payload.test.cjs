const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), { createHash } = require('node:crypto');
const { AiService, translationItems, batches, TRANSLATE_PROMPT, requestOptions } = require('../electron/ai.cjs');
const { prepareTranslation, translationPayload, translationBatches } = require('../electron/translation.cjs');
const { policyKey, policyPrompt } = require('../electron/format-policy.cjs');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const p = text => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = content => ({ type: 'doc', content });
const secure = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
async function setup(fetch) {
  const root = await fs.mkdtemp(path.join(__dirname, '../tmp/payload-'));
  const ai = new AiService(root, secure, { fetch });
  await ai.save({ enabled: true, provider: 'custom', baseUrl: 'https://example.test', model: 'mock', apiKey: 'fake' });
  return { root, ai };
}

test('wire encoding is lossless for formatted spans, long context, hard breaks and tables', () => {
  const source = doc([
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Growth outlook' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'Growth ' }, { type: 'text', text: '12%', marks: [{ type: 'bold' }] }, { type: 'text', text: ' next year.' }] },
    p('Long paragraph context. '.repeat(240)),
    { type: 'paragraph', content: [{ type: 'text', text: 'First' }, { type: 'hardBreak' }, { type: 'text', text: 'Second' }] },
    { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [p('Profit')] }] }, { type: 'tableRow', content: [{ type: 'tableCell', content: [p('12%')] }] }] }
  ]);
  const { items } = translationItems(prepareTranslation(source)), before = structuredClone(items);
  const payload = translationPayload(items);
  assert.ok(payload.some(i => !Object.hasOwn(i, 'fullText')));
  assert.ok(payload.some(i => Object.hasOwn(i, 'fullText')));
  assert.ok(payload.some(i => i.tableContext?.header === 'Profit'));
  assert.ok(payload.some(i => i.fullText === 'First\nSecond'));
  assert.deepEqual(payload.map(i => Object.hasOwn(i, 'fullText') ? i : { ...i, fullText: i.spans.join('') }), items);
  assert.deepEqual(items, before);
  const nearMatch = { id: 'x', spans: ['Same text'], fullText: 'Same text ' };
  assert.equal(translationPayload([nearMatch])[0].fullText, 'Same text ');
});

test('batching measures compact payload while returning original refs and preserving limits', () => {
  const { items } = translationItems(doc(Array.from({ length: 30 }, (_, i) => p('Paragraph ' + i + ' ' + 'a'.repeat(900)))));
  const compact = translationBatches(items, 32768, batches), legacy = translationBatches(items, 32768, batches, false);
  assert.ok(compact.length < legacy.length);
  assert.deepEqual(compact.flat(), items);
  compact.flat().forEach((item, i) => assert.equal(item, items[i]));
  compact.forEach(batch => {
    assert.ok(batch.length <= 64);
    assert.ok(translationPayload(batch).reduce((sum, item) => sum + JSON.stringify(item).length, 0) <= 26000);
  });
  // No residual batches: one pass packs until a real limit is reached, so a
  // non-final batch must be blocked either by the item cap or by the character
  // budget of the next item.
  const size = item => JSON.stringify(item).length;
  compact.slice(0, -1).forEach((batch, index) => {
    const chars = translationPayload(batch).reduce((sum, item) => sum + size(item), 0);
    assert.ok(batch.length === 64 || chars + size(translationPayload([compact[index + 1][0]])[0]) > 26000);
  });
  assert.ok(translationBatches(items, 1800, batches).length > compact.length);
});

test('normal and manual requests use compact payload; truncated output never splits automatically', async () => {
  const seen = [];
  const { ai } = await setup(async (_, options) => {
    const body = JSON.parse(options.body), items = JSON.parse(body.messages[1].content), prompt = body.messages[0].content;
    seen.push({ items, prompt });
    assert.ok(items.every(i => !Object.hasOwn(i, 'fullText')));
    assert.match(prompt, /fullText is optional/);
    if (items.length > 1) return Response.json({ choices: [{ finish_reason: 'length', message: { content: '{' } }] });
    const correction = prompt.includes('FORMAT CORRECTION');
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items: items.map(i => ({ id: i.id, spans: [correction ? '增长12%' : '增长13%'] })) }) } }] });
  });
  const source=doc([p('Growth 12%'), p('Growth 12%')]);
  const initial=await ai.translate(source);assert.equal(seen.length,1);assert.equal(initial.unresolvedSegments.length,2);
  const result = await ai.translate(source,undefined,[],{selectedIds:['t0']});
  assert.equal(result.translatedSegments, 0);
  assert.equal(result.validation.status, 'partial');
  assert.equal(seen.length,2);assert.deepEqual(seen[1].items.map(i=>i.id),['t0']);
  assert.equal(seen.filter(r => r.prompt.includes('FORMAT CORRECTION')).length, 0);
  assert.doesNotMatch(JSON.stringify(result.content), /13%/);
});

test('v0.5.4 stable caches survive transport changes without requests', async () => {
  const { ai, root } = await setup(async () => { throw new Error('Cache must avoid requests'); });
  const source = doc([p('Growth 12%')]), cfg = await ai.raw();
  const { items, cacheContexts } = translationItems(prepareTranslation(source));
  const { formatInstructions, ...policy } = policyKey(cfg), opts = requestOptions(cfg);
  const system = policyPrompt(cfg, TRANSLATE_PROMPT, 'translation');
  const scope = [cfg.baseUrl, cfg.model, opts.reasoningEffort, opts.maxTokens, policy, system];
  const { id, page, ...canonical } = items[0], identity = hash([2, scope, canonical, cacheContexts[0]]);
  const cache = path.join(root, 'translation-cache'); await fs.mkdir(cache);
  await fs.writeFile(path.join(cache, 'v2-' + identity + '.json'), JSON.stringify({ version: 2, identity, spans: ['增长12%'], model: cfg.model }));
  assert.equal((await ai.translate(source)).requests, 0);
});

test('old batch-only caches still migrate using old boundaries and full-source proof', async () => {
  const { ai, root } = await setup(async () => { throw new Error('Legacy migration must avoid requests'); });
  const source = doc(Array.from({ length: 9 }, (_, i) => p('Paragraph ' + i + ' ' + 'a'.repeat(900))));
  const cfg = await ai.raw(), opts = requestOptions(cfg), { items } = translationItems(prepareTranslation(source));
  const scope = [cfg.baseUrl, cfg.model, opts.reasoningEffort, opts.maxTokens, policyKey(cfg)];
  const system = policyPrompt(cfg, TRANSLATE_PROMPT, 'translation'), cache = path.join(root, 'translation-cache');
  await fs.mkdir(cache);
  for (const batch of translationBatches(items, cfg.maxTokens, batches, false)) {
    await fs.writeFile(path.join(cache, hash([scope, system, batch]) + '.json'), JSON.stringify({ value: { items: batch.map(i => ({ id: i.id, spans: i.spans.map(s => '译' + s) })) } }));
  }
  const result = await ai.translate(source, undefined, [], { legacySourceHash: hash(source) });
  assert.equal(result.requests, 0); assert.equal(result.cachedSegments, items.length);
});
