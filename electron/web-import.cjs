'use strict';
// 网页正文导入：粘贴网址 -> 打开真实渲染页面 -> 提取正文 -> 图片落地 -> Markdown。
//
// 抓取不经过主窗口的会话。主窗口的 webRequest 白名单只放 file:/reader:/data:
// （main.cjs 里那一条），共用同一会话会让 https 请求被自己拦掉；若为此放宽白名单，
// 渲染层就同时获得了外网访问能力。所以抓取跑在独立的非持久化 partition 里：白名单
// 保持不变，抓取窗口只活到提取结束就销毁，不写 cookie、不落缓存。
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { BrowserWindow } = require('electron');

const PARTITION = 'web-import';
// Limits are deliberately boring numbers: one page cannot become a 200MB
// document by hosting a gallery, and a paywalled stub cannot end up as an empty
// document that still looks imported.
const LIMITS = {
  urlLength: 2048,
  minCharacters: 200,
  warnCharacters: 500,
  images: 30,
  imageBytes: 8 * 1024 * 1024,
  totalImageBytes: 40 * 1024 * 1024,
  imageConcurrency: 4,
  // 图片阶段有总预算：一个挂掉的图床不该把导入拖成几分钟。
  imagePhaseMs: 45000,
  // 同一域名连续失败几次就停止尝试，剩下的只记账不等待。
  imageHostFailures: 2,
  htmlBytes: 12 * 1024 * 1024,
  loadMs: 25000,
  imageMs: 12000,
  initialSettleMs: 700,
};
const IMAGE_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };
// The reader:// protocol serves exactly these formats; anything else would draw
// a broken frame, so unsupported images are counted out loud instead.
const DOWNLOAD_LISTENERS = new WeakSet();

