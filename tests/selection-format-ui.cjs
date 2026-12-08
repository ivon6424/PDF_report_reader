// Real renderer/IPC verification with a local mock AI endpoint and isolated data.
const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises'), path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict');
const { Store } = require('../electron/store.cjs');
const ROOT = path.resolve(__dirname, '..'), VERSION = require('../package.json').version.replaceAll('.', '');
const DATA = path.join(ROOT, 'tmp', `selection-format-ui-${Date.now()}`), OUTPUT = path.join(ROOT, `output/selection-format-v${VERSION}`);
const packaged = process.env.READER_TEST_EXE, ID = 'selection-format-fixture', OTHER = 'selection-format-other';
const text = (text, marks) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const p = (...content) => ({ type: 'paragraph', content });
const tree = (...content) => ({ type: 'doc', content });
let app, page, server, mode = 'clean';
const calls = [], errors = [], results = [], sockets = new Set(), timers = new Set();
const original = { id: ID, title: ID, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), sourceType: 'markdown', engine: 'test', pages: [], stats: { pages: 0 }, warnings: [],
  english: tree(p(text('Before '), text('Selected�  text', [{ type: 'bold' }, { type: 'annotation', attrs: { id: 'n1' } }]), text(' after 12%.')), p(text('Neighbor stays 7%.')),
    { type: 'bulletList', content: [{ type: 'listItem', content: [p(text('List� line'))] }] },
    { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [p(text('Cell� value'))] }, { type: 'tableCell', content: [p(text('Other cell 9%.'))] }] }] }),
  chinese: tree(p(text('前文 '), text('选中�  内容'), text(' 后文12%。')), p(text('中文邻段保留。'))),
  comments: [{ id: 'n1', language: 'english', quote: 'Selected�  text', body: '保留备注', page: 1, orphaned: false, createdAt: new Date().toISOString() }], notes: '保留笔记', readingPage: 1, chat: [] };
