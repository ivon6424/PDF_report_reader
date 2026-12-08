'use strict';
// Recursive folder size, used by the library statistics and the document
// information panel. Symbolic links are counted as their own size instead of
// being followed, so a stray link cannot make a measurement run away.

const fs = require('node:fs/promises');
const path = require('node:path');

async function folderSize(folder, { maxDepth = 6 } = {}) {
  let total = 0;
  async function walk(current, depth) {
    let entries;
    try { entries = await fs.readdir(current, { withFileTypes: true }); }
    catch { return; }
    for (const entry of entries) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (depth < maxDepth) await walk(target, depth + 1);
        continue;
      }
      try { total += (await fs.lstat(target)).size; }
      catch { /* A file removed mid-walk simply does not count. */ }
    }
  }
  await walk(folder, 0);
  return total;
}

module.exports = { folderSize };