// Bundled rather than installed: the package is a single script with no
// dependencies, and electron/**/* already ships into the asar.
const readabilitySource = fsSync.readFileSync(path.join(__dirname, 'vendor', 'Readability.js'), 'utf8');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function normalizeUrl(value) {
  let raw = String(value || '').trim();
  if (!raw) throw new Error('请粘贴一个网址。');
  if (raw.length > LIMITS.urlLength) throw new Error('网址过长，请确认粘贴的是文章地址。');
  // People paste "www.example.com/a" as often as a full URL. Only a bare host
  // is upgraded; anything else must already declare a scheme it is allowed to use.
  if (!/^[a-z][a-z0-9+.-]*:/i.test(raw) && /^[\w-]+(?:\.[\w-]+)+(?:[/?#]|$)/.test(raw)) raw = 'https://' + raw;
  let url;
  try { url = new URL(raw); } catch { throw new Error('网址格式无效，请粘贴完整地址，例如 https://example.com/article。'); }
  if (!/^https?:$/.test(url.protocol)) throw new Error('只支持 http 与 https 网址，本地文件和脚本地址不会被打开。');
  if (!url.hostname) throw new Error('网址缺少域名。');
  return url.toString();
}

function userAgent() {
  // Publishers reject the literal Electron token. This is the Chromium the app
  // actually runs, so the page is served what it would serve a browser.
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome || '120.0.0.0'} Safari/537.36`;
}

// Runs inside the page, before Readability. Lazy images are promoted first: a
// picture that never entered the viewport has no src yet, and its address only
// lives in data-src (WeChat articles) or srcset. Text hidden by an inline
// visibility rule is revealed, otherwise Readability drops a whole article body.
function liftLazyImages() {
  // Media-only shells are unwrapped first. Readability drops <div> blocks whose
  // class it reads as boilerplate (its negative list includes "media"), and many
  // layouts wrap each <figure> in a text-free layout div such as "media-column";
  // the picture and its caption disappear with the wrapper. Lifting the figure
  // one level keeps both. The test is purely structural: no site or class names.
  const MEDIA_TAGS = new Set(['FIGURE', 'PICTURE', 'IMG', 'VIDEO', 'AUDIO', 'SVG', 'CANVAS', 'IFRAME', 'EMBED', 'OBJECT']);
  const mediaOnly = node => {
    if (node.tagName !== 'DIV' && node.tagName !== 'SECTION') return false;
    let children = 0;
    for (const child of node.childNodes) {
      if (child.nodeType === 3) { if (child.textContent.trim()) return false; }
      else if (child.nodeType === 1) {
        children += 1;
        if (!MEDIA_TAGS.has(child.tagName) && !mediaOnly(child)) return false;
      }
    }
    return children > 0;
  };
  for (const node of [...document.querySelectorAll('div, section')]) {
    if (!node.isConnected || !mediaOnly(node)) continue;
    if (!node.querySelector('img, picture, figure, video, audio, svg, canvas, iframe, embed, object')) continue;
    node.replaceWith(...node.childNodes);
  }
  for (const img of document.querySelectorAll('img')) {
    let src = img.getAttribute('src') || '';
    if (!src || /^data:image\/(?:gif|svg)/i.test(src)) {
      for (const name of ['data-src', 'data-original', 'data-actualsrc', 'data-lazy-src', 'data-echo', 'data-url']) {
        const value = img.getAttribute(name);
        if (value && !/^data:/i.test(value)) { src = value; break; }
      }
    }
    if (!src) {
      const set = img.getAttribute('srcset') || img.getAttribute('data-srcset') || '';
      const first = set.split(',').map(part => part.trim().split(/\s+/)[0]).find(Boolean);
      if (first) src = first;
    }
    if (src) img.setAttribute('src', src);
    img.removeAttribute('srcset');
  }
  for (const node of document.querySelectorAll('[style]')) {
    const style = node.getAttribute('style') || '';
    if (!/visibility\s*:\s*hidden|opacity\s*:\s*0(?![.\d])/i.test(style)) continue;
    if ((node.textContent || '').trim().length < 200) continue;
    node.style.visibility = 'visible';
    node.style.opacity = '1';
  }
}

function extractionScript() {
  // The wrapper keeps Readability out of the page's global scope and gives it
  // the CommonJS shape it expects at the end of the file.
  return `(() => {
    const module = { exports: {} };
    ${readabilitySource}
    const Article = module.exports;
    if (typeof Article !== 'function') return { error: '正文提取组件未能初始化。' };
    (${liftLazyImages.toString()})();
    let article;
    try {
      article = new Article(document.cloneNode(true), { charThreshold: 120, keepClasses: false }).parse();
    } catch (error) {
      return { error: '正文提取失败：' + (error && error.message ? error.message : '页面结构无法解析') };
    }
    if (!article || !article.content) return { error: 'no-article' };
    return {
      title: article.title || document.title || '',
      byline: article.byline || '',
      siteName: article.siteName || '',
      publishedTime: article.publishedTime || '',
      html: article.content,
      characters: (article.textContent || '').replace(/\\s+/g, '').length,
      baseURI: document.baseURI,
      finalUrl: location.href,
    };
  })()`;
}

function closeQuietly(win) {
  try { if (win && !win.isDestroyed()) win.destroy(); } catch { /* the window is already gone */ }
}

async function settle(win) {
  await delay(LIMITS.initialSettleMs);
  const measure = () => win.webContents.executeJavaScript('document.body ? document.body.innerText.length : 0', true).catch(() => 0);
  let last = await measure();
  // Script-rendered articles fill in after load. Quiet rounds tell "still
  // growing" from "finished"; waiting for networkidle never arrives on pages
  // that keep a polling ad slot open.
  for (let round = 0; round < 4; round++) {
    await delay(500);
    const now = await measure();
    if (now - last <= Math.max(40, last * 0.01)) break;
    last = now;
  }
}

// Chromium reports network failures as bare codes such as
// "ERR_CONNECTION_CLOSED (-100) loading '…'". The common ones are turned into
// a plain sentence; anything else is kept verbatim so nothing is hidden. A
// closed connection almost always comes from the local network or a proxy in
// front of it, not from the page itself.
function describeOpenError(message) {
  const text = String(message || '');
  if (/ERR_NAME_NOT_RESOLVED/.test(text)) return '域名无法解析，请检查网址或网络连接。';
  if (/ERR_INTERNET_DISCONNECTED/.test(text)) return '网络未连接。';
  if (/ERR_ABORTED/.test(text)) return '网页加载被中断，请重试。';
  if (/ERR_CONNECTION_CLOSED/.test(text)) return '连接被网络或代理中断，请检查网络与代理设置后重试。';
  return text;
}

async function openPage(url, { check, onWindow }) {
  const win = new BrowserWindow({
    show: false, width: 1280, height: 900,
    webPreferences: {
      partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false,
      webviewTag: false, spellcheck: false, backgroundThrottling: false, images: true,
    },
  });
  onWindow?.(win);
  win.webContents.setUserAgent(userAgent());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // One listener per partition: re-adding on every import would leak handles.
  if (!DOWNLOAD_LISTENERS.has(win.webContents.session)) {
    DOWNLOAD_LISTENERS.add(win.webContents.session);
    win.webContents.session.on('will-download', event => event.preventDefault());
  }

  let failure = null;
  win.webContents.on('did-fail-load', (_event, code, description, failedUrl, isMainFrame) => {
    // -3 is an aborted navigation (a redirect or a cancel), not a real failure.
    if (!isMainFrame || code === -3 || failure) return;
    failure = new Error(`打开网页失败：${description || code}（${failedUrl || url}）`);
  });

  let timer;
  try {
    const timeout = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`打开网页超时（${Math.round(LIMITS.loadMs / 1000)} 秒），请确认链接能在浏览器中打开。`)), LIMITS.loadMs);
    });
    await Promise.race([win.loadURL(url), timeout]);
    clearTimeout(timer);
    if (failure) throw failure;
    check?.();
    await settle(win);
    check?.();
    const result = await win.webContents.executeJavaScript(extractionScript(), true);
    if (!result) throw new Error('正文提取返回为空。');
    if (result.error) throw new Error(result.error === 'no-article'
      ? '未能识别这个页面的正文。它可能需要登录，或正文要点击后才由脚本加载。'
      : result.error);
    return result;
  } catch (error) {
    throw new Error(describeOpenError(error.message));
  } finally {
    clearTimeout(timer);
    closeQuietly(win);
  }
}

function download(url, { signal, maxBytes, timeoutMs }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('任务已取消')); return; }
    let settled = false;
    const finish = (fn, value) => { if (settled) return; settled = true; fn(value); };
    const abort = () => finish(reject, new Error('任务已取消'));
    signal?.addEventListener('abort', abort, { once: true });
    const request = (current, redirects) => {
      const client = current.toLowerCase().startsWith('https:') ? https : http;
      // `timeout` here is set before the socket connects; request.setTimeout()
      // alone only starts once a socket is connected, which never happens on an
      // unreachable host.
      const call = client.get(current, { headers: { 'User-Agent': userAgent(), Accept: 'image/*,*/*;q=0.8' }, timeout: timeoutMs }, response => {
        const status = response.statusCode || 0;
        if (status >= 300 && status < 400 && response.headers.location && redirects > 0) {
          response.resume();
          try { request(new URL(response.headers.location, current).toString(), redirects - 1); }
          catch { finish(reject, new Error('图片地址无效')); }
          return;
        }
        if (status !== 200 && status !== 206) { response.resume(); finish(reject, new Error('HTTP ' + status)); return; }
        const declared = Number(response.headers['content-length'] || 0);
        if (declared && declared > maxBytes) { response.resume(); finish(reject, new Error('图片超过单张上限')); return; }
        const chunks = [];
        let total = 0;
        response.on('data', chunk => {
          total += chunk.length;
          if (total > maxBytes) { response.destroy(); finish(reject, new Error('图片超过单张上限')); return; }
          chunks.push(chunk);
        });
        response.on('end', () => finish(resolve, { bytes: Buffer.concat(chunks), type: String(response.headers['content-type'] || '').split(';')[0].trim().toLowerCase() }));
        response.on('error', error => finish(reject, error));
      });
      call.on('error', error => finish(reject, error));
      call.setTimeout(timeoutMs, () => call.destroy(new Error('图片下载超时')));
    };
    request(url, 5);
  });
}

function decodeDataUri(src) {
  const match = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([\s\S]+)$/i.exec(src);
  if (!match) return null;
  const type = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  return { bytes: Buffer.from(match[2], 'base64'), type };
}

async function saveImage(src, { folder, baseURI, signal, remainingBytes }) {
  const absolute = /^data:/i.test(src) ? src : new URL(src, baseURI).toString();
  if (!/^data:/i.test(absolute) && !/^https?:/i.test(absolute)) throw new Error('不是可下载的图片地址');
  const maxBytes = Math.min(LIMITS.imageBytes, remainingBytes);
  if (maxBytes <= 0) throw new Error('图片总量已达上限');
  const fetched = /^data:/i.test(absolute) ? decodeDataUri(absolute) : await download(absolute, { signal, maxBytes, timeoutMs: LIMITS.imageMs });
  if (!fetched) throw new Error('图片内嵌格式无法识别');
  const ext = IMAGE_EXT[fetched.type];
  if (!ext) throw new Error(fetched.type.startsWith('image/') ? '图片格式不受支持' : '不是图片');
  if (!fetched.bytes.length) throw new Error('图片内容为空');
  const name = `web-${crypto.createHash('sha256').update(fetched.bytes).digest('hex').slice(0, 16)}${ext}`;
  await fs.mkdir(path.join(folder, 'assets'), { recursive: true });
  await fs.writeFile(path.join(folder, 'assets', name), fetched.bytes);
  return { name: `assets/${name}`, bytes: fetched.bytes.length };
}

async function localizeImages(html, { folder, baseURI, signal, check, onProgress }) {
  const sources = [];
  for (const tag of html.match(/<img\b[^>]*>/gi) || []) {
    const src = /\bsrc\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
    const value = (src?.[2] ?? src?.[3] ?? '').trim();
    if (value) sources.push(value);
  }
  const unique = [...new Set(sources)];
  const map = new Map();
  const failures = [];
  let totalBytes = 0;
  // Excess pictures are counted before any request: the cap is about the page,
  // not about how fast the network happens to be.
  if (unique.length > LIMITS.images) failures.push(`${unique.length - LIMITS.images} 张图片超过单篇 ${LIMITS.images} 张上限`);
  const queue = unique.slice(0, LIMITS.images);
  const deadHosts = new Map();
  const deadline = Date.now() + LIMITS.imagePhaseMs;
  let cursor = 0, done = 0;

  const hostOf = value => {
    try { return new URL(value, baseURI).host; } catch { return ''; }
  };
  const skipReason = src => {
    const host = hostOf(src);
    if (!host) return '';
    const state = deadHosts.get(host);
    if (state && state.count >= LIMITS.imageHostFailures) return `${host} 多次无法访问`;
    return '';
  };
  const noteFailure = (src, reason, code) => {
    failures.push(reason);
    // Only transport failures say something about the host. "不是图片" or a size
    // limit must not disable the rest of the page's pictures.
    if (!code && !/超时|HTTP \d|socket/i.test(reason)) return;
    const host = hostOf(src);
    if (!host) return;
    const state = deadHosts.get(host) || { count: 0 };
    state.count += 1;
    deadHosts.set(host, state);
  };

  const worker = async () => {
    while (cursor < queue.length) {
      if (signal?.aborted) throw new Error('任务已取消');
      const src = queue[cursor++];
      done += 1;
      if (Date.now() > deadline) { noteFailure(src, '图片下载超过本次时长预算'); continue; }
      if (totalBytes + LIMITS.imageBytes > LIMITS.totalImageBytes) { noteFailure(src, '图片总量已达上限'); continue; }
      const skipped = skipReason(src);
      if (skipped) { noteFailure(src, skipped); continue; }
      check?.();
      onProgress?.(`正在保存图片 ${done}/${queue.length}…`);
      try {
        const saved = await saveImage(src, { folder, baseURI, signal, remainingBytes: LIMITS.imageBytes });
        totalBytes += saved.bytes;
        map.set(src, saved.name);
      } catch (error) {
        noteFailure(src, error.message, error.code);
      }
    }
  };
  const workers = Math.min(LIMITS.imageConcurrency, queue.length);
  await Promise.all(Array.from({ length: workers }, worker));

  // Remote addresses are removed, not kept: markdownHtml() drops every image
  // that is not reader:// or assets/, so a leftover URL would be a silent hole.
  const rewritten = html.replace(/<img\b[^>]*>/gi, tag => {
    const src = /\bsrc\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
    const value = (src?.[2] ?? src?.[3] ?? '').trim();
    const local = value ? map.get(value) : null;
    if (!local) return '';
    const alt = /\balt\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
    const altText = (alt?.[2] ?? alt?.[3] ?? '').replace(/"/g, '&quot;');
    return `<img src="${local}" alt="${altText}">`;
  });
  return { html: rewritten, saved: map.size, failed: unique.length - map.size, bytes: totalBytes, reasons: [...new Set(failures)] };
}

function turndownService() {
  const TurndownService = require('turndown');
  const { gfm } = require('turndown-plugin-gfm');
  const service = new TurndownService({
    headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', hr: '* * *', emDelimiter: '*',
  });
  service.use(gfm);
  service.remove(['script', 'style', 'noscript', 'iframe', 'video', 'audio', 'form', 'button', 'input', 'svg', 'canvas']);
  // Footnote markers and in-page anchors carry no meaning once the page is
  // gone; keeping the link would leave a dead "#note-3" target in the text.
  service.addRule('inPageLink', {
    filter: node => node.nodeName === 'A' && /^#/.test(node.getAttribute('href') || ''),
    replacement: content => content,
  });
  service.addRule('figure', { filter: 'figure', replacement: content => '\n\n' + content.trim() + '\n\n' });
  service.addRule('figcaption', {
    filter: 'figcaption',
    replacement: content => (content.trim() ? `\n\n*${content.trim()}*\n\n` : '\n\n'),
  });
  // GFM has no merged cells. An HTML table is kept verbatim, exactly like the
  // editor's own export does, so nothing in the grid is invented or dropped.
  service.addRule('structuralTable', {
    filter: node => node.nodeName === 'TABLE' && (
      [...node.querySelectorAll('td,th')].some(cell => Number(cell.getAttribute('colspan') || 1) > 1 || Number(cell.getAttribute('rowspan') || 1) > 1)
      || !node.querySelector('tr')),
    replacement: (_content, node) => '\n\n' + node.outerHTML.replace(/\s+/g, ' ') + '\n\n',
  });
  return service;
}

function toMarkdown(html, { title = '' } = {}) {
  let markdown = turndownService().turndown(html);
  // The document title is already the heading; a repeated first line would be
  // exported twice and translated twice. Readability sometimes demotes the
  // page's own h1, so any leading heading level counts.
  const heading = markdown.match(/^#{1,4}\s+(.+)\n+/);
  if (heading && title && heading[1].replace(/[*_`]/g, '').trim() === title.trim()) markdown = markdown.slice(heading[0].length);
  return markdown.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}

