const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { LibraryMeta, cleanTags, MAX_TAGS } = require('../electron/library-meta.cjs');

async function meta() {
  const root = await fs.mkdtemp(path.join(path.resolve('tmp'), 'library-meta-'));
  return new LibraryMeta(root);
}

test('tags round-trip and are stored outside the document', async () => {
  const store = await meta();
  await store.setTags('doc-1', ['宏观', '利率']);
  assert.deepEqual((await store.read()).tags['doc-1'], ['宏观', '利率']);
  await store.setTags('doc-1', []);
  assert.equal((await store.read()).tags['doc-1'], undefined);
});

test('tags are de-duplicated case-insensitively and trimmed', () => {
  assert.deepEqual(cleanTags(['  Yield ', 'yield', 'BP']), ['Yield', 'BP']);
});

test('empty, over-long and too many tags are rejected', () => {
  assert.throws(() => cleanTags(['  ']), /标签不能为空/);
  assert.throws(() => cleanTags(['x'.repeat(21)]), /20 个字符/);
  assert.throws(() => cleanTags(Array.from({ length: MAX_TAGS + 1 }, (_, index) => `t${index}`)), /最多 8 个标签/);
  assert.throws(() => cleanTags('宏观'), /必须是数组/);
});

test('a visit timestamp is recorded without touching the document', async () => {
  const store = await meta();
  await store.touch('doc-1');
  const state = await store.read();
  assert.ok(!Number.isNaN(new Date(state.visits['doc-1']).getTime()));
});

test('file hashes are validated and can be forgotten', async () => {
  const store = await meta();
  const sha256 = 'a'.repeat(64);
  await store.setHash('doc-1', { sha256, size: 12, mtime: '2026-01-01T00:00:00.000Z' });
  assert.equal((await store.read()).hashes['doc-1'].sha256, sha256);
  await assert.rejects(() => store.setHash('doc-1', { sha256: 'not-a-hash' }), /文件指纹无效/);
  await store.forget('doc-1');
  const state = await store.read();
  assert.equal(state.hashes['doc-1'], undefined);
  assert.equal(state.tags['doc-1'], undefined);
  assert.equal(state.visits['doc-1'], undefined);
});

test('pruning drops entries for documents that no longer exist', async () => {
  const store = await meta();
  await store.setTags('keep', ['a']);
  await store.setTags('drop', ['b']);
  await store.touch('drop');
  await store.prune(['keep']);
  const state = await store.read();
  assert.deepEqual(state.tags['keep'], ['a']);
  assert.equal(state.tags.drop, undefined);
  assert.equal(state.visits.drop, undefined);
});

test('a corrupt metadata file is reported instead of silently reset', async () => {
  const store = await meta();
  await store.setTags('doc-1', ['宏观']);
  await fs.writeFile(store.file, '{not json', 'utf8');
  await assert.rejects(() => store.read(), /已损坏/);
});

test('concurrent writes do not lose each other', async () => {
  const store = await meta();
  await Promise.all([
    store.setTags('doc-1', ['宏观']),
    store.touch('doc-1'),
    store.setHash('doc-2', { sha256: 'b'.repeat(64), size: 1, mtime: '2026-01-01T00:00:00.000Z' }),
  ]);
  const state = await store.read();
  assert.deepEqual(state.tags['doc-1'], ['宏观']);
  assert.ok(state.visits['doc-1']);
  assert.equal(state.hashes['doc-2'].sha256, 'b'.repeat(64));
});
