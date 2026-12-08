const { test } = require('node:test');
const assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path'), { createHash } = require('node:crypto');
const { AiService, translationItems, TRANSLATE_PROMPT, requestOptions, plain } = require('../electron/ai.cjs');
const { prepareTranslation } = require('../electron/translation.cjs');
const { policyKey, policyPrompt } = require('../electron/format-policy.cjs');
const { pageImages } = require('../electron/page-images.cjs');
const hash = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const p = (text, page = 1) => ({ type: 'paragraph', attrs: { page }, content: [{ type: 'text', text }] });
const doc = content => ({ type: 'doc', content });
const heading = text => ({ ...p(text), type: 'heading', attrs: { level: 1 } });
const secure = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
async function service() {
  const root = await fs.mkdtemp(path.join(__dirname, '../tmp/performance-cache-'));
  const sent = [];
  const ai = new AiService(root, secure, { fetch: async (_, options) => {
    const items = JSON.parse(JSON.parse(options.body).messages[1].content); sent.push(...items);
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items: items.map(i => ({ id: i.id, spans: i.spans.map(s => '译' + s) })) }) } }] });
  } });
  await ai.save({ enabled: true, provider: 'custom', baseUrl: 'https://example.test', model: 'mock', apiKey: 'fake' });
  return { ai, sent, root };
}

test('insertion and pagination reuse unchanged translations, remapping IDs and retaining styles', async () => {
  const { ai, sent, root } = await service();
  const source = doc(Array.from({ length: 24 }, (_, i) => p('Paragraph ' + i + ' at 12%')));
  await ai.translate(source); sent.length = 0;
  const next = structuredClone(source); next.content.unshift(p('New introduction'));
  next.content.forEach(n => { n.attrs.page = 3; n.content[0].marks = [{ type: 'bold' }]; });
  const restarted = new AiService(root, secure, { fetch: ai.fetch });
  const result = await restarted.translate(next);
  assert.equal(result.cachedSegments, 23); // One neighbour changed at the insertion boundary.
  assert.deepEqual(sent.map(i => i.spans[0]), ['New introduction', 'Paragraph 0 at 12%']);
  assert.equal(result.translatedSegments, 25);
  result.content.content.forEach((n, i) => { assert.equal(plain(n), '译' + plain(next.content[i])); assert.deepEqual(n.content[0].marks, [{ type: 'bold' }]); });
  assert.equal((await restarted.translate(next)).requests, 0);
});

test('format-only settings preserve translation cache; generation and translation rules invalidate it', async () => {
  const { ai } = await service(), source = doc([p('Growth 12%')]);
  await ai.translate(source);
  let cfg = await ai.settings();
  cfg = await ai.save({ ...cfg, formatInstructions: 'Preserve headings', lineHeight: 2 });
  assert.equal((await ai.translate(source)).requests, 0);
  for (const change of [{ translationInstructions: 'Literal translation' }, { model: 'mock-next' }, { maxTokens: 16384 }, { reasoningEffort: 'low' }]) {
    cfg = await ai.save({ ...cfg, ...change }); assert.equal((await ai.translate(source)).cachedSegments, 0);
  }
});

test('section, neighbouring prose and complete table context invalidate ambiguous cached text', async () => {
  const { ai, sent } = await service();
  const source = doc([heading('Bank earnings'), p('It rose 12%'), p('Next conclusion'), heading('Unrelated'), p('Retained body')]);
  await ai.translate(source); sent.length = 0;
  const next = structuredClone(source); next.content[0].content[0].text = 'River levels';
  const result = await ai.translate(next);
  assert.ok(sent.some(i => i.spans[0] === 'It rose 12%'));
  assert.equal(result.cachedSegments, 2);
  const table = header => doc([{ type: 'table', content: [
    { type: 'tableRow', content: [{ type: 'tableHeader', content: [p(header)] }] },
    { type: 'tableRow', content: [{ type: 'tableCell', content: [p('12%')] }] }
  ] }]);
  await ai.translate(table('a'.repeat(170) + 'Profit')); sent.length = 0;
  assert.equal((await ai.translate(table('a'.repeat(170) + 'Loss'))).cachedSegments, 0);
  assert.ok(sent.some(i => i.spans[0] === '12%'));
});

