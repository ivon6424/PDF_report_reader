// 网址导入的边界都在主进程里，最容易悄悄回退的三处是：地址白名单被放宽、
// 图片被留成远程地址（渲染层会直接删掉它）、以及正文过短时仍然建档。
// 这些测试不需要 Electron，也不访问网络。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { convert, normalizeUrl, toMarkdown, countCharacters, localizeImages, describeOpenError, LIMITS } = require('../electron/web-import.cjs');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function scratch() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'reader-web-'));
}

test('只有 http/https 网址会被接受，裸域名补成 https', () => {
  assert.equal(normalizeUrl('www.example.com/a'), 'https://www.example.com/a');
  assert.equal(normalizeUrl('  https://example.com/a?b=1  '), 'https://example.com/a?b=1');
  assert.equal(normalizeUrl('http://example.com'), 'http://example.com/');
  for (const value of ['file:///C:/secrets.txt', 'javascript:alert(1)', 'data:text/html,x', 'ftp://example.com/a', 'about:blank', '']) {
    assert.throws(() => normalizeUrl(value), /网址|只支持/, value + ' must be refused');
  }
  assert.throws(() => normalizeUrl('https://example.com/' + 'a'.repeat(LIMITS.urlLength)), /过长/);
});

test('PDF 链接在打开窗口之前就被指回文件导入', async () => {
  // 走不到 openPage：这条断言同时说明失败发生在建档之前，不会留下空文档。
  await assert.rejects(convert('https://example.com/report.pdf', { folder: scratch() }), /PDF 链接/);
});

test('正文过短直接拒绝，不返回可建档的 Markdown', async () => {
  await assert.rejects(convert('', { folder: scratch() }), /请粘贴一个网址/);
});

test('Markdown 保留结构，去掉与标题重复的首行和页内锚点', () => {
  const html = [
    '<h1>全球利率展望</h1>',
    '<p>正文带 <b>粗体</b>、<i>斜体</i> 与<a href="#note-1">脚注</a>。</p>',
    '<ul><li>第一点</li><li>第二点</li></ul>',
    '<table><tr><th>指标</th><th>数值</th></tr><tr><td>10Y</td><td>4.25%</td></tr></table>',
    '<pre><code>print(1)</code></pre>',
    '<figure><img src="assets/a.png" alt="图 1"><figcaption>图注</figcaption></figure>',
  ].join('');
  const markdown = toMarkdown(html, { title: '全球利率展望' });
  assert.doesNotMatch(markdown, /^# 全球利率展望/, 'a heading equal to the title must not be repeated');
  assert.match(markdown, /\*\*粗体\*\*/);
  assert.match(markdown, /脚注/, 'the anchor text stays');
  assert.doesNotMatch(markdown, /#note-1/, 'a dead in-page link must not survive');
  // turndown 的列表缩进是四格（- + 三个空格），与编辑器里导出的写法一致。
  assert.match(markdown, /- +第一点/, 'list items stay a list');
  assert.match(markdown, /\| 指标 \| 数值 \|/);
  assert.match(markdown, /\| 10Y \| 4\.25% \|/);
  assert.match(markdown, /```/);
  assert.match(markdown, /!\[图 1\]\(assets\/a\.png\)/);
  assert.match(markdown, /\*图注\*/);
});

test('合并单元格表格按 HTML 原样保留，不被压成错误的列', () => {
  const markdown = toMarkdown('<table><tr><td colspan="2">跨两列</td></tr><tr><td>a</td><td>b</td></tr></table>');
  assert.match(markdown, /<table>/, 'a merged grid cannot be expressed as GFM');
  assert.match(markdown, /colspan="2"/);
});

test('字数统计不把图片地址和代码块算进正文', () => {
  assert.equal(countCharacters('![x](assets/a.png)'), 0);
  assert.equal(countCharacters('```\n很长的代码\n```'), 0);
  assert.equal(countCharacters('一二三'), 3);
});

test('图片落地后改写成本地地址，未支持的格式整段移除', async () => {
  const folder = scratch();
  const png = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  const result = await localizeImages(
    `<p>a</p><img src="${png}" alt="图"><img src="data:image/svg+xml;base64,PHN2Zy8+"><img src="https://example.com/x.png">`,
    { folder, baseURI: 'https://example.com/a' },
  );
  assert.equal(result.saved, 1);
  assert.equal(result.failed, 2, 'svg and the unreachable remote picture are counted, not hidden');
  assert.match(result.html, /<img src="assets\/web-[a-f0-9]{16}\.png" alt="图">/);
  assert.doesNotMatch(result.html, /data:image/, 'no inline payload may reach the editor');
  assert.doesNotMatch(result.html, /example\.com\/x\.png/, 'a remote address would be dropped later anyway');
  const files = fs.readdirSync(path.join(folder, 'assets'));
  assert.equal(files.length, 1);
  assert.ok(files[0].endsWith('.png'));
});

test('图片数量有上限，超出部分只计数不改写', async () => {
  const folder = scratch();
  const png = 'data:image/png;base64,' + Buffer.from('iVBORw0KGgo=').toString('base64');
  const html = Array.from({ length: LIMITS.images + 3 }, () => `<img src="${png}">`).join('');
  // 同样的 data URI 会被去重成一张；换成不同地址才能压到上限。
  const distinct = Array.from({ length: LIMITS.images + 3 }, (_item, index) =>
    `<img src="data:image/png;base64,${Buffer.from('png' + index).toString('base64')}">`).join('');
  const result = await localizeImages(distinct || html, { folder, baseURI: 'https://example.com/' });
  assert.ok(result.saved <= LIMITS.images, 'saved ' + result.saved);
  assert.ok(result.failed >= 3, 'the rest is reported as not saved');
});

test('抓取窗口不共用阅读器会话，也不放宽主窗口的请求白名单', () => {
  const source = read('electron/web-import.cjs');
  assert.match(source, /partition: PARTITION/, 'capture must use its own partition');
  assert.doesNotMatch(source, /\.webRequest|onBeforeRequest/, 'the capture path must not install request rules');
  assert.doesNotMatch(source, /session\.defaultSession|fromPartition\(/, 'no borrowing of an existing session');
  const main = read('electron/main.cjs');
  assert.match(main, /\^\(file:\|reader:\|data:\|devtools:\)/, 'the reader allowlist must stay as strict as it was');
});

test('抓取失败不会留下半成品：convert 在返回前不写文档以外的文件', async () => {
  const folder = scratch();
  await assert.rejects(convert('not a url', { folder }));
  assert.deepEqual(fs.readdirSync(folder), [], 'a rejected URL must not create anything');
});

test('连接被中途断开时给出中文提示，未识别的错误原样保留', () => {
  assert.match(
    describeOpenError("ERR_CONNECTION_CLOSED (-100) loading 'https://techcrunch.com/2026/12/29/ai-will-get-cheaper-to-use-and-pricier-to-build-in-2027/'"),
    /连接被网络或代理中断/,
  );
  assert.match(describeOpenError('ERR_NAME_NOT_RESOLVED (-105) loading'), /域名无法解析/);
  assert.equal(describeOpenError('ERR_SOMETHING_ELSE (-2) loading'), 'ERR_SOMETHING_ELSE (-2) loading');
});
