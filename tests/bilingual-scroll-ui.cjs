// Real Electron input against an isolated document library; no AI requests.
// Run after npm run build: node tests/bilingual-scroll-ui.cjs
// To verify a packaged build, set READER_TEST_EXE to its executable first.
const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Store } = require('../electron/store.cjs');
const { translationItems } = require('../electron/ai.cjs');
const { prepareTranslation } = require('../electron/translation.cjs');
const { buildLocations } = require('../electron/translation-locations.cjs');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'tmp', `bilingual-scroll-${Date.now()}`);
const OUTPUT = path.join(ROOT, 'output', 'bilingual-scroll-v0512');
const packaged = process.env.READER_TEST_EXE;
const ID = 'bilingual-scroll-fixture';
const COUNT = 60;
const LONG = 23;
const results = [], observations = [], errors = [];
let app, page;
function record(result) { results.push(result); console.log(result); }
const text = value => ({ type: 'text', text: value });
const paragraph = (value, id) => ({ type: 'paragraph', attrs: { blockId: id, page: 1 }, content: [text(value)] });
const paper = language => page.locator(`.reading-paper[data-language="${language}"]`);
const block = (language, id) => paper(language).locator(`.reader-prose [data-block-id="${id}"]`);
const other = language => language === 'english' ? 'chinese' : 'english';

async function metrics() {
  return page.evaluate(() => {
    const result = { outer: document.querySelector('.reading-scroll').scrollTop };
    document.querySelectorAll('.reading-paper[data-language]').forEach(el => {
      const rect = el.getBoundingClientRect();
      result[el.dataset.language] = { top: el.scrollTop, max: el.scrollHeight - el.clientHeight,
        height: el.clientHeight, x: rect.x, y: rect.y, width: rect.width,
        overflow: getComputedStyle(el).overflowY };
    });
    return result;
  });
}

async function settle() {
  // Wheel input and smooth peer positioning may complete over several frames.
  await page.waitForTimeout(150);
  await page.evaluate(() => { delete window.__readerScrollUITestSample; });
  await page.waitForFunction(() => {
    const value = [...document.querySelectorAll('.reading-paper'), document.querySelector('.reading-scroll')]
      .filter(Boolean).map(el => el.scrollTop).join(',');
    const previous = window.__readerScrollUITestSample;
    const stable = previous?.value === value ? previous.stable + 1 : 0;
    window.__readerScrollUITestSample = { value, stable };
    return stable >= 5;
  }, null, { timeout: 6000, polling: 100 });
}

async function capture() {
  const encoded = await app.evaluate(async ({ BrowserWindow }, viewport) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setContentSize(viewport.width, viewport.height);
    const image = await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    return image.toPNG().toString('base64');
  }, page.viewportSize());
  await fs.writeFile(`${OUTPUT}.png`, Buffer.from(encoded, 'base64'));
}

async function outside() { await page.mouse.move(2, 2); }

async function setPositions(english, chinese) {
  await outside();
  await page.evaluate(({ english, chinese }) => {
    for (const [language, position] of Object.entries({ english, chinese })) {
      const el = document.querySelector(`.reading-paper[data-language="${language}"]`);
      el.scrollTo({ top: position === 'bottom' ? el.scrollHeight : position, behavior: 'instant' });
    }
  }, { english, chinese });
  await settle();
}

async function expose(language, id, offset = 80) {
  await outside();
  await block(language, id).evaluate((el, offset) => {
    const panel = el.closest('.reading-paper');
    panel.scrollTo({ top: panel.scrollTop + el.getBoundingClientRect().top - panel.getBoundingClientRect().top - offset, behavior: 'instant' });
  }, offset);
  await settle();
}

async function moveOnto(language, id) {
  // Use a real pointermove, and do not let locator.hover scroll the active pane.
  const point = await block(language, id).evaluate(el => {
    const rect = el.getBoundingClientRect(), pane = el.closest('.reading-paper').getBoundingClientRect();
    const top = Math.max(rect.top, pane.top + 8), bottom = Math.min(rect.bottom, pane.bottom - 8);
    if (bottom <= top) throw new Error('Test paragraph is outside the active viewport');
    return { x: Math.max(rect.left + 5, pane.left + 8), y: top + Math.min(10, (bottom - top) / 2) };
  });
  await page.mouse.move(point.x - 2, point.y);
  await page.mouse.move(point.x, point.y + 1);
}

