const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { safeBaseName, inlineImages } = require('../electron/pdf-export.cjs');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'tmp', 'pdf-export-e2e', String(Date.now()));
const SOURCE_ID = '05c43d19-386d-4a31-927a-e0d79a83fb32';
const SOURCE = path.join(ROOT, 'release/win-unpacked/data/documents', SOURCE_ID);
const OUTPUT = path.join(DATA, 'output');
let app, page;
const errors = [];

async function start() {
  // WorkBuddy injects ELECTRON_RUN_AS_NODE=1; inherited, it makes Electron
  // boot as plain Node and reject Playwright's debug flag. Strip it here.
  const env = { ...process.env, READER_DATA_DIR: DATA };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({ executablePath: require('electron'), args: [ROOT, '--disable-gpu'], env, timeout: 60000 });
  page = await app.firstWindow({ timeout: 60000 });
  page.on('pageerror', error => errors.push(error.message));
  await page.locator('.document-list').waitFor({ timeout: 60000 });
}

// The main-process dialog is mocked in place; the capture object records the
// defaultPath so the "filename = report title" rule can be asserted directly.
async function setSaveDialog(result) {
  await app.evaluate(({ dialog }, value) => {
    global.__pdfCapture = { calls: [] };
    dialog.showSaveDialog = async (_parent, options) => {
      global.__pdfCapture.calls.push({ defaultPath: options.defaultPath });
      // With no explicit path, accept the caller's defaultPath (cancel-only
      // cases override this in their own mock below).
      return { canceled: false, filePath: value.defaultPath || options.defaultPath };
    };
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [] });
  }, result);
}
async function captured() {
  return app.evaluate(() => global.__pdfCapture);
}
async function waitIdle() {
  await page.waitForFunction(() => !document.querySelector('.progress-banner'), null, { timeout: 120000 });
  await page.evaluate(() => window.readerFlush());
}

async function main() {
  // --- Unit checks on the pure helpers (no GUI, no I/O beyond fixtures) ---
  assert.equal(safeBaseName('季度报告: 2026/Q4?'), '季度报告_ 2026_Q4_');
  assert.equal(safeBaseName('  '), 'document');
  assert.equal(safeBaseName('a'.repeat(120)).length, 80);

  const html = `<img src="reader://document/${SOURCE_ID}/assets/page-0001.png"><img src="assets/missing.png">`;
  const inlined = await inlineImages(html, SOURCE_ID, SOURCE);
  assert.equal(inlined.skipped, 1, 'missing asset must be reported, not silently dropped');

  // --- Prepare an isolated library; the formal library is only read ---
  await fs.mkdir(path.join(DATA, 'application'), { recursive: true });
  await fs.mkdir(path.join(DATA, 'documents'), { recursive: true });
  await fs.mkdir(OUTPUT, { recursive: true });
  await fs.writeFile(path.join(DATA, 'application/ai-settings.json'), JSON.stringify({ enabled: false }));
  await fs.cp(SOURCE, path.join(DATA, 'documents', SOURCE_ID), { recursive: true });
  const original = await fs.readFile(path.join(SOURCE, 'document.json'), 'utf8');

  await start();
  await page.locator(`[data-document-id="${SOURCE_ID}"] .document-item`).click();
  await waitIdle();
  const doc = await page.evaluate(id => window.reader.open(id), SOURCE_ID);
  assert.ok(doc.chinese, 'fixture must carry a Chinese translation');

  // Chinese translation -> PDF, default filename must be the report title.
  await setSaveDialog({});
  const chineseBtn = page.locator('button[title="导出中文译文为 PDF，文件名自动使用报告标题"]');
  assert.equal(await chineseBtn.count(), 1);
  await chineseBtn.click();
  await page.waitForFunction(() => document.querySelector('.toast')?.textContent?.includes('已导出中文译文 PDF'), null, { timeout: 120000 });
  const cap = await captured();
  assert.equal(cap.calls.length, 1);
  assert.equal(cap.calls[0].defaultPath, `${safeBaseName(doc.title)}.pdf`);

  // English original -> PDF; a second, user-chosen destination is honoured.
  const custom = path.join(OUTPUT, 'custom-name.pdf');
  await setSaveDialog({ defaultPath: custom });
  await page.locator('button[title="导出英文原文为 PDF，文件名自动使用报告标题"]').click();
  await page.waitForFunction(() => document.querySelector('.toast')?.textContent?.includes('已导出英文原文 PDF'), null, { timeout: 120000 });
  const englishPdf = await fs.readFile(custom);
  assert.equal(englishPdf.subarray(0, 5).toString(), '%PDF-', 'output must be a real PDF');
  assert.ok(englishPdf.length > 20 * 1024, 'PDF should carry inline images');

  // Cancellation must not create a file or change the document.
  const before = (await fs.readdir(OUTPUT)).length;
  await app.evaluate(({ dialog }) => { dialog.showSaveDialog = async () => ({ canceled: true, filePath: '' }); });
  await page.locator('button[title="导出中文译文为 PDF，文件名自动使用报告标题"]').click();
  await page.waitForTimeout(1500);
  assert.equal((await fs.readdir(OUTPUT)).length, before, 'cancel must write nothing');

  assert.equal(await fs.readFile(path.join(SOURCE, 'document.json'), 'utf8'), original, 'formal library must stay byte-identical');
  assert.deepEqual(errors, [], 'renderer must not raise uncaught errors');
  const result = { status: 'pass', checks: ['unit-helper', 'default-filename-is-title', 'chinese-pdf', 'english-pdf-custom-path', 'real-pdf-bytes', 'cancel-writes-nothing', 'formal-library-unchanged'] };
  await fs.writeFile(path.join(DATA, 'verification.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
}

main().catch(async error => {
  console.error(error);
  if (page) await page.screenshot({ path: path.join(ROOT, 'tmp', 'pdf-export-failure.png') }).catch(() => {});
  process.exitCode = 1;
}).finally(async () => { if (app) await app.close().catch(() => {}); });