function countCharacters(markdown) {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\s+/g, '').length;
}

// Entry point used by the main process. Everything that can fail here fails
// before a document exists, so a failed capture never leaves an empty paper.
async function convert(input, { folder, signal, check, onProgress, onStage, onWindow }) {
  const url = normalizeUrl(input);
  if (/\.pdf(?:[?#]|$)/i.test(url)) throw new Error('这是一个 PDF 链接，请用「导入文档」直接选择文件，或先在浏览器中下载后导入。');
  // 阶段由主进程定义（main.cjs 的 beginStages），这里只报告进入哪一步。
  // 打开网页和提取正文是同一次导航的两半，分不出可观察的边界，合为一段。
  onStage?.('connect');
  onProgress?.('正在打开网页…');
  const page = await openPage(url, { check, onWindow });
  if (page.characters < LIMITS.minCharacters) throw new Error(`正文只有 ${page.characters} 字，可能没有加载完整或需要登录，已放弃导入。`);
  if (page.html.length > LIMITS.htmlBytes) throw new Error('正文内容过大，无法导入。');
  check?.();

  onStage?.('images');
  onProgress?.('正在保存图片…');
  const images = await localizeImages(page.html, { folder, baseURI: page.baseURI || page.finalUrl, signal, check, onProgress });
  check?.();

  onProgress?.('正在转换为 Markdown…');
  const markdown = toMarkdown(images.html, { title: page.title });
  const characters = countCharacters(markdown);
  if (characters < LIMITS.minCharacters) throw new Error(`转换后正文只有 ${characters} 字，已放弃导入，原页面内容未保存。`);

  const warnings = [];
  if (characters < LIMITS.warnCharacters) warnings.push({ page: 1, kind: 'web-short', message: `提取到的正文只有 ${characters} 字，可能不是完整文章，请对照原网址核对。` });
  if (images.failed) warnings.push({ page: 1, kind: 'web-image', message: `${images.failed} 张图片未能保存（${images.reasons.slice(0, 2).join('；') || '地址不可访问'}），正文文字不受影响。` });
  const tables = (images.html.match(/<table\b/gi) || []).length;
  if (/colspan=|rowspan=/.test(images.html)) warnings.push({ page: 1, kind: 'web-table', message: '页面包含合并单元格表格，已按 HTML 原样保留；编辑器中的列结构可能与原页不同，请对照原网址核对。' });

  return {
    title: (page.title || new URL(page.finalUrl || url).hostname).replace(/\s+/g, ' ').trim().slice(0, 300),
    markdown,
    // The article HTML is kept on disk as evidence: extraction rules can be
    // improved later, but the text this document was built from must not vanish.
    html: images.html,
    webUrl: page.finalUrl || url,
    byline: page.byline || '',
    siteName: page.siteName || '',
    publishedTime: page.publishedTime || '',
    characters,
    warnings,
    stats: { pages: 0, characters, figures: images.saved, tables },
  };
}

module.exports = { convert, normalizeUrl, toMarkdown, countCharacters, localizeImages, describeOpenError, LIMITS, IMAGE_EXT };
