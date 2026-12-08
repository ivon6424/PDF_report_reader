// A layout fingerprint decides *whether the model is asked*, never what enters
// the body. These tests pin the two properties that make that safe: the
// fingerprint ignores wording, and it only becomes authoritative after two
// independent acceptances.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { HeaderTemplates, signatureOf } = require('../electron/header-templates.cjs');

const ROOT = path.resolve(__dirname, '..');
const tempRoot = () => { const dir = path.join(ROOT, 'tmp', `ht-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`); fs.mkdirSync(dir, { recursive: true }); return dir; };

function page(units, height = 792) {
  return { page: 1, width: 612, height, units };
}
function unit(text, x, y = 37, size = 7.5) {
  return { id: text.slice(0, 4), text, bbox: [x, y, x + 120, y + 8], font: { size } };
}

test('the fingerprint ignores wording and keeps geometry', () => {
  const a = signatureOf(page([unit('Meera Chandan meera.chandan@jpmorgan.com', 45)]));
  const b = signatureOf(page([unit('Kunj J Padh kunj.padh@jpmchase.com', 45)]));
  assert.ok(a && b);
  assert.equal(a.signature, b.signature);
  const shifted = signatureOf(page([unit('Meera Chandan meera.chandan@jpmorgan.com', 180)]));
  assert.notEqual(a.signature, shifted.signature, 'a different column is a different layout');
});

test('pages without contact or issuer evidence are never remembered', () => {
  assert.equal(signatureOf(page([unit('Outlook: the payrolls report was a damp squib', 45)])), null);
  assert.equal(signatureOf(page([])), null);
});

test('a layout becomes authoritative only after two acceptances', async () => {
  const templates = new HeaderTemplates(tempRoot());
  const signature = signatureOf(page([unit('meera.chandan@jpmorgan.com', 45)])).signature;
  assert.equal(templates.confirmed(await templates.read(), signature), false);
  await templates.observe([signature], 'meera.chandan@jpmorgan.com');
  assert.equal(templates.confirmed(await templates.read(), signature), false, 'one hit is a coincidence');
  await templates.observe([signature]);
  assert.equal(templates.confirmed(await templates.read(), signature), true);
});

test('concurrent imports do not lose counts', async () => {
  const templates = new HeaderTemplates(tempRoot());
  const signature = signatureOf(page([unit('ksharma32@bofa.com', 45)])).signature;
  await Promise.all([templates.observe([signature]), templates.observe([signature]), templates.observe([signature])]);
  const store = await templates.read();
  assert.equal(store.signatures[signature].hits, 3);
});

test('a corrupt store is not silently overwritten with garbage', async () => {
  const root = tempRoot();
  fs.mkdirSync(path.join(root, 'application'), { recursive: true });
  fs.writeFileSync(path.join(root, 'application', 'header-templates.json'), '{"version":9,"signatures":[]}');
  const templates = new HeaderTemplates(root);
  const store = await templates.read();
  assert.deepEqual(store, { version: 1, signatures: {} });
});

test('the store is capped and keeps the most recent shapes', async () => {
  const templates = new HeaderTemplates(tempRoot());
  const many = Array.from({ length: 410 }, (_, i) => `sig-${i}`);
  await templates.observe(many);
  const store = await templates.read();
  assert.equal(Object.keys(store.signatures).length, 400);
});
