// PDF export lives in the main process because only it can show the native
// save dialog, read document assets and drive Chromium's printer. It never
// writes back to the document: this is a pure transport step, like copying.
const { BrowserWindow, dialog, shell } = require('electron');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { resolveInside } = require('./store.cjs');

// Same ceiling as clipboard inlining: pasting or printing a hundred-megabyte
// picture is worse than reporting that it was left out.
const MAX_INLINE_BYTES = 24 * 1024 * 1024;
const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp'
};
// A skipped picture becomes a transparent pixel instead of a broken-image
// glyph. The caller reports the count so the omission is never silent.
const PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';

function safeBaseName(title) {
  return String(title || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim().slice(0, 80) || 'document';
}

function assetRelative(src, docId) {
  if (src.startsWith('assets/')) return src;
  if (src.startsWith('reader://document/')) {
    try {
      const url = new URL(src);
      const parts = decodeURIComponent(url.pathname).split('/').filter(Boolean);
      if (parts.shift() !== docId) return null;
      return parts.join('/');
    } catch { return null; }
  }
  return null;
}

async function inlineImages(html, docId, folder) {
  let used = 0, skipped = 0;
  const sources = [...new Set([...html.matchAll(/src="((?:reader:\/\/document\/[^/]+\/)?assets\/[^"]+)"/g)].map(match => match[1]))];
  for (const src of sources) {
    const relative = assetRelative(src, docId);
    const mime = relative && MIME[path.extname(relative).toLowerCase()];
    let dataUri = PLACEHOLDER;
    if (relative && /^assets\//i.test(relative) && mime) {
      try {
        const file = resolveInside(folder, relative);
        const content = await fs.readFile(file);
        if (used + content.length > MAX_INLINE_BYTES) skipped++;
        else {
          used += content.length;
          dataUri = `data:${mime};base64,${content.toString('base64')}`;
        }
      } catch { skipped++; }
    } else skipped++;
    html = html.split(`src="${src}"`).join(`src="${dataUri}"`);
  }
  return { html, images: sources.length - skipped, skipped, bytes: used };
}

async function exportPdf({ parent, folder, docId, title, html }) {
  if (typeof html !== 'string' || !html.trim() || html.length > 40_000_000) throw new Error('导出内容无效');
  const choice = await dialog.showSaveDialog(parent, {
    title: '导出译文 PDF',
    defaultPath: `${safeBaseName(title)}.pdf`,
    filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
    properties: ['createDirectory', 'showOverwriteConfirmation']
  });
  if (choice.canceled || !choice.filePath) return null;

  const inlined = await inlineImages(html, docId, folder);
  const temp = path.join(os.tmpdir(), `reader-pdf-${crypto.randomUUID()}.html`);
  const printer = new BrowserWindow({
    show: false,
    webPreferences: { offscreen: true, nodeIntegration: false, contextIsolation: true, sandbox: true }
  });
  try {
    await fs.writeFile(temp, inlined.html, 'utf8');
    await printer.loadFile(temp);
    // printToPDF can start before data-URI images finish decoding; wait for
    // them so the report never ships with blank picture frames.
    await printer.webContents.executeJavaScript(`new Promise(resolve => {
      const images = Array.from(document.images);
      if (!images.length) return resolve();
      let left = images.length;
      const done = () => { if (--left === 0) resolve(); };
      images.forEach(image => {
        if (image.complete) done();
        else { image.onload = done; image.onerror = done; }
      });
    })`);
    const pdf = await printer.webContents.printToPDF({
      format: 'A4',
      printBackground: true,
      marginType: 'custom',
      margins: { top: 0.7, bottom: 0.7, left: 0.65, right: 0.65 }
    });
    await fs.writeFile(choice.filePath, pdf);
    shell.showItemInFolder(choice.filePath);
    return { path: choice.filePath, images: inlined.images, skipped: inlined.skipped, bytes: inlined.bytes };
  } finally {
    printer.destroy();
    await fs.rm(temp, { force: true }).catch(() => {});
  }
}

module.exports = { exportPdf, safeBaseName, inlineImages };