test('legacy migration requires unchanged full source and cannot bypass new context invalidation', async () => {
  const { ai, root, sent } = await service(), source = doc([heading('Bank earnings'), p('It rose 12%'), p('Next conclusion')]);
  const cfg = await ai.raw(), opts = requestOptions(cfg), key = [cfg.baseUrl, cfg.model, opts.reasoningEffort, opts.maxTokens, policyKey(cfg)];
  const system = policyPrompt(cfg, TRANSLATE_PROMPT, 'translation');
  const { items } = translationItems(prepareTranslation(source));
  const cache = path.join(root, 'translation-cache'); await fs.mkdir(cache);
  for (const item of items) await fs.writeFile(path.join(cache, hash([key, system, [item]]) + '.json'), JSON.stringify({ model: cfg.model, value: { items: [{ id: item.id, spans: item.spans.map(s => '旧译' + s) }] } }));
  const result = await ai.translate(source, undefined, [], { legacySourceHash: hash(source) });
  assert.equal(result.requests, 0); assert.equal(result.cachedSegments, 3);
  assert.match(plain(result.content), /旧译/);
  assert.equal((await fs.readdir(cache)).filter(f => f.startsWith('v2-')).length, 3);
  const changed = structuredClone(source); changed.content[0].content[0].text = 'River levels';
  const fresh = await ai.translate(changed, undefined, [], { legacySourceHash: hash(source) });
  assert.equal(fresh.cachedSegments, 0); assert.equal(sent.length, 3);
  assert.ok(!plain(fresh.content).includes('旧译'));
});

test('stable cache is revalidated and corrupt or numerically wrong cached output is not accepted', async () => {
  const { ai, root, sent } = await service(), source = doc([p('Growth 12%')]); await ai.translate(source);
  const cache = path.join(root, 'translation-cache'), files = (await fs.readdir(cache)).filter(f => f.startsWith('v2-'));
  const file = path.join(cache, files[0]), saved = JSON.parse(await fs.readFile(file));
  saved.spans = ['增长13%']; await fs.writeFile(file, JSON.stringify(saved)); sent.length = 0;
  const valid = await ai.translate(source); assert.equal(valid.cachedSegments, 0); assert.match(plain(valid.content), /12%/); assert.equal(sent.length, 1);
  await fs.writeFile(file, '{broken'); assert.equal((await ai.translate(source)).cachedSegments, 0);
  await fs.writeFile(file, 'null'); assert.equal((await ai.translate(source)).cachedSegments, 0);
});

test('legacy cancelled-run proof migrates matching source but missing proof never reuses old ordinal keys', async () => {
  const { ai, root } = await service(), source = doc([p('Growth 12%')]);
  const cfg = await ai.raw(), opts = requestOptions(cfg), item = translationItems(prepareTranslation(source)).items[0];
  const key = [[cfg.baseUrl, cfg.model, opts.reasoningEffort, opts.maxTokens, policyKey(cfg)], policyPrompt(cfg, TRANSLATE_PROMPT, 'translation'), [item]];
  const cache = path.join(root, 'translation-cache'); await fs.mkdir(cache);
  await fs.writeFile(path.join(cache, hash(key) + '.json'), JSON.stringify({ value: { items: [{ id: 't0', spans: ['旧译增长12%'] }] } }));
  const runs = path.join(root, 'translation-runs'); await fs.mkdir(runs);
  await fs.writeFile(path.join(runs, 'previous.json'), JSON.stringify({ version: 1, sourceHash: hash(source), status: 'cancelled' }));
  const migrated = await ai.translate(source); assert.equal(migrated.requests, 0); assert.match(plain(migrated.content), /旧译/);
  for (const name of await fs.readdir(cache)) if (name.startsWith('v2-')) await fs.unlink(path.join(cache, name));
  await fs.unlink(path.join(runs, 'previous.json'));
  const unproven = await ai.translate(source); assert.equal(unproven.cachedSegments, 0); assert.equal(unproven.requests, 1);
});

test('full-page preflight sends original PNG without crop/encoding; visual review retains all three views', () => {
  const png = Buffer.from([137,80,78,71,13,10,26,10,1,2,3]); let crops = 0, encodes = 0;
  const img = { isEmpty: () => false, getSize: () => ({ width: 1201, height: 1600 }), crop: () => { crops++; return img; }, toPNG: () => { encodes++; return png; } };
  const native = { createFromBuffer: () => img };
  const full = pageImages(png, native, { fullPageOnly: true });
  assert.equal(full.length, 1); assert.equal(crops, 0); assert.equal(encodes, 0);
  assert.deepEqual(Buffer.from(full[0].split(',')[1], 'base64'), png);
  assert.equal(pageImages(png, native).length, 3); assert.equal(crops, 2); assert.equal(encodes, 3);
  assert.throws(() => pageImages(png, { createFromBuffer: () => ({ isEmpty: () => true }) }, { fullPageOnly: true }), /无法读取/);
});
