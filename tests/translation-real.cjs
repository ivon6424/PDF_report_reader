const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
const SOURCE = path.join(ROOT, 'release/win-unpacked/data');
const DATA = process.env.READER_TRANSLATION_TEST_DATA || path.join(ROOT, 'tmp', 'translation-real-' + Date.now());
let app;
(async () => {
  await fs.mkdir(path.join(DATA, 'application'), { recursive: true });
  for (const name of ['ai-settings.json', 'Local State']) await fs.copyFile(path.join(SOURCE, 'application', name), path.join(DATA, 'application', name));
  const doc = JSON.parse(await fs.readFile(path.join(SOURCE, 'documents/fd6e7f3b-8d15-463a-bb78-3b6a4603cb40/document.json'), 'utf8'));
  console.log('Isolated verification directory: ' + DATA);
  const packaged = process.env.READER_TRANSLATION_TEST_EXE;
  app = await electron.launch({ executablePath: packaged || require('electron'), args: packaged ? ['--disable-gpu'] : [ROOT, '--disable-gpu'], env: { ...process.env, READER_DATA_DIR: DATA }, timeout: 60000 });
  await app.firstWindow();
  const result = await app.evaluate(async ({ safeStorage }, { root, data, content, diagnostic }) => {
    const require = process.getBuiltinModule('module').createRequire(root + '/package.json');
    const { AiService, translationItems, applyTranslation, TRANSLATE_PROMPT } = require(root + '/electron/ai.cjs');
    const { policyPrompt } = require(root + '/electron/format-policy.cjs');
    const service = new AiService(data + '/application', safeStorage);
    const fs = require('node:fs/promises'), fsSync = require('node:fs');
    const originalRequest = service.request.bind(service); let requestIndex = 0;
    service.request = async (...args) => {
      const index = ++requestIndex, started = Date.now();
      try {
        const result = await originalRequest(...args);
        await fs.writeFile(data + `/request-${index}.json`, JSON.stringify({ seconds: (Date.now() - started) / 1000, input: args[4], result }, null, 2));
        return result;
      } catch (error) {
        await fs.writeFile(data + `/request-${index}.json`, JSON.stringify({ seconds: (Date.now() - started) / 1000, input: args[4], error: error.message }, null, 2));
        throw error;
      }
    };
    const progress = p => fsSync.appendFileSync(data + '/progress.jsonl', JSON.stringify({ at: new Date().toISOString(), ...p }) + '\n');
    const start = Date.now();
    if (diagnostic) return service.run(async (cfg, key, signal) => {
      const { items, refs } = translationItems(structuredClone(content));
      const batch = items.filter(i => ['t1', 't7', 't13'].includes(i.id));
      const r = await service.request({ ...cfg, reasoningEffort: 'none' }, key, signal, policyPrompt(cfg, TRANSLATE_PROMPT, 'translation'), batch);
      const checks = batch.map(i => {
        const translated = r.value.items.find(t => t.id === i.id);
        try { applyTranslation([i], { items: [translated] }, refs, items, cfg); return { id: i.id, status: 'passed', source: i.spans, translation: translated.spans }; }
        catch (e) { return { id: i.id, status: 'rejected', reason: e.message, source: i.spans, translation: translated?.spans }; }
      });
      return { checks, seconds: (Date.now() - start) / 1000, usage: r.usage, model: r.model };
    });
    let translated;
    try { translated = await service.translate(content, progress, [], { preserveStructure: true }); }
    catch (error) { await fs.writeFile(data + '/failure.json', JSON.stringify({ error: error.message, failures: error.failures, seconds: (Date.now() - start) / 1000 })); throw error; }
    const translationSeconds = (Date.now() - start) / 1000;
    const cacheStarted = Date.now();
    const again = await service.translate(content, () => {}, [], { preserveStructure: true });
    if (again.requests !== 0 || JSON.stringify(again.content) !== JSON.stringify(translated.content)) throw Error('Cache replay failed');
    return { status: 'pass', ...translated, seconds: translationSeconds, cachedRetrySeconds: (Date.now() - cacheStarted) / 1000, cachedRetryRequests: again.requests };
  }, { root: ROOT, data: DATA, content: doc.english, diagnostic: process.argv.includes('--diagnostic') });
  await fs.mkdir(path.join(ROOT, 'output'), { recursive: true });
  const name = process.argv.includes('--diagnostic') ? 'translation-diagnostic.json' : 'translation-real-verification.json';
  await fs.writeFile(path.join(ROOT, 'output', name), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ ...result, content: undefined, checks: result.checks }));
})().catch(e => { console.error(e.message); process.exitCode = 1; }).finally(async () => { if (app) await app.close(); });
