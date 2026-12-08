const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict'), { createHash } = require('node:crypto');
const ROOT = path.resolve(__dirname, '..'), SOURCE = path.join(ROOT, 'release/win-unpacked/data');
const ID = '83b413a9-193e-4de3-b59e-c95eae75dd8e', VERSION = require('../package.json').version;
const DATA = path.join(ROOT, 'tmp', 'inflation-package-' + Date.now());
const hash = b => createHash('sha256').update(b).digest('hex');
let app;
(async () => {
  const sourceFile = path.join(SOURCE, 'documents', ID, 'document.json'), settingsFile = path.join(SOURCE, 'application/ai-settings.json');
  const before = await fs.readFile(sourceFile), settingsBefore = hash(await fs.readFile(settingsFile)), original = JSON.parse(before);
  await fs.mkdir(path.join(DATA, 'application'), { recursive: true });
  await fs.cp(path.join(SOURCE, 'documents', ID), path.join(DATA, 'documents', ID), { recursive: true });
  for (const f of ['ai-settings.json', 'Local State']) await fs.copyFile(path.join(SOURCE, 'application', f), path.join(DATA, 'application', f));
  await fs.cp(path.join(SOURCE, 'application/translation-cache'), path.join(DATA, 'application/translation-cache'), { recursive:true });
  const diagnostic = path.join(DATA, 'application/translation-runs', path.basename(original.translation.diagnosticFile));
  await fs.mkdir(path.dirname(diagnostic), { recursive:true }); await fs.copyFile(original.translation.diagnosticFile, diagnostic);
  const isolatedDoc = structuredClone(original); isolatedDoc.translation.diagnosticFile = diagnostic;
  await fs.writeFile(path.join(DATA, 'documents', ID, 'document.json'), JSON.stringify(isolatedDoc));
  async function launch() {
    app = await electron.launch({ executablePath: path.join(ROOT, `release/v${VERSION}/win-unpacked/Local Reader.exe`), args:['--disable-gpu'], env:{ ...process.env, READER_DATA_DIR: DATA }, timeout:60000 });
    await app.evaluate(({ app }) => {
      const require = process.getBuiltinModule('module').createRequire(app.getAppPath() + '/package.json');
      globalThis.externalAttempts = 0;
      require(app.getAppPath() + '/electron/ai.cjs').AiService.prototype.request = async () => { globalThis.externalAttempts++; throw new Error('External provider calls disabled in packaged replay'); };
    });
    const page = await app.firstWindow(); await page.waitForFunction(() => !!window.reader); return page;
  }
  let page = await launch();
  await page.locator('.document-item').first().click();
  await page.getByRole('button', { name:'重试未完成翻译', exact:true }).click();
  await page.waitForFunction(() => !document.querySelector('.progress-banner') && !document.querySelector('.translation-partial'), null, { timeout:60000 });
  const result = await page.evaluate(id => window.reader.open(id), ID);
  assert.equal(result.translation.translatedSegments, 41); assert.equal(result.translation.recoveredSegments, 1); assert.equal(result.translation.requests, 0);
  assert.equal(result.translation.validation.status, 'passed-automatic-checks'); assert.equal(result.translation.unresolvedSegments.length, 0);
  assert.equal(await app.evaluate(() => globalThis.externalAttempts), 0);
  assert.deepEqual(result.english, original.english); assert.equal(result.notes, original.notes);
  assert.ok((await page.evaluate(id => window.reader.versions(id), ID)).length);
  await page.getByRole('button', { name:'中英对照', exact:true }).click();
  const chinese = page.locator('[data-language="chinese"] .reader-prose');
  await chinese.waitFor(); assert.match(await chinese.innerText(), /关税税率.*三倍/);
  assert.doesNotMatch(await chinese.innerText(), /All things considered/);
  await page.screenshot({ path: path.join(ROOT, 'output/translation-inflation-v057.png'), timeout:15000 });
  await app.close(); app = null; page = await launch();
  const restored = await page.evaluate(id => window.reader.open(id), ID);
  assert.deepEqual(restored.chinese, result.chinese); assert.equal((await page.evaluate(id => window.reader.translate(id), ID)).translation.requests, 0);
  assert.equal(hash(await fs.readFile(sourceFile)), hash(before)); assert.equal(hash(await fs.readFile(settingsFile)), settingsBefore);
  const summary = { version:VERSION, status:'pass', total:41, translated:41, recoveredRejectedDrafts:1, providerRequests:0,
    sourceUnchanged:true, notesUnchanged:true, productionLibraryUnchanged:true, productionSettingsUnchanged:true, saved:true, history:true, restart:true, rendered:true, data:DATA };
  await fs.writeFile(path.join(ROOT, 'output/translation-inflation-package-v057.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
})().catch(error => { console.error(error); process.exitCode=1; }).finally(async () => { if (app) await app.close(); });
