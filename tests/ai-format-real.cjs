const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { plain } = require('../electron/ai.cjs');
const ROOT = path.resolve(__dirname, '..');
const { newestExe } = require('./exe-path.cjs');
const SOURCE = path.join(ROOT, 'release/win-unpacked/data/application');
const DATA = process.env.READER_FORMAT_TEST_DATA || path.join(ROOT, 'tmp', 'ai-format-real-' + Date.now());
const id = '495dc71b-60a9-483d-b4d5-2e614ff82482';
const p = (blockId, content) => ({ type: 'paragraph', attrs: { page: 1, blockId }, content });
const text = (text, marks = []) => ({ type: 'text', text, marks });
const english = { type: 'doc', content: [
  { type: 'heading', attrs: { page: 1, level: 1, blockId: 'title' }, content: [text('Research outlook')] },
  p('body', [text('The outlook remains'), { type: 'hardBreak' }, text('positive despite uncertainty. Revenue grew '), text('12%', [{ type: 'bold' }, { type: 'highlight' }]), text(' in 2025, while costs rose 4%.')]),
  p('fragment-a', [text('The increase was')]),
  p('fragment-b', [text('driven by domestic demand rather than currency effects.')]),
  { type: 'heading', attrs: { page: 1, level: 2, blockId: 'policy-title' }, content: [text('Monetary policy')] },
  p('policy', [text('The policy rate remained at 3.5%. This is a separate topic and should retain its own paragraph.')])
] };
let app;
(async () => {
  await fs.mkdir(path.join(DATA, 'application'), { recursive: true });
  // Use an isolated credential copy; never print or modify the formal configuration.
  const originalSettings = await fs.readFile(path.join(SOURCE, 'ai-settings.json'), 'utf8');
  for (const name of ['ai-settings.json', 'Local State']) await fs.copyFile(path.join(SOURCE, name), path.join(DATA, 'application', name));
  const folder = path.join(DATA, 'documents', id); await fs.mkdir(folder, { recursive: true });
  const date = new Date().toISOString();
  await fs.writeFile(path.join(folder, 'document.json'), JSON.stringify({ id, title: '段落与思考强度验证', createdAt: date, updatedAt: date, english, chinese: null, pages: [], comments: [], notes: '', warnings: [], stats: { pages: 1 }, readingPage: 1, sourceType: 'markdown', engine: 'Test fixture' }));
  app = await electron.launch({ executablePath: newestExe(), args: ['--disable-gpu'], env: { ...process.env, READER_DATA_DIR: DATA }, timeout: 60000 });
  const page = await app.firstWindow({ timeout: 60000 });
  await page.waitForFunction(() => !!window.reader);
  const settings = await page.evaluate(() => window.reader.aiSettings());
  assert.ok(settings.keyConfigured);
  await page.evaluate(settings => window.reader.saveAiSettings({ ...settings, enabled: true, reasoningEffort: 'high', maxTokens: 32768, timeoutSeconds: 300 }), settings);
  const result = await page.evaluate(id => window.reader.translate(id), id);
  assert.deepEqual(result.english, english);
  const body = result.chinese.content.filter(n => n.type === 'paragraph');
  assert.ok(body.length <= 3 && body.length >= 2);
  assert.ok(body.some(n => n.attrs?.sourceIds?.includes('fragment-a') && n.attrs.sourceIds.includes('fragment-b')), 'Real model must rejoin the broken sentence');
  assert.doesNotMatch(JSON.stringify(body), /hardBreak/);
  assert.ok(body.every(n => (n.content || []).every(child => child.type !== 'text' || child.text.trim())), 'Reflow spaces must be included in translation, not left between Chinese spans');
  assert.ok(body.every(n => plain(n).includes('。') && /[\u3400-\u9fff]/.test(plain(n))));
  assert.equal(result.chinese.content.filter(n => n.type === 'heading').length, 2);
  assert.match(JSON.stringify(result.chinese), /bold/); assert.match(JSON.stringify(result.chinese), /highlight/);
  assert.equal(result.warnings.filter(w => w.kind === 'translation-numbers').length, 0);
  assert.equal(result.translation.parameters.reasoningEffort, 'high');
  const again = await page.evaluate(id => window.reader.translate(id), id);
  assert.equal(again.translation.requests, 0); assert.deepEqual(again.chinese, result.chinese);
  assert.equal(await fs.readFile(path.join(SOURCE, 'ai-settings.json'), 'utf8'), originalSettings);
  await page.locator('.document-item').first().click();
  await page.locator('[data-language="english"] .reader-prose').waitFor();
  await page.getByRole('button', { name: '中文译文', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.mode-tabs button.active')?.textContent === '中文译文');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.locator('[data-language="chinese"] .reader-prose').waitFor();
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.show(); w.focus(); });
  await page.bringToFront();
  const screenshot = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
  await fs.writeFile(path.join(ROOT, 'output/ai-format-v034.png'), Buffer.from(screenshot, 'base64'));
  const history = await fs.readdir(path.join(folder, 'history'));
  const previousRuns = await Promise.all(history.map(async name => JSON.parse(await fs.readFile(path.join(folder, 'history', name), 'utf8'))));
  const actualRun = previousRuns.find(d => d.translation?.requests > 0)?.translation || result.translation;
  const evidence = { status: 'pass', firstLiveRun: actualRun, liveRuns: previousRuns.filter(d => d.translation?.requests > 0).map(d => d.translation), scope: 'Small synthetic article only; real configured DeepSeek API, high effort. Formal library/settings unchanged.', model: result.translation.model, parameters: result.translation.parameters, requests: result.translation.requests, usage: result.translation.usage, paragraphs: body.length, headings: 2, cachedRetryRequests: again.translation.requests, chinese: result.chinese };
  await fs.writeFile(path.join(DATA, 'verification.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({ ...evidence, chinese: undefined })); console.log('Evidence: ' + DATA);
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => { if (app) await app.close(); });
