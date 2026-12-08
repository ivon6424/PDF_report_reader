const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Store, resolveInside, safeId } = require('../electron/store.cjs');

test('Unicode text and concurrent edits survive atomic persistence and recovery', async () => {
  const root = await fs.mkdtemp(path.join(path.resolve('tmp'), 'store-test-'));
  const store = new Store(root);
  await store.init();
  const base = { id: 'test-document', title: '中文测试', english: { type: 'doc', content: [] }, comments: [{ body: '保留备注' }], createdAt: new Date().toISOString(), pages: [] };
  await store.write(base);
  await Promise.all([store.write({ ...base, notes: 'first' }, { snapshot: true }), store.write({ ...base, notes: 'second' }, { snapshot: true })]);
  assert.equal((await store.read(base.id)).notes, 'second');
  assert.equal((await store.list())[0].title, '中文测试');
  assert.equal((await store.read(base.id)).comments[0].body, '保留备注');
  const versions = await store.versions(base.id);
  assert.equal(versions.length, 2);
  await store.restoreVersion(base.id, versions[0]);
  assert.equal((await store.read(base.id)).notes, 'first');
  await fs.writeFile(path.join(store.folder(base.id), 'document.json'), 'broken');
  assert.equal((await store.read(base.id)).title, '中文测试');
});
test('Document and resource path traversal is rejected', () => {
  assert.throws(() => safeId('../secrets'));
  assert.throws(() => resolveInside(path.resolve('data'), '../../outside'));
  assert.throws(() => resolveInside(path.resolve('data'), path.resolve('other')));
  assert.equal(resolveInside(path.resolve('data'), 'assets/page.png'), path.resolve('data/assets/page.png'));
});

test('page autosaves queued behind generation preserve the newly generated content', async () => {
  const store = new Store(await fs.mkdtemp(path.join(path.resolve('tmp'), 'store-patch-')));
  await store.init();
  const original = { id:'report',title:'Report',english:{type:'doc',content:[]},comments:[],notes:'Keep notes',readingPage:1,pages:[] };
  await store.write(original);
  const generated={...original,english:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Generated body'}]}]}};
  // Both arrive before either write finishes. The patch must read inside its queue.
  await Promise.all([
    store.write(generated,{snapshot:true}),
    store.update('report',doc=>({doc:{...doc,readingPage:8}}))
  ]);
  const saved=await store.read('report');
  assert.deepEqual(saved.english,generated.english);assert.equal(saved.readingPage,8);assert.equal(saved.notes,'Keep notes');
  await store.remove('report');
  await assert.rejects(store.update('report',doc=>({doc:{...doc,readingPage:9}})),/不存在|回收站/);
});
