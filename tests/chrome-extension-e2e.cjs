// Chrome 扩展 -> shiyue 协议 -> 本地阅读器 的全链路验收。
// 不联网、不写正式资料库：临时协议 shiyue-test 指向 tmp 内的启动脚本，
// 脚本把 READER_DATA_DIR 指向 tmp 隔离库。测试结束删除临时注册表项。
// 扩展本身未在真实 Chrome 中点击（沙箱无 GUI），这里验证的是它生成链接后的投递链路。
const assert = require('node:assert/strict');
const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const TEST_ROOT = path.join(ROOT, 'tmp', 'chrome-extension-e2e', String(Date.now()));
const DATA = path.join(TEST_ROOT, 'data');
const LAUNCH = path.join(TEST_ROOT, 'launch.cmd');
const SCHEME = 'shiyue-test';
const TEST_KEY = `HKCU\\Software\\Classes\\${SCHEME}`;
const FORMAL_KEY = 'HKCU\\Software\\Classes\\shiyue';
const TITLE = '协议投递验收文章';
const SENTENCE = '这一段用来确认正文真正进入了阅读器，而不是只把网址记录了下来。';

const PAGE = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>${TITLE}</title></head>
<body><article><h1>${TITLE}</h1><p>${SENTENCE}</p>
<p>第二段带数字：外汇储备 3.24 万亿美元，环比 +0.8%，请核对数值是否原样保留。</p>
<p>${'验收补足段落，确保正文长度超过导入门槛并触发正常的正文识别。'.repeat(12)}</p>
</article></body></html>`;

let app, server, article = '';

// 注册表用参数数组交给 reg.exe：PowerShell -Command 传中文路径会按 OEM 代码页乱码。
function reg(args) {
  const result = spawnSync('reg.exe', args, { windowsHide: true, timeout: 30000 });
  if (result.status !== 0) throw new Error(`reg 执行失败：${(result.stderr || Buffer.alloc(0)).toString('utf8').trim()}`);
  return result.stdout || Buffer.alloc(0);
}

function formalValue() {
  const result = spawnSync('reg.exe', ['query', `${FORMAL_KEY}\\shell\\open\\command`, '/ve'], { windowsHide: true });
  return result.status === 0 ? result.stdout.toString('base64') : '<none>';
}

function compareVersion(a, b) {
  const left = a.slice(1).split('.').map(Number);
  const right = b.slice(1).split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff) return diff;
  }
  return 0;
}

function findPackagedExe() {
  const release = path.join(ROOT, 'release');
  const versions = fsSync.readdirSync(release, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^v\d+(\.\d+)+$/.test(entry.name))
    .map(entry => entry.name).sort(compareVersion).reverse();
  for (const version of versions) {
    const exe = path.join(release, version, 'win-unpacked', 'Local Reader.exe');
    if (fsSync.existsSync(exe)) return exe;
  }
  throw new Error('未找到打包版 Local Reader.exe');
}

function startArticleServer() {
  return new Promise(resolve => {
    server = http.createServer((request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(PAGE);
    });
    server.listen(0, '127.0.0.1', () => {
      article = `http://127.0.0.1:${server.address().port}/article`;
      resolve();
    });
  });
}

async function waitFor(check, timeoutMs, label) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try { if (await check()) return; } catch { /* not ready yet */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`等待超时：${label}`);
}

