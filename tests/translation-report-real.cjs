// Explicit integration verification: calls the configured provider only for
// missing/invalid cached items, against an isolated copy of the report/library.
const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict'), crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '..'), SOURCE = path.join(ROOT, 'release/win-unpacked/data');
const { newestExe } = require('./exe-path.cjs');
const DATA = process.env.READER_REPORT_TEST_DATA || path.join(ROOT, 'tmp', 'translation-report-' + Date.now());
const ID = '0618cb2d-4ad9-431a-925d-88a1bedec141';
let app;
(async () => {
  const original = await fs.readFile(path.join(SOURCE, 'documents', ID, 'document.json'));
  const digest = value => crypto.createHash('sha256').update(value).digest('hex');
  const settingsBefore = await fs.readFile(path.join(SOURCE, 'application/ai-settings.json'));
  const doc = JSON.parse(original);
  await fs.mkdir(path.join(DATA, 'application'), { recursive: true });
  for (const name of ['ai-settings.json', 'Local State']) await fs.copyFile(path.join(SOURCE, 'application', name), path.join(DATA, 'application', name));
  await fs.cp(path.join(SOURCE, 'application/translation-cache'), path.join(DATA, 'application/translation-cache'), { recursive: true });
  const journalDir = path.join(DATA, 'application/translation-runs');
  const priorRuns = [];
  for (const name of await fs.readdir(journalDir).catch(()=>[])) if(name.endsWith('.json')) {
    const record=JSON.parse(await fs.readFile(path.join(journalDir,name),'utf8'));
    priorRuns.push({runId:record.runId,status:record.status,translated:record.translated,requests:record.requests,usage:record.usage});
  }
  console.log('Isolated report verification: ' + DATA);
  const executablePath = process.env.READER_REPORT_TEST_EXE || newestExe();
  app = await electron.launch({ executablePath, args: ['--disable-gpu'], env: { ...process.env, READER_DATA_DIR: DATA }, timeout: 60000 });
  const result = await app.evaluate(async ({ safeStorage }, { root, data, content }) => {
    const require = process.getBuiltinModule('module').createRequire(root + '/package.json');
    const { AiService } = require(root + '/electron/ai.cjs');
    const fs = require('node:fs'), service = new AiService(data + '/application', safeStorage);
    const request = service.request.bind(service); let requests = 0;
    service.request = async (...args) => {
      if (++requests > 20) throw Error('Real verification request budget reached');
      return request(...args);
    };
    const start = Date.now();
    const translated = await service.translate(content, value => fs.appendFileSync(data + '/progress.jsonl', JSON.stringify({ at: new Date().toISOString(), ...value }) + '\n'));
    fs.writeFileSync(data + '/translated.json', JSON.stringify(translated));
    const replay = await service.translate(content);
    return { ...translated, content: undefined, seconds: (Date.now() - start) / 1000, replayRequests: replay.requests, replayEqual: JSON.stringify(replay.content) === JSON.stringify(translated.content) };
  }, { root: ROOT, data: DATA, content: doc.english });
  assert.equal(digest(await fs.readFile(path.join(SOURCE, 'documents', ID, 'document.json'))), digest(original), 'formal document changed');
  assert.equal(digest(await fs.readFile(path.join(SOURCE, 'application/ai-settings.json'))), digest(settingsBefore), 'formal settings changed');
  const summary = { title: doc.title, originalPages: doc.pages.length, isolatedData: DATA, sourceUnchanged: true, settingsUnchanged: true, priorRuns, ...result };
  await fs.writeFile(path.join(ROOT, 'output/translation-csuite-real-verification.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  assert.equal(result.validation.status, 'passed-automatic-checks'); assert.equal(result.translatedSegments, result.segments);
  assert.equal(result.replayRequests, 0); assert.equal(result.replayEqual, true);
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => { if (app) await app.close(); });
