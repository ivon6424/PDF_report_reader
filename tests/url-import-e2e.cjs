// 网址导入的真实界面验收：本地起一个文章服务，粘贴地址、点导入，再核对成品文档。
// 全程离线，不调用任何外部站点，也不写正式资料库（READER_DATA_DIR 指向 tmp）。
const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'tmp', 'url-import-e2e', String(Date.now()));
const packaged = process.env.READER_TEST_EXE;
const errors = [];
let app, page, server, base = '';

// 一张 480x220 的真彩色 PNG，用 zlib 直接编码：截图里能看见图，也能验证尺寸与
// 落地字节数，不用为夹具引入图形库。
const zlib = require('node:zlib');
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c; }
  return table;
})();
function crc32(buffer) { let c = -1; for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; }
function chunk(type, data) {
  const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}
function makePng(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 2; // 8 位深，RGB
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const offset = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      const p = offset + 1 + x * 3;
      raw[p] = 40 + Math.round((x / width) * 120);
      raw[p + 1] = 96 + Math.round((y / height) * 90);
      raw[p + 2] = 120;
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const PNG = makePng(480, 220);
const TITLE = '网页导入验收文章';
const SENTENCE = '这是正文第一段，用来确认内容真正进入了编辑器而不是留在原始 HTML 里。';
const PAGE = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>${TITLE}</title></head>
<body><header><nav><a href="/">首页</a><a href="/about">关于我们</a></nav></header>
<main><article>
  <h1>${TITLE}</h1>
  <p>${SENTENCE}</p>
  <p>第二段带数字：外汇储备 3.24 万亿美元，环比 +0.8%。</p>
  <h2>图表</h2>
  <img src="/chart.png" alt="验收图表">
  <table><tr><th>指标</th><th>数值</th></tr><tr><td>储备</td><td>32400</td></tr></table>
  <p>${'结尾段落用于补足正文长度。'.repeat(12)}</p>
</article></main>
<footer><p>© 2026 测试站点</p></footer></body></html>`;

const EN_TITLE = 'Cocoa Outlook for Next Season';
const EN_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${EN_TITLE}</title></head>
<body><nav><a href="/">Home</a></nav><article>
  <h1>${EN_TITLE}</h1>
  <p>West African cocoa arrivals are expected to recover modestly next season, while grinders remain cautious about demand.</p>
  <p>Inventories at licensed warehouses fell to 1.2 million tonnes, down 8 percent from a year earlier.</p>
  <p>${'Traders said the market would stay sensitive to weather and to any change in export rules. '.repeat(6)}</p>
</article><footer><p>Test desk</p></footer></body></html>`;

function startServer() {
  return new Promise(resolve => {
    server = http.createServer((request, response) => {
      if (request.url.startsWith('/chart.png')) {
        response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': PNG.length });
        response.end(PNG);
        return;
      }
      if (request.url.startsWith('/en')) {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(EN_PAGE);
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(PAGE);
    });
    server.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${server.address().port}/article`;
      resolve();
    });
  });
}

async function screenshot(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
  await fs.mkdir(path.join(ROOT, 'output'), { recursive: true });
  await fs.writeFile(path.join(ROOT, 'output', name), Buffer.from(data, 'base64'));
}

async function main() {
  await startServer();
  app = await electron.launch({
    executablePath: packaged || require('electron'),
    args: packaged ? ['--disable-gpu'] : [ROOT, '--disable-gpu'],
    env: { ...process.env, READER_DATA_DIR: DATA },
    timeout: 60000,
  });
  page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForSelector('.import-button', { timeout: 60000 });

  // 弹窗：直接粘贴地址，走用户真实路径。
  await page.getByRole('button', { name: /从网址导入/ }).click();
  await page.getByRole('dialog').waitFor();
  await screenshot('url-import-dialog.png');
  await page.getByLabel('文章网址').fill(base);
  await page.getByRole('button', { name: '导入', exact: true }).click();

  await page.waitForSelector('.document-header h1', { timeout: 180000 });
  await page.waitForFunction(expected => document.querySelector('.document-header h1')?.textContent?.includes(expected), TITLE.split('·')[0].trim(), { timeout: 30000 });
  const eyebrow = await page.locator('.eyebrow').first().innerText();
  const body = await page.locator('.reader-prose').first().innerText();
  const images = await page.locator('.reader-prose img').count();
  // 只数元素不够：地址失效时元素照样在，图是空的。
  const imageSize = images ? await page.locator('.reader-prose img').first().evaluate(img => ({ width: img.naturalWidth, height: img.naturalHeight })) : { width: 0, height: 0 };
  const meta = await page.locator('.document-item').first().innerText();
  const source = await page.locator('.statusbar').innerText();
  await screenshot('url-import-document.png');

  const folders = await fs.readdir(path.join(DATA, 'documents'));
  const folder = path.join(DATA, 'documents', folders[0]);
  const files = await fs.readdir(folder);
  const assets = fsSync.existsSync(path.join(folder, 'assets')) ? await fs.readdir(path.join(folder, 'assets')) : [];
  const markdown = (await fs.readFile(path.join(folder, 'document.json'), 'utf8')).length;
  const stored = JSON.parse(await fs.readFile(path.join(folder, 'document.json'), 'utf8'));

  console.log(JSON.stringify({
    title: await page.locator('.document-header h1').innerText(),
    eyebrow,
    containsSentence: body.includes(SENTENCE),
    containsNumber: body.includes('3.24'),
    images,
    imageSize,
    libraryRow: meta.replace(/\n/g, ' | '),
    statusbar: source.replace(/\n/g, ' | '),
    folderFiles: files,
    assets,
    sourceType: stored.sourceType,
    webUrl: stored.webUrl,
    documentBytes: markdown,
    pageErrors: errors,
  }, null, 2));

  const failures = [];
  if (!eyebrow.includes('WEB ARTICLE')) failures.push('eyebrow 未标记网页文档：' + eyebrow);
  if (!body.includes(SENTENCE)) failures.push('正文没有进入编辑器');
  if (!body.includes('3.24')) failures.push('数字在转换中丢失');
  if (images !== 1) failures.push('图片数量应为 1，实际 ' + images);
  if (imageSize.width !== 480 || imageSize.height !== 220) failures.push('图片没有真正加载：' + JSON.stringify(imageSize));
  if (!assets.length) failures.push('图片没有落地到 assets');
  if (stored.sourceType !== 'web') failures.push('sourceType 应为 web');
  if (!/^http:\/\/127\.0\.0\.1:\d+\/article$/.test(stored.webUrl)) failures.push('未记录原文地址：' + stored.webUrl);
  if (!files.includes('original.html')) failures.push('缺少 original.html 留证');
  if (!meta.includes('网页')) failures.push('文档库未显示网页类型');
  if (errors.length) failures.push('渲染层报错：' + errors.join(' / '));
  if (failures.length) throw new Error(failures.join('\n'));
  console.log('URL-IMPORT E2E OK');

  // 第二条：英文文章 + 勾选翻译。默认是「AI 模式」但没有密钥，翻译开关会一直灰着，
  // 所以先按应用的正常路径切到本地离线模式，再验证「导入后立即翻译」跑通。
  await page.getByRole('button', { name: /设置与备份/ }).click();
  await page.getByLabel('处理方式').selectOption('local');
  await page.getByRole('button', { name: /保存 AI 设置/ }).click();
  await page.waitForTimeout(1500);
  const modelBadge = await page.locator('.settings-section', { hasText: '免费本地翻译' }).locator('.badge').innerText().catch(() => 'unknown');
  await page.getByRole('button', { name: '关闭设置' }).click();
  console.log('离线模型状态:', modelBadge.trim());

  await page.getByRole('button', { name: /从网址导入/ }).click();
  await page.getByRole('dialog').waitFor();
  const translateEnabled = await page.locator('.url-modal input[type=checkbox]').isEnabled().catch(() => false);
  if (!translateEnabled) {
    console.log('SKIP translate: 当前环境没有可用的翻译引擎');
    await page.getByRole('button', { name: '取消' }).click();
    return;
  }
  await page.getByLabel('文章网址').fill(base.replace('/article', '/en'));
  await page.locator('.url-modal input[type=checkbox]').check();
  await page.getByRole('button', { name: '导入', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.document-header h1')?.textContent?.includes('Cocoa'), null, { timeout: 300000 });
  await page.waitForSelector('.bilingual', { timeout: 300000 }).catch(() => null);
  const chinese = await page.locator('[data-language="chinese"] .reader-prose').innerText().catch(() => '');
  const both = await page.locator('.mode-tabs button.active').innerText().catch(() => '');
  await screenshot('url-import-translated.png');
  console.log(JSON.stringify({ both, chineseHead: chinese.slice(0, 120), cjk: /[\u4e00-\u9fff]/.test(chinese) }, null, 2));
  if (!/[\u4e00-\u9fff]/.test(chinese)) throw new Error('勾选翻译后中文栏没有内容');
  console.log('URL-IMPORT TRANSLATE OK');
}

main()
  .catch(async error => {
    console.error(error);
    if (page) await screenshot('url-import-failure.png').catch(() => {});
    process.exitCode = 1;
  })
  .finally(async () => {
    if (server) server.close();
    if (app) await app.close().catch(() => {});
  });
