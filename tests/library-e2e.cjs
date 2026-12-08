const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
const ROOT = path.resolve(__dirname, '..'), DATA = path.join(ROOT, 'tmp', 'library-e2e', String(Date.now()));
const packaged = process.env.READER_TEST_EXE, errors = [];
let app, page;
async function start() {
  app = await electron.launch({ executablePath: packaged || require('electron'), args: packaged ? ['--disable-gpu'] : [ROOT, '--disable-gpu'], env: { ...process.env, READER_DATA_DIR: DATA }, timeout: 60000 });
  page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => document.querySelectorAll('.document-item').length === 3 && !document.querySelector('.document-item:disabled'), null, { timeout: 60000 });
}
async function order() { return page.locator('.document-row').evaluateAll(rows => rows.map(row => row.dataset.documentId)); }
async function expectOrder(expected) { await page.waitForFunction(expected => JSON.stringify([...document.querySelectorAll('.document-row')].map(row => row.dataset.documentId)) === JSON.stringify(expected) && !document.querySelector('.document-item:disabled'), expected); }
async function menu(title) { await page.getByRole('button', { name: `文档操作：${title}`, exact: true }).click(); }
async function idle() { await page.waitForFunction(() => !document.querySelector('.document-item:disabled')); await page.evaluate(() => window.readerFlush()); }
async function screenshot(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
  await fs.writeFile(path.join(ROOT, 'output', name), Buffer.from(data, 'base64'));
}
async function main() {
  await fs.mkdir(path.join(DATA, 'application'), { recursive: true });
  await fs.writeFile(path.join(DATA, 'application', 'ai-settings.json'), JSON.stringify({ enabled: false }));
  for (const [index, id] of ['a', 'b', 'c'].entries()) {
    const folder = path.join(DATA, 'documents', id); await fs.mkdir(folder, { recursive: true });
    const doc = { id, title: `测试文档 ${id.toUpperCase()}`, createdAt: `2026-10-11T0${index}:00:00.000Z`, updatedAt: `2026-10-11T0${index}:00:00.000Z`, sourceType: 'markdown', engine: 'Markdown', english: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: `Reading document ${id}.` }] }] }, chinese: null, comments: [{ id: 'note', quote: '', body: '保留备注', page: 1, language: 'english', createdAt: '2026-10-11T00:00:00.000Z' }], chat: [], notes: '保留笔记', readingPage: 1, warnings: [], pages: [], stats: { pages: 0 } };
    await fs.writeFile(path.join(folder, 'document.json'), JSON.stringify(doc));
    await fs.writeFile(path.join(folder, 'original.pdf'), 'synthetic source');
  }
  await start(); await expectOrder(['c', 'b', 'a']);
  await menu('测试文档 A'); await page.getByRole('button', { name: '移到顶部', exact: true }).click(); await expectOrder(['a', 'c', 'b']);
  await menu('测试文档 A'); await page.getByRole('button', { name: '下移', exact: true }).click(); await expectOrder(['c', 'a', 'b']);
  await menu('测试文档 B'); await page.getByRole('button', { name: '上移', exact: true }).click(); await expectOrder(['c', 'b', 'a']);
  await menu('测试文档 C'); await page.getByRole('button', { name: '移到底部', exact: true }).click(); await expectOrder(['b', 'a', 'c']);
  // Native drag-and-drop against the visible first half of the target row.
  await page.locator('[data-document-id="c"] .document-grip').dragTo(page.locator('[data-document-id="b"]'), { targetPosition: { x: 40, y: 5 } });
  await expectOrder(['c', 'b', 'a']);
  await page.getByRole('button', { name: '测试文档 B', exact: false }).first().click(); await idle();
  await menu('测试文档 B'); await page.getByRole('button', { name: '重命名', exact: true }).click();
  await page.getByRole('textbox', { name: '文档名称', exact: true }).fill('已重命名 B'); await page.getByRole('button', { name: '保存名称', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' }); assert.equal(await page.locator('.document-header h1').innerText(), '已重命名 B'); await expectOrder(['c', 'b', 'a']);
  // Moves under a search use full-library positions and preserve hidden rows.
  await page.getByRole('textbox', { name: '搜索文档' }).fill('已重命名');
  await menu('已重命名 B'); await page.getByRole('button', { name: '移到底部', exact: true }).click(); await idle();
  await page.getByRole('textbox', { name: '搜索文档' }).fill(''); await expectOrder(['c', 'a', 'b']);
  await menu('已重命名 B'); await page.locator('.document-menu').waitFor(); await screenshot('reader-library-v042.png');
  await page.getByRole('button', { name: '删除文档', exact: true }).click(); await page.getByRole('button', { name: '取消', exact: true }).click(); assert.deepEqual(await order(), ['c', 'a', 'b']);
  // Dirty notes are saved before deletion, and deletion of the active document clears the reader.
  await page.getByRole('button', { name: '显示或隐藏侧栏', exact: true }).click();
  await page.locator('.inspector-tabs').getByRole('button', { name: /^备注/ }).click();
  const notes = page.getByRole('textbox', { name: '阅读笔记', exact: true }); await notes.fill('删除前的未保存笔记');
  await menu('已重命名 B'); await page.getByRole('button', { name: '删除文档', exact: true }).click(); await page.getByRole('button', { name: '移至回收站', exact: true }).click();
  await expectOrder(['c', 'a']); await page.getByRole('button', { name: '导入第一份文档', exact: true }).waitFor();
  const trashed = JSON.parse(await fs.readFile(path.join(DATA, 'trash', 'b', 'document.json'), 'utf8')); assert.equal(trashed.notes, '删除前的未保存笔记'); assert.equal(trashed.comments[0].body, '保留备注');
  // Reopen deleted-only state before restoration.
  await app.close(); app = null;
  app = await electron.launch({ executablePath: packaged || require('electron'), args: packaged ? ['--disable-gpu'] : [ROOT, '--disable-gpu'], env: { ...process.env, READER_DATA_DIR: DATA }, timeout: 60000 });
  page = await app.firstWindow(); page.on('pageerror', error => errors.push(error.message)); await expectOrder(['c', 'a']);
  await page.getByRole('button', { name: '回收站', exact: true }).click(); await page.getByRole('dialog').waitFor(); await screenshot('reader-library-trash-v042.png');
  await page.getByRole('button', { name: '恢复', exact: true }).click(); await page.getByText('回收站为空', { exact: true }).waitFor();
  await page.getByRole('button', { name: '关闭文档管理', exact: true }).click(); await expectOrder(['c', 'a', 'b']);
  await page.getByRole('button', { name: '已重命名 B', exact: false }).first().click(); await idle();
  const restored = await page.evaluate(() => window.reader.open('b')); assert.equal(restored.notes, '删除前的未保存笔记'); assert.equal(restored.comments[0].body, '保留备注');
  assert.equal(await fs.readFile(path.join(DATA, 'documents', 'b', 'original.pdf'), 'utf8'), 'synthetic source');
  // Non-active deletion keeps the current reading document.
  await menu('测试文档 C'); await page.getByRole('button', { name: '删除文档', exact: true }).click(); await page.getByRole('button', { name: '移至回收站', exact: true }).click(); await expectOrder(['a', 'b']);
  assert.equal(await page.locator('.document-header h1').innerText(), '已重命名 B');
  await page.getByRole('button', { name: '回收站', exact: true }).click(); await page.getByRole('button', { name: '恢复', exact: true }).click(); await page.getByText('回收站为空', { exact: true }).waitFor(); await page.getByRole('button', { name: '关闭文档管理', exact: true }).click(); await expectOrder(['c', 'a', 'b']);
  await app.close(); app = null; await start(); await expectOrder(['c', 'a', 'b']);
  assert.deepEqual(errors, []);
  const result = { status: 'pass', packaged: !!packaged, data: DATA, errors, checks: ['rename-active', 'move-up-down-top-bottom', 'native-drag', 'search-move', 'cancel-delete', 'flush-before-delete', 'active-delete', 'inactive-delete', 'trash-restart', 'restore-source-notes-history', 'order-restart'] };
  await fs.writeFile(path.join(DATA, 'verification.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result));
}
main().catch(async error => { console.error(error); if (page) await screenshot('reader-library-failure.png').catch(() => {}); process.exitCode = 1; }).finally(async () => { if (app) await app.close().catch(() => {}); });
