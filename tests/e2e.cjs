const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const ROOT = path.resolve(__dirname, '..');
const OUTPUT = path.join(ROOT, 'tmp', 'e2e');
const DATA = path.join(OUTPUT, `data-${Date.now()}`);
const fixture = path.join(ROOT, 'tmp', 'tests', 'fixture.pdf');
const packaged = process.env.READER_TEST_EXE;
let app;
let page;
const errors = [];
async function capture(options) {
  if (process.env.READER_SKIP_SCREENSHOTS === '1') return;
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.show(); w.focus(); });
  await page.bringToFront();
  return page.screenshot(options);
}
async function start() {
  app = await electron.launch({ executablePath: packaged || require('electron'), args: packaged ? ['--disable-gpu'] : [ROOT, '--disable-gpu'], env: { ...process.env, READER_DATA_DIR: DATA }, timeout: 60000 });
  page = await app.firstWindow({ timeout: 60000 });
  await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.restore(); window.show(); window.focus(); });
  await page.bringToFront();
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') console.log('Renderer diagnostic:', message.text()); });
  await page.getByRole('button', { name: '导入第一份文档', exact: true }).waitFor({ timeout: 60000 }).catch(async () => {
    await page.locator('.document-list').waitFor();
  });
  await page.waitForFunction(() => document.querySelector('.model-status')?.textContent?.includes('已就绪'), { timeout: 60000 });
}
async function setDialog(file, folder = false) {
  await app.evaluate(({ dialog }, value) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [value] });
  }, file);
}
async function waitSaved() {
  await page.evaluate(() => window.readerFlush());
  await page.waitForFunction(() => document.querySelector('.save-status')?.textContent?.includes('已保存'));
}
async function selectSentence() {
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.show(); w.focus(); });
  const line = page.locator('[data-language="english"] .reader-prose > p').filter({hasText:'The company reported revenue growth of 12% in 2025.'});
  await line.click({ clickCount: 3 });
  await page.waitForFunction(() => window.getSelection()?.toString().includes('12%'));
  await page.waitForTimeout(150);
}
async function main() {
  await fs.mkdir(OUTPUT, { recursive: true });
  await fs.mkdir(path.join(DATA, 'application'), { recursive: true });
  // This suite explicitly exercises the optional offline workflow.
  await fs.writeFile(path.join(DATA, 'application', 'ai-settings.json'), JSON.stringify({ enabled: false }));
  await start();
  await capture({ path: path.join(OUTPUT, packaged ? 'packaged-welcome.png' : 'welcome.png') });
  await setDialog(fixture);
  await page.getByRole('button', { name: '导入第一份文档', exact: true }).click();
  await page.locator('.document-header h1').waitFor({ timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('.progress-banner') === null, { timeout: 60000 });
  console.log('Import message:', await page.locator('.toast').textContent().catch(() => 'none'));
  await page.locator('.reader-prose table').waitFor();
  assert.match(await page.locator('.reader-prose').innerText(), /18\.5%/);
  await page.waitForFunction(() => [...document.querySelectorAll('.reader-prose img')].every(image => image.complete && image.naturalWidth > 0));
  await page.getByRole('button', { name: '阅读模式', exact: true }).click();
  await selectSentence();
  await page.getByRole('button', { name: '加粗 Ctrl+B' }).click();
  await page.getByRole('button', { name: '高亮标注', exact: true }).click();
  await page.locator('[data-language="english"] .reader-prose > p').filter({hasText:'The company reported revenue growth of 12% in 2025.'}).locator('mark').waitFor();
  await page.getByRole('button', { name: '添加备注', exact: true }).first().click();
  await page.getByRole('textbox', { name: '备注内容' }).fill('测试备注：核对收入增长和年份。');
  await page.getByRole('button', { name: '保存备注', exact: true }).click();
  await page.getByRole('textbox', { name: '阅读笔记', exact: true }).fill('测试笔记：表格、图形和扫描页已经保留。');
  await waitSaved();
  const beforeTranslation = await page.evaluate(async () => { const list = await window.reader.list(); return window.reader.open(list[0].id); });
  console.log('Saved annotations before translation:', JSON.stringify(beforeTranslation.english).match(/annotation|highlight/g)?.length);
  assert.match(JSON.stringify(beforeTranslation.english), /annotation/);
  assert.match(JSON.stringify(beforeTranslation.english), /highlight/);
  await capture({ path: path.join(OUTPUT, packaged ? 'packaged-reader.png' : 'reader.png') });
  await page.locator('.document-more').evaluate(el=>{el.open=true;});
  await page.getByRole('button', { name: '翻译为中文', exact: true }).click();
  await page.locator('[data-language="chinese"] .reader-prose').waitFor({ timeout: 120000 });
  await page.waitForFunction(() => document.querySelector('.progress-banner') === null, { timeout: 120000 });
  await waitSaved();
  const translatedDoc = await page.evaluate(async () => { const list = await window.reader.list(); return window.reader.open(list[0].id); });
  console.log('Saved annotations after translation:', JSON.stringify(translatedDoc.english).match(/annotation|highlight/g)?.length);
  assert.match(JSON.stringify(translatedDoc.english), /annotation/);
  assert.match(JSON.stringify(translatedDoc.english), /highlight/);
  assert.equal(translatedDoc.chineseStale, false, 'New translation must not be marked stale by editor initialization');
  assert.match(await page.locator('[data-language="chinese"] .reader-prose').innerText(), /[\u4e00-\u9fff]/);
  await capture({ path: path.join(OUTPUT, packaged ? 'packaged-bilingual.png' : 'bilingual.png') });
  await page.getByRole('button', { name: '查看原页', exact: true }).click();
  await page.locator('.page-preview').waitFor();
  await page.getByRole('button', { name: '放大原页', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.lightbox-content img')?.naturalWidth > 0);
  await capture({ path: path.join(OUTPUT, 'source.png') });
  await page.getByRole('button', { name: '关闭原页放大', exact: true }).click();
  await page.getByRole('button', { name: '核对', exact: true }).click();
  await page.locator('.warning-card').first().waitFor();
  // Export through the actual main-process flow, with only the native chooser stubbed.
  await setDialog(OUTPUT, true);
  await page.getByRole('button', { name: '英文原文', exact: true }).click();
  await page.locator('[data-language="english"] .reader-prose').click();
  await page.getByRole('button', { name: '导出', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.progress-banner') === null, { timeout: 60000 });
  const exportFolders = (await fs.readdir(OUTPUT)).filter(name => name.startsWith('fixture-'));
  assert.ok(exportFolders.length);
  const exported = path.join(OUTPUT, exportFolders.at(-1));
  const markdown = await fs.readFile(path.join(exported, 'fixture.md'), 'utf8');
  assert.match(markdown, /18\.5%/);
  assert.match(markdown, /\| Quarter \| Revenue \| Margin \|/);
  assert.doesNotMatch(markdown, /<table/);
  assert.match(markdown, /测试备注/);
  assert.match(markdown, /<mark/);
  assert.match(markdown, /\*\*/);
  assert.doesNotMatch(markdown, /reader:\/\//);
  assert.ok((await fs.readdir(path.join(exported, 'assets'))).length >= 1);
  assert.doesNotMatch(markdown, /原页影像|assets\/page-\d+\.png/);
  assert.ok((await fs.readdir(path.join(exported, 'assets'))).every(name => !name.startsWith('page-')));
  // Full backup and restore, including Chinese content and annotation marks.
  const archive = path.join(OUTPUT, 'document.reader.zip');
  await app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: file }); }, archive);
  const docs = await page.evaluate(() => window.reader.list());
  const id = docs[0].id;
  await page.evaluate(id => window.reader.backup(id), id);
  await setDialog(archive);
  const restored = await page.evaluate(() => window.reader.restoreBackup());
  assert.ok(restored.chinese);
  assert.equal(restored.comments.length, 1);
  assert.notEqual(restored.id, id);
  assert.match(JSON.stringify(restored.english), new RegExp(restored.id));
  assert.doesNotMatch(JSON.stringify(restored.english), new RegExp(id));
  await waitSaved();
  await app.close();
  // Reopen the same workspace and verify saved editor state, not just displayed HTML.
  await start();
  await page.locator('.document-item').filter({ hasText: 'fixture' }).filter({ hasNotText: '恢复' }).click();
  await page.locator('.reader-prose').waitFor();
  await page.getByRole('button', { name: '显示或隐藏侧栏', exact: true }).click();
  await page.getByRole('button', { name: /备注/ }).filter({ has: page.locator('small') }).click();
  assert.equal(await page.getByRole('textbox', { name: '阅读笔记' }).inputValue(), '测试笔记：表格、图形和扫描页已经保留。');
  assert.equal(await page.locator('.reader-prose .annotation').count(), 1);
  assert.ok(await page.locator('.reader-prose mark').count());
  await page.getByRole('button', { name: '中文译文', exact: true }).click();
  assert.match(await page.locator('[data-language="chinese"] .reader-prose').innerText(), /[\u4e00-\u9fff]/);
  await page.getByRole('button', { name: '英文原文', exact: true }).click();
  // Delete the quote via editor UI and assert that its note is retained as orphaned.
  await page.getByRole('button', { name: '阅读模式', exact: true }).click();
  await selectSentence();
  await page.keyboard.press('Backspace');
  await page.getByRole('button', { name: /备注/ }).filter({ has: page.locator('small') }).click().catch(() => {});
  await waitSaved();
  const original = await page.evaluate(id => window.reader.open(id), id);
  assert.equal(original.comments.length, 1);
  assert.equal(original.comments[0].orphaned, true);
  assert.equal(original.chineseStale, true);
  const replacement = page.locator('[data-language="english"] .reader-prose > p').filter({hasText:'Operating margin was 18.5%'});
  await replacement.click({ clickCount: 3 });
  await page.waitForFunction(() => window.getSelection()?.toString().includes('Operating'));
  await page.getByRole('button', { name: '重新关联', exact: true }).click();
  await waitSaved();
  const reattached = await page.evaluate(id => window.reader.open(id), id);
  assert.equal(reattached.comments[0].orphaned, false);
  assert.match(reattached.comments[0].quote, /Operating margin/);
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(OUTPUT, packaged ? 'packaged-results.json' : 'results.json'), JSON.stringify({ status: 'pass', packaged: !!packaged, checks: ['PDF import + table + vector crop + OCR', 'local resource images', 'bold + highlight + anchored annotation', 'autosave + restart', 'real offline English -> Chinese', 'source-page image', 'quality warnings', 'Markdown + image export', 'complete backup + restore', 'deleted quote retains orphaned note', 'English edit marks Chinese stale'], errors, data: DATA }, null, 2));
  await app.close();
  console.log('Desktop end-to-end checks passed');
}
main().catch(async error => { console.error(error); if (page) await capture({ path: path.join(OUTPUT, 'failure.png') }).catch(() => {}); if (app) await app.close().catch(() => {}); process.exitCode = 1; });