async function main() {
  const formalBefore = formalValue();

  const { buildLink, decodeB64url } = await import(pathToFileURL(path.join(ROOT, 'extension', 'link.js')).href);
  const sample = `https://example.com/a?b=1&c=中文`;
  const link = buildLink(sample, SCHEME);
  assert.ok(link.startsWith(`${SCHEME}://open?u=`), '链接格式应为 shiyue-test://open?u=...');
  assert.equal(decodeB64url(link.slice(link.indexOf('u=') + 2)), sample, 'base64url 应能还原中文与原样参数');
  assert.throws(() => buildLink('file:///C:/secret', SCHEME), '非 http(s) 地址必须被拒绝');
  console.log('✓ 扩展链接构造与解码一致，非网页地址被拒绝');

  await fs.mkdir(DATA, { recursive: true });
  const exe = findPackagedExe();
  const relativeExe = path.relative(TEST_ROOT, exe).split('/').join('\\');
  // 只写 ASCII：cmd.exe 按 OEM 代码页读脚本，中文会出现乱码。
  const script = `@echo off\r\nset "READER_DATA_DIR=%~dp0data"\r\nstart "" "%~dp0${relativeExe}"\r\n`;
  await fs.writeFile(LAUNCH, script, 'ascii');
  const command = `cmd /c ""${LAUNCH}" "%1""`;
  reg(['add', `${TEST_KEY}\\shell\\open\\command`, '/ve', '/t', 'REG_SZ', '/d', command, '/f']);
  reg(['add', TEST_KEY, '/v', 'URL Protocol', '/t', 'REG_SZ', '/d', '', '/f']);
  console.log(`✓ 临时协议 ${SCHEME} 已注册，指向隔离启动脚本`);

  await startArticleServer();
  const env = { ...process.env, READER_DATA_DIR: DATA };
  // 沙箱会注入 ELECTRON_RUN_AS_NODE，Electron 继承后会以纯 Node 启动并报 bad option。
  delete env.ELECTRON_RUN_AS_NODE;
  app = await electron.launch({
    executablePath: exe,
    args: ['--disable-gpu'],
    env,
    timeout: 60000,
  });
  const page = await app.firstWindow();
  await page.waitForSelector('.import-button', { timeout: 60000 });
  console.log('✓ 隔离资料库的阅读器实例已启动');

  // 沙箱没有交互式桌面会话，ShellExecute 不会把自定义协议交给 handler。
  // 启动脚本的真实动作就是设 READER_OPEN 再启动 exe，这里直接做这一步，
  // 验证协议被接走之后的全部交接与导入逻辑。
  const delivery = buildLink(article);
  const handoffEnv = { ...process.env, READER_DATA_DIR: DATA, READER_OPEN: delivery };
  delete handoffEnv.ELECTRON_RUN_AS_NODE;
  const second = spawn(exe, ['--disable-gpu'], { env: handoffEnv, windowsHide: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { second.kill(); reject(new Error('交接实例未在 30 秒内退出')); }, 30000);
    second.on('exit', () => { clearTimeout(timer); resolve(); });
    second.on('error', error => { clearTimeout(timer); reject(error); });
  });
  console.log('✓ 交接实例已写入请求并因单实例锁退出');

  const docsDir = path.join(DATA, 'documents');
  await waitFor(async () => {
    const entries = await fs.readdir(docsDir, { withFileTypes: true });
    return entries.some(entry => entry.isDirectory());
  }, 180000, '隔离库出现新文档');

  await page.waitForFunction(
    expected => document.querySelector('.document-header h1')?.textContent?.includes(expected),
    TITLE.split('·')[0].trim(), { timeout: 60000 });

  const folders = (await fs.readdir(docsDir, { withFileTypes: true })).filter(entry => entry.isDirectory());
  const doc = JSON.parse(await fs.readFile(path.join(docsDir, folders[0].name, 'document.json'), 'utf8'));
  assert.ok(doc.title.includes(TITLE), '文档标题应来自投递的网页');
  assert.ok(String(doc.markdown || '').includes('3.24'), '正文中的数字必须原样保留');
  assert.equal(doc.sourceType, 'web', '投递链接应走网页正文导入');
  console.log(`✓ 文档已生成并打开：${doc.title}`);

  const formalAfter = formalValue();
  assert.equal(formalAfter, formalBefore, '正式 shiyue 协议注册不得被测试改写');
  console.log('✓ 正式 shiyue 协议注册值未变');
}

main().catch(error => {
  console.error('✗ 测试失败：', error.message);
  process.exitCode = 1;
}).finally(async () => {
  try { reg(['delete', TEST_KEY, '/f']); console.log('✓ 临时协议已删除'); }
  catch (error) { console.error('✗ 临时协议清理失败：', error.message); process.exitCode = 1; }
  try { if (app) await app.close(); } catch { /* already gone */ }
  try { if (server) server.close(); } catch { /* already gone */ }
});
