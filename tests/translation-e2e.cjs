const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict'), http = require('node:http');
const ROOT = path.resolve(__dirname, '..'), VERSION = require('../package.json').version;
const DATA = path.join(ROOT, 'tmp', 'translation-manual-desktop-' + Date.now());
const text = (value, marks = []) => ({ type: 'text', text: value, marks });
const p = (...content) => ({ type: 'paragraph', attrs: { page: 1 }, content });
const english = { type: 'doc', content: [
  p(text('Revenue '), text('grew 12%', [{ type: 'bold' }]), text(', with a stable outlook.')),
  p(text('Costs 3%.')), p(text('Bond yield')), p(text('Outlook')),
  p(text('Profit '), text('5%', [{ type: 'bold' }])),
  ...Array.from({ length: 31 }, (_, i) => p(text('Value ' + i + ' rose 12%.')))
] };
const networkSource = { type: 'doc', content: Array.from({ length: 36 }, (_, i) => p(text('Network value ' + i + ' 12%.'))) };
let app, server, mode = 'bad'; const calls = [], errors = [];
async function launch() {
  const exe = process.env.READER_TEST_EXE;
  app = await electron.launch({ executablePath: exe || require('electron'), args: exe ? ['--disable-gpu'] : [ROOT, '--disable-gpu'], env: { ...process.env, READER_DATA_DIR: DATA }, timeout: 60000 });
  const page = await app.firstWindow({ timeout: 60000 }); page.on('pageerror', e => errors.push(e.message));
  await page.waitForFunction(() => !!window.reader); return page;
}
async function openReport(page) {
  await page.reload(); await page.waitForFunction(() => !!window.reader);
  await page.locator('.document-item').filter({ hasText: '人工核对验证' }).click();
  await page.getByRole('button', { name: '查看位置与原因', exact: true }).click();
  await page.locator('.translation-review').first().waitFor();
}
function review(page, id) { return page.locator('.translation-review').filter({ has: page.locator('.translation-review-head', { hasText: '片段 ' + id }) }); }
async function waitIdle(page) { await page.waitForFunction(() => !document.querySelector('.progress-banner')); }
async function saveDoc(id, title, source) {
  await fs.mkdir(path.join(DATA, 'documents', id), { recursive: true });
  await fs.writeFile(path.join(DATA, 'documents', id, 'document.json'), JSON.stringify({ id, title, sourceType: 'markdown', english: source, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), comments: [], notes: '保留阅读笔记', warnings: [], pages: [], stats: {} }));
}
(async () => {
  await saveDoc('report', '人工核对验证', english); await saveDoc('network', '网络恢复验证', networkSource);
  server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw), input = JSON.parse(body.messages[1].content), network = input[0].spans[0].startsWith('Network');
    calls.push({ ids: input.map(i => i.id), mode, network, correction: body.messages[0].content.includes('FORMAT CORRECTION') });
    if (mode === 'hold') return;
    if (mode === 'network' && input.some(i => i.id === 't32')) { res.writeHead(503); res.end(); return; }
    const items = input.filter(i => network || mode !== 'bad' || i.id !== 't3').map(i => ({ id: i.id, spans: [network ? '译' + i.spans.join('') :
      i.id === 't0' ? '**收入增长12%，前景稳定。**' : i.id === 't1' ? mode === 'bad' ? '成本4%。' : '成本3%。' :
      i.id === 't2' ? '债券\n\n回报' : i.id === 't3' ? '展望' : i.id === 't4' ? '利润6%' : '译' + i.spans.join('')] }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items }) } }], usage: { prompt_tokens: 10, completion_tokens: 20 } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let page = await launch();
  await page.evaluate(async port => window.reader.saveAiSettings({ enabled: true, provider: 'custom', baseUrl: `http://127.0.0.1:${port}`, model: 'local-fixture', apiKey: 'local-only', strictValidation: true, glossary: '? yield = 收益率' }), server.address().port);
  const first = await page.evaluate(() => window.reader.translate('report'));
  assert.equal(calls.length, 2); assert.equal(first.translation.translatedSegments, 33); assert.equal(first.translation.validation.corrections, 0);
  assert.deepEqual(first.translation.unresolvedSegments.map(i => i.id).sort(), ['t1', 't3', 't4']);
  assert.equal(first.chinese.content[0].content.length, 1); assert.equal(first.chinese.content[0].content[0].text, '收入增长12%，前景稳定。');
  assert.equal(first.chinese.content[1].content[0].text, 'Costs 3%.'); assert.deepEqual(first.english, english); assert.equal(first.notes, '保留阅读笔记');
  assert.equal((await page.evaluate(() => window.reader.translate('report'))).translation.requests, 0); assert.equal(calls.length, 2);
  await app.close(); app = null; page = await launch();
  assert.equal((await page.evaluate(() => window.reader.translate('report'))).translation.requests, 0); assert.equal(calls.length, 2);
  await openReport(page);
  assert.equal(await review(page, 't3').getByRole('button', { name: '采用此译文', exact: true }).count(), 0);
  await review(page, 't1').getByRole('button', { name: '重新翻译此段', exact: true }).click();
  await page.waitForFunction(async () => (await window.reader.open('report')).translation.requests === 1); await waitIdle(page);
  assert.equal(calls.length, 3); assert.deepEqual(calls.at(-1).ids, ['t1']); assert.equal(await page.locator('.translation-review').count(), 3);
  // A selected retry can be cancelled, leaving the document and review queue intact.
  const beforeCancel = await page.evaluate(() => window.reader.open('report')), reviewsBefore = await page.evaluate(() => window.reader.translationReviews('report'));
  mode = 'hold'; const count = calls.length;
  const cancelled = page.evaluate(async () => { try { await window.reader.retryTranslation('report', 't1', { taskId: 'cancel-one' }); } catch (e) { return e.message; } });
  while (calls.length === count) await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(await page.evaluate(() => window.reader.cancelTask('cancel-one')), true); assert.match(await cancelled, /取消/);
  assert.deepEqual((await page.evaluate(() => window.reader.open('report'))).chinese, beforeCancel.chinese);
  assert.deepEqual(await page.evaluate(() => window.reader.translationReviews('report')), reviewsBefore);
  mode = 'correct';
  // A user's edit elsewhere must survive each local adoption and selected retry.
  await page.evaluate(async () => { const doc = await window.reader.open('report'); doc.chinese.content[2].content[0].text = '保留用户手工编辑'; await window.reader.save({ id: doc.id, chinese: doc.chinese }); });
  await openReport(page);
  const beforeRetry = calls.length;
  await review(page, 't1').getByRole('button', { name: '重新翻译此段', exact: true }).click(); await review(page, 't1').waitFor({ state: 'detached' }); await waitIdle(page);
  assert.equal(calls.length, beforeRetry + 1); assert.deepEqual(calls.at(-1).ids, ['t1']);
  const repaired = await page.evaluate(() => window.reader.open('report'));
  assert.equal(repaired.chinese.content[1].content[0].text, '成本3%。'); assert.equal(repaired.chinese.content[2].content[0].text, '保留用户手工编辑');
  const beforeAccept = calls.length;
  await review(page, 't4').getByRole('button', { name: '采用此译文', exact: true }).click(); await review(page, 't4').waitFor({ state: 'detached' });
  const accepted = await page.evaluate(() => window.reader.open('report'));
  assert.equal(calls.length, beforeAccept); assert.equal(accepted.translation.manualSegments, 1); assert.equal(accepted.chinese.content[4].content[0].text, '利润6%');
  assert.equal(accepted.chinese.content[4].content.length, 1); assert.equal(accepted.chinese.content[2].content[0].text, '保留用户手工编辑');
  await review(page, 't3').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(ROOT, 'output/translation-manual-v059.png') });
  await review(page, 't3').getByRole('button', { name: '重新翻译此段', exact: true }).click(); await review(page, 't3').waitFor({ state: 'detached' }); await waitIdle(page);
  const full = await page.evaluate(() => window.reader.open('report'));
  assert.equal(calls.length, beforeAccept + 1); assert.deepEqual(calls.at(-1).ids, ['t3']);
  assert.equal(full.translation.translatedSegments, 35); assert.equal(full.translation.manualSegments, 1); assert.equal(full.translation.unresolvedSegments.length, 0);
  assert.equal(full.chinese.content[2].content[0].text, '保留用户手工编辑'); assert.deepEqual(full.english, english); assert.equal(full.notes, '保留阅读笔记');
  assert.ok((await page.evaluate(() => window.reader.versions('report'))).length);
  await app.close(); app = null; page = await launch();
  const replay = await page.evaluate(() => window.reader.translate('report'));
  assert.equal(replay.translation.requests, 0); assert.equal(replay.translation.manualSegments, 1); assert.equal(replay.translation.translatedSegments, 35);
  assert.equal(replay.chinese.content[4].content[0].text, '利润6%'); assert.equal(replay.translation.validation.status, 'passed-with-warnings');
  // Network failures pause once, preserve already translated batches, then resume only pending source.
  mode = 'network'; const networkCount = calls.length;
  const paused = await page.evaluate(() => window.reader.translate('network'));
  assert.equal(calls.length, networkCount + 2); assert.equal(paused.translation.requests, 2); assert.equal(paused.translation.validation.status, 'paused');
  assert.equal(paused.translation.translatedSegments, 32); assert.equal(paused.translation.pendingSegments.length, 4);
  await app.close(); app = null; page = await launch(); mode = 'correct';
  const resumed = await page.evaluate(() => window.reader.translate('network'));
  assert.equal(calls.length, networkCount + 3); assert.deepEqual(calls.at(-1).ids, ['t32','t33','t34','t35']);
  assert.equal(resumed.translation.cachedSegments, 32); assert.equal(resumed.translation.translatedSegments, 36); assert.deepEqual(resumed.english, networkSource);
  assert.ok(calls.every(c => !c.correction)); assert.deepEqual(errors, []);
  const record = { version: VERSION, status: 'pass', packaged: !!process.env.READER_TEST_EXE, realProviderRequests: 0, fixtureRequests: calls,
    checks: ['one-request-per-batch','no-auto-correction','cosmetic-cleanup','missing-candidate-review','continue-no-repeat','restart-no-repeat','manual-one-segment-retry','manual-adoption-no-request','adoption-location-persistence','neighbor-edits-preserved-on-selected-actions','selected-retry-cancel','history','source-and-notes-preserved','manual-not-automatic-count','network-no-retry','restart-resume-pending-only'], errors, data: DATA };
  await fs.writeFile(path.join(ROOT, 'output/translation-manual-desktop-v059.json'), JSON.stringify(record, null, 2)); console.log(JSON.stringify(record, null, 2));
})().catch(async e => { console.error(e); console.error('Calls:', JSON.stringify(calls)); if (app) { const page = await app.firstWindow(); console.error((await page.locator('body').innerText()).slice(-4000)); await page.screenshot({ path: path.join(ROOT, 'output/translation-manual-failure.png') }).catch(() => {}); } process.exitCode = 1;
}).finally(async () => { if (app) await app.close(); if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } });
