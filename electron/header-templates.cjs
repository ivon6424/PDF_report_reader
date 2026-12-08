const fs = require('node:fs/promises');
const path = require('node:path');

// A layout fingerprint for the top band of a page: how many lines, their size,
// where they start, and whether they carry contact details. Two reports of the
// same series share it even when every word differs, so it identifies a layout
// without matching file names, banks or values (design rule 5).
//
// Only after the same fingerprint was accepted twice does it stop sending pages
// to the model. One acceptance can be a coincidence; two makes the shape
// repeatable. Nothing here changes the article: the templates decide *whether
// to ask the model*, not what goes into the body.
const EMAIL = /[\w.+-]+@[\w-]+\.[A-Za-z]{2,}/i;
const PHONE = /\(\s*\d{2,4}\s*\)\s*\d{3,4}[-\s]\d{4}|\b\d{2,4}[-\s]\d{3,4}[-\s]\d{4}\b/;
const ORG = /\b(?:plc|LLC|L\.L\.C\.?|N\.A\.?|Branch|Securities|Limited|Ltd\.?|Inc\.?|S\.A\.?|GmbH|Co\.)\b/;
const TOP_RATIO = 0.13;
const CONFIRM_HITS = 2;

function squash(text) { return String(text || '').replace(/\s+/g, ' ').trim(); }

function bandOf(page) {
  const height = page.height || 792;
  return (page.units || []).filter(u => u.bbox && u.bbox[1] <= height * TOP_RATIO);
}

// Returns {signature, contact} or null when the top band carries no contact
// details. Issuer lines alone are deliberately not enough: the repeated-line
// rules already handle standard headers, and every page of a bank report has
// one. Only contact blocks mark the pages those rules go blind on.
function signatureOf(page) {
  const band = bandOf(page);
  if (!band.length) return null;
  const contact = band.some(u => EMAIL.test(u.text || '') || PHONE.test(u.text || ''));
  const issuerCount = band.filter(u => ORG.test(u.text || '') && (u.text || '').split(/\s+/).length <= 10).length;
  if (!contact) return null;
  const sizes = band.map(u => (u.font && u.font.size) || 0).filter(Boolean).sort((a, b) => a - b);
  const xs = [...new Set(band.map(u => Math.round((u.bbox[0] || 0) / 6) * 6))].sort((a, b) => a - b);
  const rows = band.length;
  const size = sizes.length ? sizes[Math.floor(sizes.length / 2)] : 0;
  return {
    signature: [rows, size.toFixed(1), xs.join(','), contact ? 1 : 0, issuerCount].join('|'),
    contact,
    rows,
    issuerCount,
  };
}

// Pages whose top band repeats across the document are the ones the local
// repeated-line rules already handle. Only the rare shapes - a cover, a header
// with extra author slots or an issuer line - reach the model.
const REPEAT_THRESHOLD = 3;
function selectBlindPages(inspection) {
  const pages = (inspection && inspection.pages) || [];
  const counts = new Map();
  const shapes = new Map();
  for (const page of pages) {
    if (page.localExcludedPage) continue;
    const shape = signatureOf(page);
    if (!shape) continue;
    shapes.set(page.page, shape);
    counts.set(shape.signature, (counts.get(shape.signature) || 0) + 1);
  }
  const selected = new Set();
  for (const [page, shape] of shapes) if ((counts.get(shape.signature) || 0) < REPEAT_THRESHOLD) selected.add(page);
  // The cover never repeats, and its top band often carries no contact line.
  if (pages.length) selected.add(pages[0].page);
  return selected;
}

class HeaderTemplates {
  constructor(root) { this.file = path.join(root, 'application', 'header-templates.json'); this.writes = Promise.resolve(); }
  async read() {
    try {
      const value = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (value && typeof value.signatures === 'object' && value.version === 1) return value;
    } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    return { version: 1, signatures: {} };
  }
  // hits >= CONFIRM_HITS means the shape was independently accepted twice.
  confirmed(store, signature) {
    const entry = store?.signatures?.[signature];
    return !!entry && (entry.hits || 0) >= CONFIRM_HITS;
  }
  // Serialised so two concurrent imports cannot overwrite each other's counts.
  observe(signatures, sample) {
    const list = [...new Set((signatures || []).filter(Boolean))];
    if (!list.length) return this.writes;
    this.writes = this.writes.catch(() => {}).then(async () => {
      const store = await this.read();
      const at = new Date().toISOString();
      for (const signature of list) {
        const entry = store.signatures[signature] || { hits: 0, createdAt: at };
        entry.hits += 1;
        entry.lastSeen = at;
        if (sample && !entry.sample) entry.sample = String(sample).slice(0, 120);
        store.signatures[signature] = entry;
      }
      const keys = Object.keys(store.signatures).sort((a, b) => (store.signatures[b].lastSeen || '').localeCompare(store.signatures[a].lastSeen || ''));
      store.signatures = Object.fromEntries(keys.slice(0, 400).map(key => [key, store.signatures[key]]));
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const temp = this.file + '.tmp';
      await fs.writeFile(temp, JSON.stringify(store, null, 1), 'utf8');
      await fs.rename(temp, this.file);
    });
    return this.writes;
  }
}

module.exports = { HeaderTemplates, signatureOf, selectBlindPages, bandOf, CONFIRM_HITS, REPEAT_THRESHOLD, TOP_RATIO };
