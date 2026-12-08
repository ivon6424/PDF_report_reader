// Real source/cached provider outputs, isolated library. All new requests are
// intercepted inside the packaged main process; no external network calls.
const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict'), { createHash } = require('node:crypto');
const ROOT = path.resolve(__dirname, '..'), SOURCE = path.join(ROOT, 'release/win-unpacked/data');
const ID = '0618cb2d-4ad9-431a-925d-88a1bedec141';
const DATA = path.join(ROOT, 'tmp', 'performance-package-' + Date.now());
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
let app;
(async () => {
  const originalPath = path.join(SOURCE, 'documents', ID, 'document.json'), settingsPath = path.join(SOURCE, 'application/ai-settings.json');
  const originalBytes = await fs.readFile(originalPath), original = JSON.parse(originalBytes), settingsBefore = digest(await fs.readFile(settingsPath));
  const verified = JSON.parse(await fs.readFile(path.join(ROOT, 'output/translation-csuite-real-verification.json')));
  await fs.mkdir(path.join(DATA, 'application'), { recursive: true });
  await fs.cp(path.join(SOURCE, 'documents', ID), path.join(DATA, 'documents', ID), { recursive: true });
  for (const name of ['ai-settings.json', 'Local State']) await fs.copyFile(path.join(SOURCE, 'application', name), path.join(DATA, 'application', name));
  await fs.cp(path.join(verified.isolatedData, 'application/translation-cache'), path.join(DATA, 'application/translation-cache'), { recursive: true });
  const errors = [], version = require('../package.json').version;
  async function launch() {
    app = await electron.launch({ executablePath: path.join(ROOT, `release/v${version}/win-unpacked/Local Reader.exe`), args: ['--disable-gpu'], env: { ...process.env, READER_DATA_DIR: DATA }, timeout: 60000 });
    await app.evaluate(({ app }) => {
      const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
      const { AiService } = require(app.getAppPath() + '/electron/ai.cjs');
      globalThis.performanceRequests = [];
      AiService.prototype.request = async function(config, key, signal, system, items) {
        globalThis.performanceRequests.push(items.map(i => ({ id: i.id, spans: i.spans })));
        if (!globalThis.performanceAllowFixtures) throw new Error('External requests disabled by isolated verification');
        signal.throwIfAborted();
        return { model: config.model, usage: {}, value: { items: items.map(i => ({ id: i.id, spans: i.spans.map(s => '译' + s) })) } };
      };
    });
    const page = await app.firstWindow(); page.on('pageerror', e => errors.push(e.message));
    await page.waitForFunction(() => !!window.reader); return page;
  }
  let page = await launch();
  const replay = await page.evaluate(id => window.reader.translate(id), ID);
  assert.equal(replay.translation.translatedSegments, 722); assert.equal(replay.translation.requests, 0);
  assert.equal(replay.translation.cacheVersion, 2); assert.deepEqual(replay.english, original.english); assert.equal(replay.notes, original.notes);
  assert.deepEqual(await app.evaluate(() => globalThis.performanceRequests), []);
  await app.close(); app = null; page = await launch();
  const edited = structuredClone(original.english);
  edited.content.unshift({ type: 'paragraph', attrs: { page: 1 }, content: [{ type: 'text', text: 'New introduction for isolated cache verification.' }] });
  await page.evaluate(({ id, english }) => window.reader.save({ id, english }), { id: ID, english: edited });
  await app.evaluate(() => { globalThis.performanceAllowFixtures = true; });
  const result = await page.evaluate(id => window.reader.translate(id), ID);
  assert.equal(result.translation.translatedSegments, 723); assert.equal(result.translation.cachedSegments, 721);
  const requests = await app.evaluate(() => globalThis.performanceRequests);
  assert.equal(requests.flat().length, 2);
  assert.deepEqual(result.english, edited); assert.equal(result.notes, original.notes);
  const beforeFormat = requests.length;
  await page.evaluate(async () => window.reader.saveAiSettings({ ...await window.reader.aiSettings(), formatInstructions: 'Isolated formatting preference' }));
  const again = await page.evaluate(id => window.reader.translate(id), ID);
  assert.equal(again.translation.requests, 0); assert.deepEqual(again.chinese, result.chinese);
  assert.equal((await app.evaluate(() => globalThis.performanceRequests)).length, beforeFormat);
  assert.ok((await page.evaluate(id => window.reader.versions(id), ID)).length >= 2);
  const saved = JSON.parse(await fs.readFile(path.join(DATA, 'documents', ID, 'document.json')));
  assert.deepEqual(saved.chinese, again.chinese);
  assert.equal(digest(await fs.readFile(originalPath)), digest(originalBytes));
  assert.equal(digest(await fs.readFile(settingsPath)), settingsBefore); assert.deepEqual(errors, []);
  const summary = { version, status: 'pass', data: DATA, migratedLegacySegments: 722, realProviderRequests: 0,
    afterInsertion: { total: 723, cached: 721, fixtureTranslated: 2 }, formatOnlyRequests: 0,
    restart: true, history: true, stored: true, sourceUnchanged: true, settingsUnchanged: true, errors,
    scope: 'Existing real translations revalidated; new introduction/boundary translated by local fixture, not live model quality validation.' };
  await fs.writeFile(path.join(ROOT, `output/performance-package-v${version.replaceAll('.', '')}.json`), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => { if (app) await app.close(); });
