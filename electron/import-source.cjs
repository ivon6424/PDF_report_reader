'use strict';
// Validation for files dropped onto the window. The dialog path is trusted by
// construction; a dropped path arrives from the renderer, so it is re-checked
// here before anything is copied or parsed.

const fs = require('node:fs/promises');
const path = require('node:path');

const ALLOWED = ['.pdf', '.md', '.markdown'];

async function resolveSource(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('没有选择文件。');
  const source = path.resolve(value.trim());
  const extension = path.extname(source).toLowerCase();
  if (!ALLOWED.includes(extension)) throw new Error('只支持 PDF 与 Markdown 文件。');
  let stat;
  try { stat = await fs.stat(source); }
  catch { throw new Error('找不到这个文件，可能已被移动或删除。'); }
  if (!stat.isFile()) throw new Error('拖入的内容不是文件。');
  return { source, extension, size: stat.size };
}

module.exports = { ALLOWED, resolveSource };
