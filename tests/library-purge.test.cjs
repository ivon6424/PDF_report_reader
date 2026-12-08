const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Store } = require('../electron/store.cjs');

async function storeWith(ids) {
  const root = await fs.mkdtemp(path.join(path.resolve('tmp'), 'library-purge-'));
  const store = new Store(root);
  await store.init();
  for (const id of ids) {
    await store.write({ id, title: `文档 ${id}`, english: { type: 'doc', content: [] }, comments: [], createdAt: new Date().toISOString(), pages: [] });
  }
  return store;
}

test('purging deletes only what is already in the trash', async () => {
  const store = await storeWith(['doc-a']);
  await assert.rejects(() => store.purge('doc-a'), /回收站里没有这篇文档/);
  await store.remove('doc-a');
  assert.equal((await store.trashed()).length, 1);
  await store.purge('doc-a');
  assert.deepEqual(await store.trashed(), []);
  await assert.rejects(() => fs.access(store.trashFolder('doc-a')));
});

test('emptying the trash removes every restorable document', async () => {
  const store = await storeWith(['doc-a', 'doc-b']);
  await store.remove('doc-a');
  await store.remove('doc-b');
  assert.equal(await store.purgeAll(), 2);
  assert.deepEqual(await store.trashed(), []);
  assert.equal((await store.list()).length, 0);
});

test('an empty trash reports zero instead of failing', async () => {
  const store = await storeWith([]);
  assert.equal(await store.purgeAll(), 0);
});

test('the library summary carries the fields the new filters need', async () => {
  const store = await storeWith(['doc-a']);
  const [summary] = await store.list();
  assert.equal(summary.tables, 0);
  assert.equal(summary.characters, 0);
  assert.equal(summary.org, '');
  assert.equal(summary.docDate, '');
  assert.equal(summary.sourceSha256, '');
});
