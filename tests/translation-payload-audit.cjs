// Read-only real-report input audit; no provider calls or library writes.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
const { translationItems, batches } = require('../electron/ai.cjs');
const { prepareTranslation, translationPayload, translationBatches } = require('../electron/translation.cjs');
const ROOT = path.resolve(__dirname, '..');
(async () => {
  const records = [];
  for (const id of ['0618cb2d-4ad9-431a-925d-88a1bedec141', 'fd6e7f3b-8d15-463a-bb78-3b6a4603cb40']) {
    const file = path.join(ROOT, 'release/win-unpacked/data/documents', id, 'document.json');
    const before = await fs.readFile(file), source = JSON.parse(before);
    const { items } = translationItems(prepareTranslation(source.english)), compact = translationPayload(items);
    assert.deepEqual(compact.map(i => Object.hasOwn(i, 'fullText') ? i : { ...i, fullText: i.spans.join('') }), items);
    const oldBatches = translationBatches(items, 32768, batches, false), newBatches = translationBatches(items, 32768, batches);
    assert.deepEqual(newBatches.flat(), items);
    assert.deepEqual(await fs.readFile(file), before);
    const chars = values => values.reduce((sum, i) => sum + JSON.stringify(i).length, 0);
    records.push({ id, title: source.title, items: items.length, spans: items.reduce((sum, i) => sum + i.spans.length, 0),
      duplicateContextsRemoved: compact.filter(i => !Object.hasOwn(i, 'fullText')).length,
      additionalContextsRetained: compact.filter(i => Object.hasOwn(i, 'fullText')).length,
      beforeItemCharacters: chars(items), afterItemCharacters: chars(compact), beforeBatches: oldBatches.length, afterBatches: newBatches.length,
      losslessSourceAndContext: true, sourceUnchanged: true });
  }
  const summary = { version: require('../package.json').version, status: 'pass', providerRequests: 0,
    scope: 'Actual request planning on real source documents. Character counts exclude system prompt; not live latency, token cost or semantic quality measurement.', records };
  await fs.writeFile(path.join(ROOT, 'output/translation-payload-audit.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
