import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const svgPath = path.join(rootDir, 'assets', 'icon.svg');
const outPng512 = path.join(rootDir, 'assets', 'icon.png');
const outIco = path.join(rootDir, 'assets', 'icon.ico');
const outExtPng = path.join(rootDir, 'extension', 'icon.png');

const previewOut = process.argv.includes('--preview')
  ? process.argv[process.argv.indexOf('--preview') + 1]
  : null;

/**
 * Encode raw RGBA pixel buffer (top-down) into a 32-bit BGRA Windows ICO DIB entry
 * (BITMAPINFOHEADER + bottom-up BGRA XOR bitmap + 1-bit AND mask).
 */
function encodeBmpDibEntry(rgba, width, height) {
  const headerSize = 40;
  const xorSize = width * height * 4;
  const andRowStride = Math.ceil(width / 32) * 4;
  const andSize = andRowStride * height;
  const buf = Buffer.alloc(headerSize + xorSize + andSize);

  // BITMAPINFOHEADER
  buf.writeUInt32LE(headerSize, 0);
  buf.writeInt32LE(width, 4);
  buf.writeInt32LE(height * 2, 8); // doubled height for XOR + AND masks
  buf.writeUInt16LE(1, 12); // planes
  buf.writeUInt16LE(32, 14); // 32 bpp BGRA
  buf.writeUInt32LE(0, 16); // BI_RGB
  buf.writeUInt32LE(xorSize + andSize, 20);
  buf.writeInt32LE(0, 24);
  buf.writeInt32LE(0, 28);
  buf.writeUInt32LE(0, 32);
  buf.writeUInt32LE(0, 36);

  // XOR bitmap: bottom-up BGRA
  let offset = headerSize;
  for (let y = height - 1; y >= 0; y--) {
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * 4;
      buf[offset++] = rgba[src + 2]; // B
      buf[offset++] = rgba[src + 1]; // G
      buf[offset++] = rgba[src];     // R
      buf[offset++] = rgba[src + 3]; // A
    }
  }

  // AND mask: bottom-up 1bpp (1 = transparent where alpha == 0)
  const andBase = headerSize + xorSize;
  for (let y = height - 1; y >= 0; y--) {
    const destRow = andBase + (height - 1 - y) * andRowStride;
    for (let x = 0; x < width; x++) {
      const a = rgba[(y * width + x) * 4 + 3];
      if (a === 0) {
        buf[destRow + (x >> 3)] |= (0x80 >> (x & 7));
      }
    }
  }

  return buf;
}

/**
 * Assemble a multi-resolution Windows .ico file.
 * entries: Array<{ size: number, data: Buffer }>
 */
function buildIco(entries) {
  const count = entries.length;
  const headerSize = 6;
  const dirEntrySize = 16;
  const dataOffsetStart = headerSize + count * dirEntrySize;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(count, 4);

  const dirBuffers = [];
  const dataBuffers = [];
  let currentOffset = dataOffsetStart;

  for (const entry of entries) {
    const dir = Buffer.alloc(dirEntrySize);
    dir[0] = entry.size >= 256 ? 0 : entry.size;
    dir[1] = entry.size >= 256 ? 0 : entry.size;
    dir[2] = 0; // color palette
    dir[3] = 0; // reserved
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bit count
    dir.writeUInt32LE(entry.data.length, 8);
    dir.writeUInt32LE(currentOffset, 12);

    dirBuffers.push(dir);
    dataBuffers.push(entry.data);
    currentOffset += entry.data.length;
  }

  return Buffer.concat([header, ...dirBuffers, ...dataBuffers]);
}

async function launchBrowser() {
  for (const opts of [{ channel: 'msedge' }, { channel: 'chrome' }, {}]) {
    try {
      return await chromium.launch(opts);
    } catch {
      // Try next available Chromium-based browser
    }
  }
  throw new Error('Could not launch Edge, Chrome, or Playwright Chromium to render SVG icons.');
}

