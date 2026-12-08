const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { LibraryFolders, MAX_NAME } = require('../electron/library-folders.cjs');

async function service() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-folders-'));
  return new LibraryFolders(root);
}

test('an empty library starts with no folders and no assignments', async () => {
  const folders = await service();
  assert.deepEqual(await folders.read(), { version: 1, folders: [], assignments: {} });
});

test('folders can be created, renamed and listed', async () => {
  const folders = await service();
  const first = await folders.apply({ action: 'create', name: '  投行研报  ' });
  assert.equal(first.folders.length, 1);
  assert.equal(first.folders[0].name, '投行研报');
  const id = first.folders[0].id;
  const renamed = await folders.apply({ action: 'rename', id, name: '宏观' });
  assert.equal(renamed.folders[0].name, '宏观');
  assert.deepEqual((await folders.read()).folders.map(item => item.name), ['宏观']);
});

test('duplicate names are refused regardless of case', async () => {
  const folders = await service();
  await folders.apply({ action: 'create', name: 'Reports' });
  await assert.rejects(() => folders.apply({ action: 'create', name: 'reports' }), /同名/);
});

test('names are trimmed, bounded and never empty', async () => {
  const folders = await service();
  await assert.rejects(() => folders.apply({ action: 'create', name: '   ' }), /请填写/);
  await assert.rejects(() => folders.apply({ action: 'create', name: 'x'.repeat(MAX_NAME + 1) }), /不能超过/);
  await assert.rejects(() => folders.apply({ action: 'create', name: 'a\u0001b' }), /不支持的字符/);
});

test('assigning moves a document in and out of a folder', async () => {
  const folders = await service();
  const state = await folders.apply({ action: 'create', name: '研报' });
  const id = state.folders[0].id;
  const assigned = await folders.apply({ action: 'assign', documentId: 'doc-1', folderId: id });
  assert.equal(assigned.assignments['doc-1'], id);
  const cleared = await folders.apply({ action: 'assign', documentId: 'doc-1', folderId: null });
  assert.equal(cleared.assignments['doc-1'], undefined);
});

test('assigning to a folder that does not exist is refused', async () => {
  const folders = await service();
  await assert.rejects(() => folders.apply({ action: 'assign', documentId: 'doc-1', folderId: 'missing' }), /找不到这个文件夹/);
});

test('deleting a folder returns its documents to the uncategorised list', async () => {
  const folders = await service();
  const state = await folders.apply({ action: 'create', name: '研报' });
  const id = state.folders[0].id;
  await folders.apply({ action: 'assign', documentId: 'doc-1', folderId: id });
  await folders.apply({ action: 'assign', documentId: 'doc-2', folderId: id });
  const after = await folders.apply({ action: 'delete', id });
  assert.equal(after.folders.length, 0);
  assert.deepEqual(after.assignments, {});
});

test('a stale assignment pointing at a missing folder is ignored when read', async () => {
  const folders = await service();
  await folders.write({ version: 1, folders: [], assignments: { 'doc-1': 'gone' } });
  assert.deepEqual((await folders.read()).assignments, {});
});

test('a corrupt file is reported instead of silently resetting', async () => {
  const folders = await service();
  await fs.writeFile(folders.file, '{not json');
  await assert.rejects(() => folders.read(), /已损坏/);
});

test('unknown actions are rejected', async () => {
  const folders = await service();
  await assert.rejects(() => folders.apply({ action: 'explode' }), /无法识别/);
});
