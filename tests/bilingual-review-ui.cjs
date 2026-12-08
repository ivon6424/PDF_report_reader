// Exercise the actual renderer and manual-adoption IPC in an isolated library.
const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Store } = require('../electron/store.cjs');
const { translationItems } = require('../electron/ai.cjs');
const { prepareTranslation } = require('../electron/translation.cjs');
const { buildLocations } = require('../electron/translation-locations.cjs');
const ROOT = path.resolve(__dirname, '..');
const VERSION_TAG = require('../package.json').version.replaceAll('.', '');
const DATA = path.join(ROOT, 'tmp', `bilingual-review-${Date.now()}`);
const packaged = process.env.READER_TEST_EXE;
let app, page;
const errors = [], results = [];
const t = (text, marks) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const p = (text, blockId) => ({ type: 'paragraph', ...(blockId ? { attrs: { blockId, page: 1 } } : {}), content: [t(text)] });
const tree = (...content) => ({ type: 'doc', content });
async function documentFixture(id, english, chinese) {
  return { id, title: id, english, chinese, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    sourceType: 'markdown', engine: 'UI fixture', pages: [], warnings: [], comments: [], notes: '保留阅读笔记', readingPage: 1, stats: { pages: 0 } };
}
async function open(id) {
  await page.locator('.document-item').filter({ hasText: id }).click();
  await page.waitForFunction(id => document.querySelector('.document-header h1')?.textContent === id, id);
  await page.getByRole('button', { name: '中英对照', exact: true }).click();
  await page.locator('[data-language="chinese"] .reader-prose').waitFor();
}
const prose = language => page.locator(`[data-language="${language}"] .reader-prose`);
async function capture(file) {
  const png = await app.evaluate(async ({ BrowserWindow }, viewport) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setContentSize(viewport.width, viewport.height);
    const image = await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    return image.toPNG().toString('base64');
  }, page.viewportSize());
  await fs.writeFile(path.join(ROOT, file), Buffer.from(png, 'base64'));
}
async function hoverPair(left, right) {
  await page.mouse.move(1, 1);
  await left.hover();
  await page.waitForFunction(() => document.querySelectorAll('.reader-prose .bilingual-focus').length === 2);
  assert.ok(await left.evaluate(el => el.classList.contains('bilingual-focus')));
  assert.ok(await right.evaluate(el => el.classList.contains('bilingual-focus')));
  await right.hover();
  assert.ok(await left.evaluate(el => el.classList.contains('bilingual-focus')));
  assert.ok(await right.evaluate(el => el.classList.contains('bilingual-focus')));
}
(async () => {
  await fs.mkdir(path.join(DATA, 'application'), { recursive: true });
  await fs.writeFile(path.join(DATA, 'application', 'ai-settings.json'), JSON.stringify({ enabled: false }));
  const store = new Store(DATA);
  const english = tree(
    { type: 'heading', attrs: { level: 2, blockId: 'title' }, content: [t('Report title')] },
    { ...p('Revenue 12%.', 'revenue'), content: [t('Revenue '), t('12%.', [{ type: 'bold' }, { type: 'highlight', attrs: { color: '#f6df8d' } }])] },
    p('Costs 3%.', 'cost'), p('Missing candidate.', 'missing'),
    { type: 'bulletList', content: [{ type: 'listItem', content: [p('First nested item')] }, { type: 'listItem', content: [p('Second nested item')] }] },
    { type: 'table', attrs: { blockId: 'table' }, content: [{ type: 'tableRow', content: [
      { type: 'tableCell', content: [p('Cell one')] }, { type: 'tableCell', content: [p('Cell two')] }
    ] }] },
    ...Array.from({ length: 28 }, (_, i) => p(`Body paragraph ${i}: source content.`, `body-${i}`))
  );
  const chinese = structuredClone(english);
  chinese.content[0].content = [t('报告标题')];
  chinese.content[4].content[0].content[0].content = [t('第一条项目')];
  chinese.content[4].content[1].content[0].content = [t('第二条项目')];
  chinese.content[5].content[0].content[0].content[0].content = [t('第一单元格')];
  chinese.content[5].content[0].content[1].content[0].content = [t('第二单元格')];
  chinese.content.slice(6).forEach((node, i) => { node.content = [t(`正文段落 ${i}：译文内容，包含更多的文字以验证长度不同时的对应。`)]; });
  const fixture = await documentFixture('bilingual-main', english, chinese);
  const canonical = translationItems(prepareTranslation(english)), target = translationItems(chinese);
  const reviewItems = canonical.items.filter(item => ['Revenue 12%.', 'Costs 3%.', 'Missing candidate.'].includes(item.spans.join('')));
  assert.equal(reviewItems.length, 3);
  const reviews = reviewItems.map((item, i) => ({ id: item.id, page: 1, source: item.spans, reason: `测试核对原因 ${i + 1}`, draft: i === 2 ? null : i === 0 ? ['收入13%。' + '候选译文需要人工核对。'.repeat(450)] : ['成本4%。'], at: new Date().toISOString() }));
  fixture.translation = { engine: 'isolated fixture', segments: canonical.items.length, translatedSegments: canonical.items.length - 3, unresolvedSegments: reviews.map(({ id, page, reason }) => ({ id, page, reason })), pendingSegments: [], segmentLocations: buildLocations(chinese, canonical.items, target.refs) };
  await store.write(fixture);
  await fs.writeFile(path.join(store.folder(fixture.id), 'translation-reviews.json'), JSON.stringify({ version: 1, reviews }));
  await store.write(await documentFixture('bilingual-legacy', tree(p('Legacy first'), p('Legacy second')), tree(p('旧文档第一段'), p('旧文档第二段'))));
  await store.write(await documentFixture('bilingual-mismatch', tree(p('A'), p('B')), tree(p('额外段'), p('甲'), p('乙'))));
  await store.write(await documentFixture('bilingual-reordered', tree(p('First', 'first'), p('Second', 'second')), tree(p('第二', 'second'), p('第一', 'first'))));
  await store.write(await documentFixture('bilingual-duplicates', tree(p('Duplicate A', 'dup'), p('Duplicate B', 'dup')), tree(p('重复甲', 'dup'), p('重复乙', 'dup'))));
  const finalFixture = await documentFixture('bilingual-final', tree(p('Costs 3%.', 'last')), tree(p('Costs 3%.', 'last')));
  const finalItem = translationItems(prepareTranslation(finalFixture.english)).items[0];
  finalFixture.translation = { engine: 'fixture', segments: 1, translatedSegments: 0, unresolvedSegments: [{ id: finalItem.id, page: 1, reason: '核对数字' }] };
  await store.write(finalFixture);
  await fs.writeFile(path.join(store.folder(finalFixture.id), 'translation-reviews.json'), JSON.stringify({ version: 1, reviews: [{ ...finalItem, source: finalItem.spans, page: 1, reason: '核对数字', draft: ['成本4%。'] }] }));
  app = await electron.launch({ executablePath: packaged || require('electron'), args: packaged ? ['--disable-gpu'] : [ROOT, '--disable-gpu'], env: { ...process.env, READER_DATA_DIR: DATA }, timeout: 60000 });
  page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.webContents.setBackgroundThrottling(false); window.setOpacity(0); window.setIgnoreMouseEvents(true); window.showInactive(); });
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1540, height: 980 });
  await open(fixture.id);
  const before = await page.evaluate(id => window.reader.open(id), fixture.id);
  await hoverPair(prose('english').locator('> h2'), prose('chinese').locator('> h2'));
  await hoverPair(prose('english').locator('> p').first(), prose('chinese').locator('> p').first());
  await capture(`output/bilingual-highlight-v${VERSION_TAG}.png`);
  await hoverPair(prose('english').locator('li p').nth(1), prose('chinese').locator('li p').nth(1));
  await hoverPair(prose('english').locator('td p').nth(1), prose('chinese').locator('td p').nth(1));
  await page.mouse.move(1, 1);
  assert.equal(await page.locator('.bilingual-focus').count(), 0);
  await page.evaluate(() => window.readerFlush());
  let saved = await page.evaluate(id => window.reader.open(id), fixture.id);
  assert.deepEqual(saved.english, before.english); assert.deepEqual(saved.chinese, before.chinese);
  assert.equal(saved.notes, before.notes);
  results.push('bidirectional headings/paragraphs/lists/cells, clears on leave, no saved changes');
  await page.getByRole('button', { name: '中文译文', exact: true }).click();
  await prose('chinese').locator('> p').first().hover();
  assert.equal(await page.locator('.bilingual-focus').count(), 0);
  await page.getByRole('button', { name: '中英对照', exact: true }).click();
  await hoverPair(prose('english').locator('> p').first(), prose('chinese').locator('> p').first());
  const barBefore = await page.locator('.translation-review-bar').boundingBox();
  await page.locator('.bilingual .reading-paper').first().evaluate(el => { el.scrollTop = el.scrollHeight; });
  assert.deepEqual(await page.locator('.translation-review-bar').boundingBox(), barBefore);
  await page.getByRole('button', { name: '人工采纳', exact: true }).click();
  const modal = page.getByRole('dialog', { name: '人工核对译文' });
  await modal.waitFor();
  await modal.locator('.translation-review-dialog-body').evaluate(el => { el.scrollTop = el.scrollHeight; });
  const adopt = modal.getByRole('button', { name: '采用此译文', exact: true });
  const box = await adopt.boundingBox(); assert.ok(box && box.y > 0 && box.y + box.height <= 980);
  await capture(`output/bilingual-review-v${VERSION_TAG}.png`);
  await page.getByRole('button', { name: '下一待核对段落' }).click();
  await page.getByRole('button', { name: '下一待核对段落' }).click();
  assert.ok(await adopt.isDisabled());
  await page.keyboard.press('Escape');
  assert.ok(await modal.isHidden());
  results.push('top entry remains visible on scroll; modal stays above page; long draft footer accessible; no-candidate adoption disabled; Escape closes');
  await page.getByRole('button', { name: '人工采纳', exact: true }).click();
  await modal.getByRole('combobox').selectOption(reviews[1].id);
  await adopt.click();
  await page.waitForFunction(() => document.querySelector('.translation-review-bar')?.textContent?.includes('2 段'));
  saved = await page.evaluate(id => window.reader.open(id), fixture.id);
  assert.equal(saved.translation.manualSegments, 1);
  assert.equal(saved.chinese.content[2].content[0].text, '成本4%。');
  assert.deepEqual(saved.english, before.english);
  assert.deepEqual(saved.chinese.content[1], before.chinese.content[1]);
  assert.equal(saved.notes, before.notes);
  assert.equal(await modal.getByRole('combobox').inputValue(), reviews[2].id);
  await modal.getByRole('combobox').selectOption(reviews[0].id);
  await adopt.click();
  await page.waitForFunction(() => document.querySelector('.translation-review-bar')?.textContent?.includes('1 段'));
  await page.keyboard.press('Escape');
  await hoverPair(prose('english').locator('> p').first(), prose('chinese').locator('> p').first());
  results.push('real manual adoption persists only selected paragraph, manual count and next selection; hover works after renderer refresh');
  await open('bilingual-legacy');
  await hoverPair(prose('english').locator('> p').nth(1), prose('chinese').locator('> p').nth(1));
  await page.getByRole('button', { name: '阅读模式', exact: true }).click();
  await prose('english').locator('> p').nth(1).click();
  await page.keyboard.press('End'); await page.keyboard.type(' edited');
  await hoverPair(prose('english').locator('> p').nth(1), prose('chinese').locator('> p').nth(1));
  await page.keyboard.press('End'); await page.keyboard.press('Enter'); await page.keyboard.type('Inserted');
  await prose('english').locator('> p').last().hover();
  assert.equal(await page.locator('.bilingual-focus').count(), 0);
  await open('bilingual-mismatch'); await prose('english').locator('> p').first().hover();
  assert.equal(await page.locator('.bilingual-focus').count(), 0);
  await open('bilingual-reordered');
  await hoverPair(prose('english').locator('> p').first(), prose('chinese').locator('> p').nth(1));
  await open('bilingual-duplicates'); await prose('english').locator('> p').first().hover();
  assert.equal(await page.locator('.bilingual-focus').count(), 0);
  results.push('legacy structure fallback; edits rebuild map; insertion refuses false alignment; stable IDs handle reordering; duplicate IDs refused');
  await page.setViewportSize({ width: 900, height: 720 });
  await open(fixture.id);
  await page.getByRole('button', { name: '人工采纳', exact: true }).click();
  assert.ok(await adopt.isDisabled());
  await capture(`output/bilingual-review-narrow-v${VERSION_TAG}.png`);
  await page.keyboard.press('Escape');
  await hoverPair(prose('english').locator('> h2'), prose('chinese').locator('> h2'));
  await page.getByRole('button', { name: '切换主题', exact: true }).click();
  await hoverPair(prose('english').locator('> h2'), prose('chinese').locator('> h2'));
  await capture(`output/bilingual-highlight-dark-v${VERSION_TAG}.png`);
  await open(finalFixture.id);
  await page.getByRole('button', { name: '人工采纳', exact: true }).click();
  await adopt.click();
  await modal.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.translation-review-bar').count(), 0);
  assert.equal((await page.evaluate(id => window.reader.open(id), finalFixture.id)).translation.manualSegments, 1);
  results.push('narrow and dark views; final adoption closes modal and removes top entry');
  assert.equal(errors.length, 0, JSON.stringify(errors));
  await fs.writeFile(path.join(ROOT, `output/bilingual-review-v${VERSION_TAG}.json`), JSON.stringify({ status: 'pass', packaged: !!packaged, data: DATA, results, errors, paidRequests: 0 }, null, 2));
  console.log(JSON.stringify({ status: 'pass', results, errors, data: DATA }, null, 2));
})().catch(async error => { console.error(error); if (page) await capture('output/bilingual-review-failure.png').catch(() => {}); process.exitCode = 1; }).finally(async () => { if (app) { const timeout = setTimeout(() => app.process().kill(), 5000); try { await app.close(); } finally { clearTimeout(timeout); } } });
