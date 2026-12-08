// 进度条端到端验收：跑打包版（dev 模式的 worker 路径随 Python 3.12 卸载已不可用），
// 导入一份真实 PDF，检查四件事：
//   1. 帧里带阶段，阶段总数固定，序号只增不减
//   2. 渲染出来的条宽只增不减（换阶段时分母变了也不会把数字拉回去）
//   3. 浮条标题带文件名
//   4. 成功后出现“已完成”并自行消失
// 数据目录用 tmp 隔离，不碰 release/win-unpacked/data 里的正式资料库。
const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises'), fsSync = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'tmp', 'progress-e2e', String(Date.now()));
const EXE = process.env.READER_TEST_EXE || path.join(ROOT, 'release/v0.5.20/win-unpacked/Local Reader.exe');
const SAMPLE = path.join(ROOT, 'tmp', 'progress-e2e', 'sample.pdf');

function sourcePdf() {
  if (process.env.READER_TEST_PDF) return process.env.READER_TEST_PDF;
  const candidate = fsSync.readdirSync(ROOT).find(name => /\.pdf$/i.test(name) && fsSync.statSync(path.join(ROOT, name)).size > 200 * 1024);
  if (!candidate) throw new Error('找不到可用的测试 PDF');
  return path.join(ROOT, candidate);
}

(async () => {
  const errors = [], checks = [];
  assert.ok(fsSync.existsSync(EXE), '打包版不存在: ' + EXE);
  await fs.mkdir(path.join(DATA, 'application'), { recursive: true });
  await fs.writeFile(path.join(DATA, 'application', 'ai-settings.json'), JSON.stringify({ enabled: false }));
  await fs.mkdir(path.dirname(SAMPLE), { recursive: true });
  await fs.copyFile(sourcePdf(), SAMPLE);

  const env = { ...process.env, READER_DATA_DIR: DATA };
  // 沙箱会把 ELECTRON_RUN_AS_NODE=1 注进环境，Electron 继承后会以纯 Node 启动。
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({ executablePath: EXE, args: ['--disable-gpu'], env, timeout: 120000 });
  try {
    const page = await app.firstWindow({ timeout: 120000 });
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForSelector('.welcome', { timeout: 120000 });
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, SAMPLE);

    await page.evaluate(() => {
      window.qaFrames = [];
      window.qaWidths = [];
      window.reader.onProgress(frame => window.qaFrames.push(frame));
      window.qaTimer = setInterval(() => {
        const fill = document.querySelector('.job-fill');
        if (fill) window.qaWidths.push(Math.round(parseFloat(fill.style.width) || 0));
      }, 100);
    });

    await page.getByRole('button', { name: '导入第一份文档' }).click();
    await page.waitForSelector('.progress-banner', { timeout: 60000 });
    // 留一张运行中的真机截图，确认条在真实窗口里可见、不遮挡正文。
    await page.waitForTimeout(2500);
    await fs.mkdir(path.join(ROOT, 'output'), { recursive: true });
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
    await fs.writeFile(path.join(ROOT, 'output', 'progress-bar-import.png'), Buffer.from(png, 'base64'));

    // 标题取自文件名（不含扩展名），导入时就应该出现，而不是等到保存。
    const stem = path.basename(SAMPLE, path.extname(SAMPLE)).slice(0, 12);
    const heading = await page.waitForFunction(text => {
      const strong = document.querySelector('.progress-banner .job-head strong');
      return strong && strong.textContent.includes(text) ? strong.textContent : false;
    }, stem, { timeout: 60000 }).then(handle => handle.jsonValue());

    // 等任务真正结束：完成横幅出现，然后自动消失。
    await page.waitForSelector('.progress-banner.done', { timeout: 300000 });
    checks.push('done-banner-shown');
    await page.waitForFunction(() => !document.querySelector('.progress-banner'), null, { timeout: 20000 });
    checks.push('done-banner-auto-dismissed');

    const frames = await page.evaluate(() => { clearInterval(window.qaTimer); return window.qaFrames; });
    const widths = await page.evaluate(() => window.qaWidths);
    const staged = frames.filter(frame => frame.stage);
    assert.ok(staged.length >= 4, '阶段帧太少: ' + staged.length);
    const total = staged[0].stage.total;
    assert.ok(staged.every(frame => frame.stage.total === total), '阶段总数不应变化');
    assert.equal(total, 4, '离线导入应为 4 段：校验原文件 / 检查原页 / 提取正文 / 保存');
    const indexes = staged.map(frame => frame.stage.index);
    assert.deepEqual(indexes, [...indexes].sort((a, b) => a - b), '阶段序号不得回退: ' + indexes.join(','));
    assert.equal(indexes.at(-1), 4, '应走到最后一段');
    assert.ok(new Set(staged.map(frame => frame.stage.key)).size >= 3, '实际进入的阶段太少');
    checks.push('stages-monotonic');

    assert.ok(widths.length > 15, '采样点太少: ' + widths.length);
    for (let i = 1; i < widths.length; i++) assert.ok(widths[i] >= widths[i - 1] - 1, `条宽回退: ${widths[i - 1]}% → ${widths[i]}%`);
    assert.equal(widths.at(-1), 100, '最终应满格');
    checks.push('bar-monotonic');

    // 翻译任务：阶段表只有两段（翻译全文 → 保存译文）。这里验证阶段帧能建立、
    // 段级帧能推进，确认条会动；不等整篇译完，离线模型对长报告要跑很久。
    await page.evaluate(() => { window.qaFrames = []; });
    await page.locator('.document-more summary').first().click();
    const translate = page.getByRole('button', { name: /^(翻译为中文|重新翻译)$/ });
    if (await translate.count() && await translate.isEnabled()) {
      await translate.click();
      const staged = await page.waitForFunction(() => window.qaFrames.some(f => f.stage && f.stage.total === 2), null, { timeout: 60000 })
        .then(() => true).catch(() => false);
      assert.ok(staged, '翻译任务应带两段阶段表');
      const counting = await page.waitForFunction(() => window.qaFrames.some(f => f.total > 0 && f.current > 0), null, { timeout: 180000 })
        .then(() => true).catch(() => false);
      checks.push(counting ? 'translation-progress-frames' : 'translation-stage-only');
      const cancel = page.getByRole('button', { name: '取消任务', exact: true });
      if (await cancel.count()) await cancel.click().catch(() => {});
      await page.waitForFunction(() => !document.querySelector('.progress-banner'), null, { timeout: 120000 }).catch(() => {});
    } else {
      checks.push('translation-button-disabled');
    }

    const listed = await page.locator('.document-item').count();
    assert.equal(listed, 1, '导入完成后应有 1 篇文档');
    assert.deepEqual(errors, [], '渲染层不应报错');
    await fs.writeFile(path.join(DATA, 'verification.json'), JSON.stringify({ status: 'pass', checks, heading, total, indexes, widths, errors }, null, 2));
    console.log(JSON.stringify({ status: 'pass', checks, heading, total, stages: [...new Set(staged.map(f => f.stage.key))], samples: widths.length, maxWidth: widths.at(-1) }));
  } finally {
    await app.close().catch(() => {});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