async function verifyPair(language, id, label, { prepare = true } = {}) {
  const peer = other(language);
  if (prepare) {
    await setPositions(0, 0);
    await expose(language, id);
  }
  const before = await metrics();
  await moveOnto(language, id);
  try {
    await page.waitForFunction(({ id, peer }) => {
      const focused = [...document.querySelectorAll('.reader-prose .bilingual-focus')];
      const target = document.querySelector(`.reading-paper[data-language="${peer}"] .reader-prose [data-block-id="${id}"]`);
      if (focused.length !== 2 || !focused.every(el => el.dataset.blockId === id) || !target) return false;
      const rect = target.getBoundingClientRect(), pane = target.closest('.reading-paper').getBoundingClientRect();
      return rect.bottom > pane.top + 12 && rect.top < pane.bottom - 12;
    }, { id, peer }, { timeout: 6000, polling: 100 });
  } catch (error) {
    observations.push({ label, before, after: await metrics(), hoverFailure: await page.evaluate(id => ({
      focused: [...document.querySelectorAll('.bilingual-focus')].map(el => ({ language: el.closest('[data-language]').dataset.language, id: el.dataset.blockId })),
      blocks: [...document.querySelectorAll(`.reader-prose [data-block-id="${id}"]`)].map(el => ({
        language: el.closest('[data-language]').dataset.language, top: el.getBoundingClientRect().top, height: el.getBoundingClientRect().height
      }))
    }), id) });
    throw error;
  }
  await settle();
  const after = await metrics();
  const focus = await page.locator('.reader-prose .bilingual-focus').evaluateAll(elements => elements.map(el => ({
    language: el.closest('[data-language]').dataset.language, id: el.dataset.blockId
  })));
  observations.push({ label, before, after, focus });
  assert.ok(Math.abs(after[language].top - before[language].top) <= 1, `${label}: active pane must stay put`);
  assert.equal(after.outer, before.outer, `${label}: outer page must stay put`);
  assert.ok(await block(language, id).evaluate(el => el.classList.contains('bilingual-focus')), `${label}: source highlight`);
  assert.ok(await block(peer, id).evaluate(el => el.classList.contains('bilingual-focus')), `${label}: matching peer highlight`);
  return { before, after };
}

async function wheel(language, delta, label, { move = true, boundary = false } = {}) {
  if (move) {
    const box = await paper(language).boundingBox();
    // The paper padding receives wheel input without selecting a paragraph.
    await page.mouse.move(box.x + 7, box.y + box.height / 2);
    await settle();
  }
  const peer = other(language), before = await metrics();
  await page.mouse.wheel(0, delta);
  await settle();
  const after = await metrics();
  const input = await page.evaluate(() => ({ events: window.__readerScrollUIInputs.slice(-8),
    focus: [...document.querySelectorAll('.reader-prose .bilingual-focus')].map(el => ({ language: el.closest('[data-language]').dataset.language, id: el.dataset.blockId })) }));
  observations.push({ label, before, after, input });
  assert.ok(Math.abs(after[peer].top - before[peer].top) <= 1, `${label}: peer must not follow manual scrolling`);
  assert.ok(Math.abs(after.outer - before.outer) <= 1, `${label}: wheel must stay within its pane`);
  if (!boundary) assert.ok(delta > 0 ? after[language].top > before[language].top + 20 : after[language].top < before[language].top - 20,
    `${label}: intended pane must move in the wheel direction`);
  // Manual scrolling cancels a follow that has not happened yet, but it no
  // longer clears the hover frame: clearing it and repainting on the next
  // pointer jitter was the strobing readers reported.
  if (!boundary) assert.ok(await page.locator('.reader-prose .bilingual-focus').count() <= 2, `${label}: manual scrolling leaves no extra focus behind`);
  return { before, after };
}

async function verifyTwoColumns(label) {
  const state = await metrics();
  assert.equal(await page.locator('.reading-paper[data-language]').count(), 2, label);
  for (const language of ['english', 'chinese']) {
    assert.match(state[language].overflow, /auto|scroll/, `${label}: ${language} has its own scroll container`);
    assert.ok(state[language].max > state[language].height, `${label}: ${language} really overflows`);
    assert.ok(state[language].height > 100 && state[language].width > 100, `${label}: readable pane dimensions`);
  }
  assert.ok(Math.abs(state.english.y - state.chinese.y) <= 2, `${label}: panes remain beside each other`);
  assert.ok(state.chinese.x >= state.english.x + state.english.width - 2, `${label}: panes do not stack or overlap`);
  observations.push({ label, state });
}

