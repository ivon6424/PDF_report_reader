// Explicitly authorized live A/B on the supplied Deutsche Bank report.
// Separate cold caches; never writes the formal library or prints credentials.
const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict'), { createHash } = require('node:crypto');
const ROOT = path.resolve(__dirname, '..'), BASE = path.join(ROOT, 'tmp/db-payload-validation');
const { newestExe } = require('./exe-path.cjs');
const FORMAL = path.join(ROOT, 'release/win-unpacked/data/application');
const DATA = path.join(BASE, 'live-' + Date.now());
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
let app;
(async () => {
  const source = (await fs.readFile(path.join(BASE, 'source-path.txt'), 'utf8')).trim();
  const originalHash = digest(await fs.readFile(source)), configBytes = await fs.readFile(path.join(FORMAL, 'ai-settings.json'));
  const content = JSON.parse(await fs.readFile(path.join(BASE, 'sample.json'), 'utf8'));
  await fs.mkdir(path.join(DATA, 'application'), { recursive: true });
  for (const name of ['ai-settings.json', 'Local State']) await fs.copyFile(path.join(FORMAL, name), path.join(DATA, 'application', name));
  console.log('Live verification directory: ' + DATA);
  await fs.writeFile(path.join(BASE, 'active-run.json'), JSON.stringify({ data: DATA, started: new Date().toISOString() }));
  app = await electron.launch({ executablePath: newestExe(), args: ['--disable-gpu'], env: { ...process.env, READER_DATA_DIR: DATA }, timeout: 60000 });
  const results = [];
  for (const version of ['0.5.4', '0.5.5']) {
    const result = await app.evaluate(async ({ safeStorage }, { root, data, version, content }) => {
      const require = process.getBuiltinModule('module').createRequire(root + '/package.json');
      const fs = require('node:fs'), assert = require('node:assert/strict');
      const base = root + '/release/v' + version + '/win-unpacked/resources/app.asar';
      const { AiService, translationItems } = require(base + '/electron/ai.cjs');
      const { prepareTranslation } = require(base + '/electron/translation.cjs');
      const config = JSON.parse(fs.readFileSync(data + '/application/ai-settings.json', 'utf8'));
      const folder = data + '/' + version; fs.mkdirSync(folder, { recursive: true });
      const canonical = new Map(translationItems(prepareTranslation(content)).items.map(i => [i.id, i]));
      const records = []; let calls = 0, activeRequest;
      const service = new AiService(folder, safeStorage, { fetch: async (...args) => {
        if (++calls > 20) throw new Error('Per-arm external request limit reached');
        const body = JSON.parse(args[1].body), items = JSON.parse(body.messages[1].content);
        for (const item of items) assert.deepEqual(Object.hasOwn(item, 'fullText') ? item : { ...item, fullText: item.spans.join('') }, canonical.get(item.id));
        const started = Date.now();
        const response = await globalThis.fetch(...args);
        fs.appendFileSync(folder + '/http.jsonl', JSON.stringify({ at: new Date().toISOString(), request: activeRequest, status: response.status, headerSeconds: (Date.now() - started) / 1000, inputCharacters: body.messages[1].content.length, systemCharacters: body.messages[0].content.length }) + '\n');
        return response;
      } });
      service.raw = async () => config;
      const original = service.request.bind(service);
      service.request = async (...args) => {
        const index = records.length + 1, started = Date.now(); activeRequest = index;
        const record = { index, ids: args[4].map(i => i.id), correction: args[3].includes('FORMAT CORRECTION'), input: args[4] };
        fs.appendFileSync(data + '/progress.jsonl', JSON.stringify({ at: new Date().toISOString(), version, event: 'request-start', index, ids: record.ids }) + '\n');
        try { const response = await original(...args); Object.assign(record, { seconds: (Date.now() - started) / 1000, model: response.model, attempts: response.attempts, usage: response.usage, output: response.value }); return response; }
        catch (error) { Object.assign(record, { seconds: (Date.now() - started) / 1000, error: error.message, category: error.category }); throw error; }
        finally { records.push(record); fs.writeFileSync(folder + '/requests.json', JSON.stringify(records, null, 2)); fs.appendFileSync(data + '/progress.jsonl', JSON.stringify({ at: new Date().toISOString(), version, event: 'request-end', index, seconds: record.seconds, error: record.error }) + '\n'); }
      };
      const started = Date.now();
      const translated = await service.translate(content, p => fs.appendFileSync(data + '/progress.jsonl', JSON.stringify({ at: new Date().toISOString(), version, ...p }) + '\n'));
      const seconds = (Date.now() - started) / 1000;
      fs.writeFileSync(folder + '/translated.json', JSON.stringify(translated, null, 2));
      const replayStarted = Date.now();
      const replay = await service.translate(content);
      const replaySeconds = (Date.now() - replayStarted) / 1000;
      fs.writeFileSync(folder + '/replayed.json', JSON.stringify(replay, null, 2));
      const summary = { version, seconds, model: config.model, baseUrl: config.baseUrl, parameters: translated.parameters, batches: translated.batches, requests: translated.requests, httpCalls: calls,
        corrections: translated.validation.corrections, segments: translated.segments, translated: translated.translatedSegments, unresolved: translated.unresolvedSegments, pending: translated.pendingSegments,
        status: translated.validation.status, usage: translated.usage, cachedSegments: translated.cachedSegments,
        replaySeconds, replayRequests: replay.requests, replayEqual: JSON.stringify(replay.content) === JSON.stringify(translated.content),
        finalStatus: replay.validation.status, finalTranslated: replay.translatedSegments, secondsIncludingResume: seconds + (replay.requests ? replaySeconds : 0) };
      fs.writeFileSync(folder + '/summary.json', JSON.stringify(summary, null, 2));
      return summary;
    }, { root: ROOT, data: DATA, version, content });
    results.push(result); console.log(JSON.stringify(result, null, 2));
    if (result.pending.length) break;
  }
  assert.equal(digest(await fs.readFile(source)), originalHash);
  assert.equal(digest(await fs.readFile(path.join(FORMAL, 'ai-settings.json'))), digest(configBytes));
  const summary = { at: new Date().toISOString(), data: DATA, source, sourceHash: originalHash, samplePages: [5, 10, 11], formalSettingsUnchanged: true, sourceUnchanged: true,
    design: 'One paired sequential cold-local-cache run, baseline first. Same extracted reading content and configured settings. Provider load, sampling and provider prompt caching are not controlled.', results };
  await fs.writeFile(path.join(ROOT, 'output/db-payload-real-verification.json'), JSON.stringify(summary, null, 2));
  console.log('Evidence saved to output/db-payload-real-verification.json');
})().catch(error => { console.error(error.message); process.exitCode = 1; }).finally(async () => { if (app) await app.close(); });