async function main() {
  const svgText = await fs.readFile(svgPath, 'utf8');
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext({ deviceScaleFactor: 1 });
    const page = await context.newPage();

    const icoSizes = [16, 24, 32, 48, 64, 128, 256];
    const renderSizes = [...icoSizes, 512];
    const pngBySize = new Map();
    const rgbaBySize = new Map();

    for (const size of renderSizes) {
      await page.setViewportSize({ width: size, height: size });
      await page.setContent(`<!doctype html>
<html><head><style>
  html, body { margin: 0; padding: 0; width: ${size}px; height: ${size}px; background: transparent; overflow: hidden; }
  svg { display: block; width: ${size}px; height: ${size}px; }
</style></head><body>${svgText}</body></html>`);

      const png = await page.screenshot({ type: 'png', omitBackground: true });
      pngBySize.set(size, png);

      if (size <= 64) {
        // Extract exact RGBA pixels via canvas for classic 32-bit BGRA DIB ICO entries
        const b64 = png.toString('base64');
        const rgbaArray = await page.evaluate(async ({ dataUrl, s }) => {
          const img = new Image();
          img.src = dataUrl;
          await img.decode();
          const canvas = document.createElement('canvas');
          canvas.width = s;
          canvas.height = s;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, s, s);
          return Array.from(ctx.getImageData(0, 0, s, s).data);
        }, { dataUrl: `data:image/png;base64,${b64}`, s: size });
        rgbaBySize.set(size, Buffer.from(rgbaArray));
      }
    }

    const icoEntries = icoSizes.map(size => ({
      size,
      data: size <= 64
        ? encodeBmpDibEntry(rgbaBySize.get(size), size, size)
        : pngBySize.get(size),
    }));

    const icoBuf = buildIco(icoEntries);
    await fs.writeFile(outIco, icoBuf);
    await fs.writeFile(outPng512, pngBySize.get(512));
    await fs.writeFile(outExtPng, pngBySize.get(128));

    if (previewOut) {
      await fs.mkdir(path.dirname(previewOut), { recursive: true });
      const b64 = s => `data:image/png;base64,${pngBySize.get(s).toString('base64')}`;
      await page.setViewportSize({ width: 920, height: 520 });
      await page.setContent(`<!doctype html>
<html><head><style>
  body { margin: 0; font-family: "Segoe UI", "Microsoft YaHei UI", sans-serif; background: #eef1ec; color: #243832; }
  .grid { display: grid; grid-template-columns: 360px 1fr; gap: 20px; padding: 24px; height: 472px; box-sizing: border-box; }
  .hero { background: linear-gradient(145deg, #f8f7f2, #e5ebe3); border-radius: 16px; display: flex; flex-direction: column; align-items: center; justify-content: center; border: 1px solid #d5ddd2; }
  .hero img { width: 256px; height: 256px; }
  .hero span { margin-top: 14px; font-size: 14px; font-weight: 600; letter-spacing: 1px; }
  .right { display: flex; flex-direction: column; gap: 16px; }
  .panel { border-radius: 14px; padding: 16px 20px; border: 1px solid rgba(0,0,0,0.08); }
  .panel h3 { margin: 0 0 12px; font-size: 12px; font-weight: 600; opacity: 0.78; }
  .row { display: flex; align-items: flex-end; gap: 20px; }
  .cell { display: flex; flex-direction: column; align-items: center; gap: 6px; font-size: 11px; }
  .win-light { background: linear-gradient(135deg, #c6d7da, #d9e1d5); color: #1d2d29; }
  .win-dark { background: linear-gradient(135deg, #1b2422, #24322e); color: #e2ebe4; }
  .desktop-sim { display: flex; gap: 28px; align-items: center; }
  .shortcut { width: 92px; padding: 8px 4px; border-radius: 4px; background: rgba(173, 210, 232, 0.45); border: 1px solid rgba(110, 165, 200, 0.55); display: flex; flex-direction: column; align-items: center; text-align: center; }
  .shortcut img { width: 48px; height: 48px; }
  .shortcut span { margin-top: 6px; font-size: 12px; line-height: 1.3; color: #fff; text-shadow: 0 1px 2px rgba(0,0,0,0.85); }
  .taskbar { display: flex; align-items: center; gap: 10px; background: rgba(24,32,30,0.92); padding: 8px 14px; border-radius: 8px; color: #e8efe9; font-size: 12px; }
  .taskbar img { width: 24px; height: 24px; }
  .titlebar { display: flex; align-items: center; gap: 8px; background: #f6f5f1; border: 1px solid #d9ded6; padding: 6px 12px; border-radius: 6px; color: #263b36; font-size: 12px; }
  .titlebar img { width: 16px; height: 16px; }
</style></head><body>
  <div class="grid">
    <div class="hero">
      <img src="${b64(512)}" />
      <span>拾页 · Local Reader (512px)</span>
    </div>
    <div class="right">
      <div class="panel win-light">
        <h3>桌面快捷方式 &amp; 浅色壁纸预览</h3>
        <div class="desktop-sim">
          <div class="shortcut">
            <img src="${b64(48)}" />
            <span>启动拾页.cmd - 快捷方式</span>
          </div>
          <div class="row">
            <div class="cell"><img src="${b64(64)}" width="64" height="64"/>64px</div>
            <div class="cell"><img src="${b64(48)}" width="48" height="48"/>48px</div>
            <div class="cell"><img src="${b64(32)}" width="32" height="32"/>32px</div>
            <div class="cell"><img src="${b64(24)}" width="24" height="24"/>24px</div>
            <div class="cell"><img src="${b64(16)}" width="16" height="16"/>16px</div>
          </div>
        </div>
      </div>
      <div class="panel win-dark">
        <h3>深色桌面 &amp; 任务栏 / 标题栏预览</h3>
        <div class="row" style="align-items:center; justify-content:space-between;">
          <div class="row">
            <div class="cell"><img src="${b64(64)}" width="64" height="64"/>64px</div>
            <div class="cell"><img src="${b64(48)}" width="48" height="48"/>48px</div>
            <div class="cell"><img src="${b64(32)}" width="32" height="32"/>32px</div>
            <div class="cell"><img src="${b64(16)}" width="16" height="16"/>16px</div>
          </div>
          <div style="display:flex; flex-direction:column; gap:10px;">
            <div class="taskbar"><img src="${b64(24)}"/><span>拾页 · 本地阅读器 (24px 任务栏)</span></div>
            <div class="titlebar"><img src="${b64(16)}"/><span>拾页 · 本地阅读器 (16px 标题栏)</span></div>
          </div>
        </div>
      </div>
    </div>
  </div>
</body></html>`);
      await page.screenshot({ path: previewOut, type: 'png' });
    }

    console.log(`Generated:\n- ${outIco} (${icoBuf.length} bytes, sizes: ${icoSizes.join(',')})\n- ${outPng512} (${pngBySize.get(512).length} bytes)\n- ${outExtPng} (${pngBySize.get(128).length} bytes)`);
  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