async function verifyReviewEntry(label) {
  const entry = page.getByRole('button', { name: '人工采纳', exact: true });
  const box = await entry.boundingBox(), viewport = page.viewportSize();
  assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height,
    `${label}: manual-adoption entry remains inside the visible window`);
  await entry.click();
  const dialog = page.getByRole('dialog', { name: '人工核对译文' });
  await dialog.waitFor();
  assert.ok(await dialog.getByRole('button', { name: '采用此译文', exact: true }).isEnabled());
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
}

async function readingAnchor(language, id) {
  return paper(language).evaluate((panel, id) => {
    const container = panel.closest('.reading-scroll.bilingual') ? panel : panel.closest('.reading-scroll');
    const bounds = container.getBoundingClientRect();
    const el = id ? panel.querySelector(`.reader-prose [data-block-id="${id}"]`)
      : [...panel.querySelector('.reader-prose').children].find(el => el.getBoundingClientRect().bottom > bounds.top + 24);
    const rect = el?.getBoundingClientRect();
    return { id: el?.getAttribute('data-block-id'), offset: rect?.top - bounds.top,
      visible: !!rect && rect.bottom > bounds.top && rect.top < bounds.bottom, height: rect?.height };
  }, id);
}

function assertRetainedAnchor(before, after, label) {
  assert.equal(after.id, before.id, `${label}: retains the same paragraph`);
  assert.ok(after.visible, `${label}: keeps that paragraph visible`);
  if (before.offset + after.height > 24) {
    assert.ok(Math.abs(after.offset - before.offset) <= 3, `${label}: retains its viewport offset`);
  } else {
    assert.ok(after.offset >= before.offset - 1, `${label}: only adjusts the anchor downwards after shortening`);
    assert.ok(after.offset + after.height >= 23, `${label}: exposes approximately one line of the shortened anchor`);
    assert.ok(after.offset <= 25, `${label}: keeps the adjusted anchor near the top of the viewport`);
  }
}

async function verifyModePosition(language) {
  const label = language === 'english' ? '英文原文' : '中文译文';
  await outside();
  await page.getByRole('button', { name: label, exact: true }).click();
  await block(language, 'body-32').evaluate(el => {
    const container = el.closest('.reading-scroll');
    container.scrollTo({ top: container.scrollTop + el.getBoundingClientRect().top - container.getBoundingClientRect().top - 45, behavior: 'instant' });
  });
  await settle();
  const fromSingle = await readingAnchor(language);
  assert.ok(fromSingle.id && fromSingle.id !== 'body-0', `${label}: fixture starts in the middle of the document`);
  await page.getByRole('button', { name: '中英对照', exact: true }).click();
  await settle();
  // Reflow may shorten the visible tail of the anchor below the selection
  // threshold. Check that same paragraph's position, rather than choosing a new one.
  const toBoth = await readingAnchor(language, fromSingle.id);
  observations.push({ label: `${language}: entering bilingual mode`, fromSingle, toBoth });
  assertRetainedAnchor(fromSingle, toBoth, `${label}: entering bilingual mode`);

  await expose(language, 'body-43', 45);
  const fromBoth = await readingAnchor(language);
  await page.getByRole('button', { name: label, exact: true }).click();
  await settle();
  const toSingle = await readingAnchor(language, fromBoth.id);
  observations.push({ label: `${language}: returning to single-language mode`, fromBoth, toSingle });
  assertRetainedAnchor(fromBoth, toSingle, `${label}: returning to single-language mode`);
  await page.getByRole('button', { name: '中英对照', exact: true }).click();
  await settle();
}

