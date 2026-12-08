const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { resolveSource, ALLOWED } = require('../electron/import-source.cjs');

async function workspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-drop-'));
  await fs.writeFile(path.join(root, 'report.pdf'), '%PDF-1.4 test');
  await fs.writeFile(path.join(root, 'notes.md'), '# 标题');
  await fs.writeFile(path.join(root, 'long.markdown'), '# 标题');
  await fs.writeFile(path.join(root, 'sheet.txt'), 'x');
  await fs.mkdir(path.join(root, 'folder.pdf'));
  return root;
}

test('dropped pdf and markdown paths resolve to absolute files', async () => {
  const root = await workspace();
  for (const name of ['report.pdf', 'notes.md', 'long.markdown']) {
    const result = await resolveSource(path.join(root, name));
    assert.equal(result.source, path.join(root, name));
    assert.ok(result.size > 0);
    assert.ok(ALLOWED.includes(result.extension));
  }
});

test('other extensions are refused with the supported list', async () => {
  const root = await workspace();
  await assert.rejects(() => resolveSource(path.join(root, 'sheet.txt')), /只支持 PDF 与 Markdown/);
});

test('a path that no longer exists is reported instead of failing later', async () => {
  const root = await workspace();
  await assert.rejects(() => resolveSource(path.join(root, 'missing.pdf')), /找不到这个文件/);
});

test('a directory is not accepted even when it looks like a document', async () => {
  const root = await workspace();
  await assert.rejects(() => resolveSource(path.join(root, 'folder.pdf')), /不是文件/);
});

test('empty input never reaches the file system', async () => {
  await assert.rejects(() => resolveSource(''), /没有选择文件/);
  await assert.rejects(() => resolveSource('   '), /没有选择文件/);
  await assert.rejects(() => resolveSource(null), /没有选择文件/);
});