async function saved(id = ID) { return page.evaluate(id => window.reader.open(id), id); }
async function open(id = ID) {
  await page.locator('.document-item').filter({ hasText: id }).click();
  await page.waitForFunction(id => document.querySelector('.document-header h1')?.textContent === id, id);
}
function prose(language = 'english') { return page.locator(`[data-language="${language}"] .reader-prose`); }
async function select(locator, wanted) {
  await locator.click();
  await locator.evaluate((el, wanted) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let node;
    while ((node = walker.nextNode())) {
      const start = node.textContent.indexOf(wanted);
      if (start < 0) continue;
      const range = document.createRange(); range.setStart(node, start); range.setEnd(node, start + wanted.length);
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange')); return;
    }
    throw new Error('Selection text not found: ' + wanted);
  }, wanted);
  await page.waitForFunction(wanted => window.getSelection()?.toString() === wanted, wanted);
  await page.locator('.selection-tools .selection-organize').waitFor();
  await page.waitForTimeout(80);
}
async function organize() {
  const before = calls.length;
  await page.locator('.selection-tools .selection-organize').click();
  await page.waitForFunction(() => document.querySelector('.progress-banner') === null && !document.querySelector('.selection-tools .selection-organize:disabled'));
  await page.waitForTimeout(80);
  assert.equal(calls.length, before + 1);
}
async function undo() {
  const before = calls.length;
  await page.locator('.selection-format-result').getByRole('button', { name: '撤销本次整理', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('.selection-format-result'));
  assert.equal(calls.length, before);
}
async function capture() {
  const png = await app.evaluate(async ({ BrowserWindow }, viewport) => {
    const w = BrowserWindow.getAllWindows()[0]; w.setContentSize(viewport.width, viewport.height);
    return (await w.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64');
  }, page.viewportSize());
  await fs.writeFile(`${OUTPUT}.png`, Buffer.from(png, 'base64'));
}
(async () => {
  await fs.mkdir(path.join(DATA, 'application'), { recursive: true });
  await fs.writeFile(path.join(DATA, 'application/ai-settings.json'), JSON.stringify({ enabled: false }));
  const store = new Store(DATA); await store.write(original);
  await store.write({ ...structuredClone(original), id: OTHER, title: OTHER, english: tree(p(text('Other document remains editable.'))), chat: [] });
  server = http.createServer(async (req, res) => {
    try {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw), items = JSON.parse(body.messages[1].content), current = mode;
      calls.push({ mode: current, items, schema: body.response_format?.json_schema?.name });
      assert.equal(body.response_format.json_schema.name, 'reader_selection_format');
      const send = () => {
        if (res.destroyed) return;
        if (current === 'service-error') { res.writeHead(503); res.end('unavailable'); return; }
        const output = { summary: '整理所选内容', items: items.map(item => ({ id: item.id, kind: 'keep', level: null, mergeNext: false,
          spans: item.spans.map((span, i) => item.spanTypes[i] === 'break' ? ' ' : current === 'bad' ? span.replace('Selected', 'Altered') : span.replace(/�/g, '').replace(/ {2,}/g, ' ')) })) };
        res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] }));
      };
      if (current !== 'hold') send();
    } catch (error) { errors.push(error.message); res.writeHead(500); res.end('mock failure'); }
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  app = await electron.launch({ executablePath: packaged || require('electron'), args: packaged ? ['--disable-gpu'] : [ROOT, '--disable-gpu'], env: { ...process.env, READER_DATA_DIR: DATA }, timeout: 60000 });
  page = await app.firstWindow({ timeout: 60000 });
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.webContents.setBackgroundThrottling(false); w.setOpacity(0); w.setIgnoreMouseEvents(true); w.showInactive(); });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.locator('.document-item').first().waitFor();
  await page.evaluate(async port => window.reader.saveAiSettings({ ...(await window.reader.aiSettings()), enabled: true, provider: 'custom', baseUrl: `http://127.0.0.1:${port}`, model: 'mock', apiKey: 'fake-local-test-key', structuredOutput: 'schema' }), server.address().port);
  await page.reload(); await open();
  await select(prose().locator('> p').first(), 'Selected�  text');
  // Let the editor persist its normal schema defaults / trailing table paragraph
  // before taking the baseline for the operation being tested.
  await page.evaluate(() => window.readerFlush());
  const before = await saved();
  await capture();
  await organize();
  let value = await saved();
  assert.equal(calls.length, 1); assert.deepEqual(calls[0].items[0].spans, ['Selected�  text']);
  assert.doesNotMatch(JSON.stringify(calls[0].items), /Before|after 12|Neighbor|保留备注|保留笔记/);
  assert.equal(value.english.content[0].content.map(n => n.text).join(''), 'Before Selected text after 12%.');
  assert.deepEqual(value.english.content[0].content[1].marks, before.english.content[0].content[1].marks);
  assert.deepEqual(value.english.content.slice(1), before.english.content.slice(1));
  assert.deepEqual(value.chinese, before.chinese); assert.deepEqual(value.comments, before.comments); assert.equal(value.notes, before.notes);
  assert.equal(value.chineseStale, true);
  assert.ok((await page.evaluate(id => window.reader.versions(id), ID)).length);
  results.push('One click applies only the selected substring, sends only selected text, preserves style/annotations/neighbors/Chinese/notes and saves history.');
  await undo(); assert.deepEqual((await saved()).english, before.english);
  results.push('Quick undo restores the selected content without another model request.');

  await select(prose().locator('li p'), 'List� line'); await organize();
  assert.equal((await saved()).english.content[2].content[0].content[0].content[0].text, 'List line'); await undo();
  await select(prose().locator('td p').first(), 'Cell� value'); await organize();
  value = await saved(); assert.equal(value.english.content[3].content[0].content[0].content[0].content[0].text, 'Cell value');
  assert.deepEqual(value.english.content[3].content[0].content[1], before.english.content[3].content[0].content[1]); await undo();
  await page.getByRole('button', { name: '中英对照', exact: true }).click();
  await select(prose('chinese').locator('> p').first(), '选中�  内容'); await organize();
  value = await saved(); assert.equal(value.chinese.content[0].content.map(n => n.text).join(''), '前文 选中 内容 后文12%。');
  assert.deepEqual(value.english, before.english); await undo();
  results.push('Reading mode, nested lists, table cells and Chinese in bilingual mode all target the correct text and undo cleanly.');

  await page.getByRole('button', { name: '英文原文', exact: true }).click();
  for (const failure of ['bad', 'service-error']) {
    mode = failure; const versions = await page.evaluate(id => window.reader.versions(id), ID);
    await select(prose().locator('> p').first(), 'Selected�  text'); await organize();
    assert.deepEqual((await saved()).english, before.english);
    assert.deepEqual(await page.evaluate(id => window.reader.versions(id), ID), versions);
  }
  results.push('Meaning-changing output and HTTP 503 leave content/history unchanged and make exactly one request each.');

  mode = 'hold'; await select(prose().locator('> p').first(), 'Selected�  text');
  const count = calls.length; await page.locator('.selection-tools .selection-organize').click();
  await page.waitForFunction(() => !!document.querySelector('.progress-banner'));
  while (calls.length === count) await new Promise(resolve => setTimeout(resolve, 20));
  await open(OTHER);
  await page.getByRole('button', { name: 'AI 对话', exact: true }).first().click();
  await page.locator('.inspector-tabs button').filter({ hasText: '备注' }).click();
  await page.getByRole('textbox', { name: '阅读笔记', exact: true }).fill('其他文档仍可编辑');
  await page.evaluate(() => window.readerFlush());
  await page.locator('.progress-banner button').last().click();
  await page.waitForFunction(() => !document.querySelector('.progress-banner'));
  assert.deepEqual((await saved()).english, before.english);
  assert.equal((await saved(OTHER)).notes, '其他文档仍可编辑');
  assert.equal(calls.length, count + 1);
  results.push('Cancellation leaves selected content unchanged while navigation and other-document notes remain available.');
  assert.equal(errors.length, 0, JSON.stringify(errors));
  const report = { status: 'pass', packaged: !!packaged, data: DATA, calls: calls.map(call => ({ mode: call.mode, units: call.items.length, schema: call.schema })), paidRequests: 0, results, errors };
  await fs.writeFile(`${OUTPUT}.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
})().catch(async error => { console.error(error); if (page) await capture().catch(() => {}); process.exitCode = 1; }).finally(async () => {
  timers.forEach(clearTimeout); sockets.forEach(socket => socket.destroy()); server?.close();
  if (app) { const timeout = setTimeout(() => app.process().kill(), 5000); try { await app.close(); } finally { clearTimeout(timeout); } }
});