(async () => {
  await fs.mkdir(path.dirname(OUTPUT), { recursive: true });
  await fs.mkdir(path.join(DATA, 'application'), { recursive: true });
  await fs.writeFile(path.join(DATA, 'application', 'ai-settings.json'), JSON.stringify({ enabled: false }));
  const store = new Store(DATA);
  const english = { type: 'doc', content: Array.from({ length: COUNT }, (_, i) => paragraph(
    `Source paragraph ${i}. ` + 'Independent reading keeps this source position steady. '.repeat(1 + i % 3), `body-${i}`)) };
  const chinese = { type: 'doc', content: Array.from({ length: COUNT }, (_, i) => paragraph(
    `译文段落 ${i}。` + '译文长度与原文不同，鼠标移到段落时应定位到同一段落。'.repeat(i === LONG ? 130 : 2 + i % 4), `body-${i}`)) };
  const canonical = translationItems(prepareTranslation(english)), target = translationItems(chinese);
  const review = { id: canonical.items[0].id, page: 1, source: canonical.items[0].spans,
    reason: '隔离测试：保留人工采纳入口', draft: ['人工核对候选译文。'], at: new Date().toISOString() };
  const fixture = { id: ID, title: ID, english, chinese, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    sourceType: 'markdown', engine: 'isolated UI fixture', pages: [], warnings: [], comments: [], notes: '独立滚动不应修改原文、译文及笔记。', readingPage: 1, stats: { pages: 0 },
    translation: { engine: 'isolated fixture', segments: canonical.items.length, translatedSegments: canonical.items.length - 1,
      unresolvedSegments: [{ id: review.id, page: review.page, reason: review.reason }], pendingSegments: [], segmentLocations: buildLocations(chinese, canonical.items, target.refs) } };
  await store.write(fixture);
  await fs.writeFile(path.join(store.folder(ID), 'translation-reviews.json'), JSON.stringify({ version: 1, reviews: [review] }));
  console.log('Launching isolated Electron bilingual-scroll fixture.');
  app = await electron.launch({ executablePath: packaged || require('electron'), args: packaged ? ['--disable-gpu'] : [ROOT, '--disable-gpu'],
    env: { ...process.env, READER_DATA_DIR: DATA }, timeout: 60000 });
  console.log('Electron launched; waiting for its reader window.');
  page = await app.firstWindow({ timeout: 60000 });
  page.setDefaultTimeout(30000);
  page.on('pageerror', error => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.webContents.setBackgroundThrottling(false); window.restore(); window.show(); window.focus(); });
  await page.bringToFront();
  await page.setViewportSize({ width: 1540, height: 980 });
  // Hidden Chromium windows do not deliver real wheel input. An invisible,
  // click-through window preserves input/rendering without physical mouse input.
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setOpacity(0); window.setIgnoreMouseEvents(true); window.blur();
  });
  console.log('Reader window is transparent and click-through; test input is isolated from the physical mouse.');
  await page.locator('.document-item').filter({ hasText: ID }).click();
  await page.waitForFunction(id => document.querySelector('.document-header h1')?.textContent === id, ID);
  await page.getByRole('button', { name: '中英对照', exact: true }).click();
  await paper('chinese').locator('.reader-prose').waitFor();
  if (await page.locator('.inspector').count()) await page.getByRole('button', { name: '显示或隐藏侧栏', exact: true }).click();
  await page.evaluate(() => {
    window.__readerScrollUIInputs = [];
    for (const type of ['pointermove', 'wheel']) document.addEventListener(type, event => {
      const target = event.target instanceof Element ? event.target : null;
      window.__readerScrollUIInputs.push({ type, x: event.clientX, y: event.clientY, delta: event.deltaY,
        language: target?.closest('[data-language]')?.dataset.language, block: target?.closest('[data-block-id]')?.dataset.blockId });
      if (window.__readerScrollUIInputs.length > 30) window.__readerScrollUIInputs.shift();
    }, { passive: true });
  });
  const original = await page.evaluate(id => window.reader.open(id), ID);

  await verifyTwoColumns('desktop independent columns');
  await setPositions(700, 1100);
  for (const language of ['english', 'chinese']) {
    await wheel(language, 520, `${language}: wheel down independently`);
    await wheel(language, -300, `${language}: wheel up independently`);
  }
  record('Both panes accept real wheel input in both directions without moving the peer or outer page.');

  await setPositions(0, 0);
  await wheel('english', -900, 'English top boundary', { boundary: true });
  await wheel('chinese', -900, 'Chinese top boundary', { boundary: true });
  await setPositions('bottom', 'bottom');
  await wheel('english', 900, 'English bottom boundary', { boundary: true });
  await wheel('chinese', 900, 'Chinese bottom boundary', { boundary: true });
  await verifyReviewEntry('both panes at bottom');
  record('Top and bottom wheel boundaries do not spill into the peer; the upper manual-adoption entry remains usable.');

  const forward = await verifyPair('english', 'body-39', 'English hover locates matching Chinese paragraph');
  assert.ok(forward.after.chinese.top > forward.before.chinese.top + 100);
  await wheel('english', 450, 'Stationary English pointer cannot pull the peer back', { move: false });
  const stationary = await metrics();
  await page.waitForTimeout(1300);
  const later = await metrics();
  assert.ok(Math.abs(later.english.top - stationary.english.top) <= 1 && Math.abs(later.chinese.top - stationary.chinese.top) <= 1,
    'A stationary pointer must not reselect a scrolled paragraph after animation cleanup');
  const reverse = await verifyPair('chinese', 'body-45', 'Chinese hover locates matching English paragraph');
  assert.ok(reverse.after.english.top > reverse.before.english.top + 100);
  await wheel('chinese', -420, 'Stationary Chinese pointer cannot pull the peer back', { move: false });
  record('Hover follows the matching paragraph in both directions, leaves the active pane still, and manual wheel input under a stationary pointer never reverses the move.');

  await verifyPair('english', `body-${LONG}`, 'Short source locates an over-height translation');
  const heights = await Promise.all(['english', 'chinese'].map(language => block(language, `body-${LONG}`).evaluate(el => el.getBoundingClientRect().height)));
  assert.ok(heights[1] > (await metrics()).chinese.height * 2 && heights[1] > heights[0] * 4, 'Fixture must include a genuinely over-height translation');
  await verifyPair('chinese', `body-${LONG}`, 'Over-height translation locates its short source');
  await verifyPair('english', 'body-0', 'First paragraph locates correctly');
  await verifyPair('chinese', `body-${COUNT - 1}`, 'Final paragraph locates correctly');
  record('Paragraph mapping handles unequal heights, a translation taller than the pane, and first/final paragraphs.');

  await outside();
  await page.getByRole('button', { name: '中文译文', exact: true }).click();
  await paper('chinese').waitFor();
  assert.equal(await paper('english').count(), 0);
  await block('chinese', 'body-0').hover();
  assert.equal(await page.locator('.reader-prose .bilingual-focus').count(), 0);
  const singleBefore = await page.locator('.reading-scroll').evaluate(el => el.scrollTop);
  const singleBox = await paper('chinese').boundingBox();
  await page.mouse.move(singleBox.x + 7, Math.min(singleBox.y + 100, 850));
  await page.mouse.wheel(0, 600);
  await settle();
  assert.ok(await page.locator('.reading-scroll').evaluate((el, before) => el.scrollTop > before + 20, singleBefore), 'Single-language reading remains scrollable');
  await page.getByRole('button', { name: '英文原文', exact: true }).click();
  await paper('english').waitFor();
  assert.equal(await paper('chinese').count(), 0);
  await page.getByRole('button', { name: '中英对照', exact: true }).click();
  await verifyTwoColumns('return from single-language modes');
  await verifyPair('english', 'body-18', 'Hover still works after mode switches');
  await verifyModePosition('english');
  await verifyModePosition('chinese');
  record('Switching between English, Chinese, and bilingual modes preserves scrolling, restores paragraph linking, and retains the visible paragraph and offset in both directions for both languages.');

  await page.setViewportSize({ width: 900, height: 760 });
  await settle();
  await verifyTwoColumns('narrow window independent columns');
  await setPositions(500, 700);
  await wheel('english', 300, 'Narrow English independent scrolling');
  await wheel('chinese', 300, 'Narrow Chinese independent scrolling');
  await verifyPair('english', 'body-32', 'Narrow view English hover');
  await verifyPair('chinese', 'body-34', 'Narrow view Chinese hover');
  await verifyReviewEntry('narrow view');
  await verifyPair('english', 'body-33', 'Final visible linked paragraphs');
  await capture();
  record('A 900-pixel window keeps the panes side by side, supports independent wheel scrolling and bidirectional hover, and keeps manual adoption reachable.');

  await outside();
  await page.evaluate(() => window.readerFlush());
  const saved = await page.evaluate(id => window.reader.open(id), ID);
  assert.deepEqual(saved.english, original.english);
  assert.deepEqual(saved.chinese, original.chinese);
  assert.equal(saved.notes, original.notes);
  assert.deepEqual(saved.comments, original.comments);
  assert.deepEqual(saved.translation, original.translation);
  assert.equal(errors.length, 0, JSON.stringify(errors));
  record('Original content, translation, notes, comments, and translation review state remain unchanged; no renderer exceptions.');
  const report = { status: 'pass', packaged: !!packaged, data: DATA, paidRequests: 0, results, observations, errors };
  await fs.writeFile(`${OUTPUT}.json`, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ status: report.status, packaged: report.packaged, results, errors, data: DATA }, null, 2));
})().catch(async error => {
  console.error(error);
  await fs.mkdir(path.dirname(OUTPUT), { recursive: true });
  if (page) await capture().catch(() => {});
  await fs.writeFile(`${OUTPUT}.json`, JSON.stringify({ status: 'fail', packaged: !!packaged, data: DATA, paidRequests: 0,
    error: error.stack || String(error), results, observations, errors }, null, 2));
  process.exitCode = 1;
}).finally(async () => {
  if (app) {
    const timeout = setTimeout(() => app.process()?.kill(), 5000);
    try { await app.close(); } finally { clearTimeout(timeout); }
  }
});
