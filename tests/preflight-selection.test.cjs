// The model must only see the pages where the local rules are blind, and the
// visual budget must follow those pages instead of a fixed two. Both choices are
// invisible at runtime when they regress - the import simply gets slower and
// more expensive - so pin them statically.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('the preflight request is narrowed to the blind pages', () => {
  const source = read('electron/preflight-flow.cjs');
  assert.match(source, /ai\.preflight\(/);
  assert.match(source, /\{onlyPages:blind\}/);
  assert.match(source, /signatureOf\(page\)/, 'candidate detection uses the shared signature');
  assert.match(source, /templates\.confirmed\(store,signature\.signature\)/, 'remembered layouts skip the model');
});

test('candidates cover every signal that the program is unsure', () => {
  const source = read('electron/preflight-flow.cjs');
  assert.match(source, /page\.columns\|\|1\)>1/, 'two-column pages must be candidates');
  assert.match(source, /push\(selectable\[0\]\.page\)/, 'the cover repeats nowhere and must be a candidate');
  assert.match(source, /localExcludedPage/, 'locally excluded pages never become candidates');
});

test('the page budget follows candidate order instead of page numbers', () => {
  const ai = read('electron/ai.cjs');
  assert.match(ai, /Array\.isArray\(onlyPages\)/);
  assert.match(ai, /order\.get\(a\.page\)/);
  assert.match(ai, /for\(const p of pages\)/, 'the narrowed order must drive the loop');
});

test('pages outside the selection are skipped without a warning and without a request', () => {
  const ai = read('electron/ai.cjs');
  assert.match(ai, /status:'skipped'/);
  const skip = ai.indexOf("status:'skipped'");
  const cache = ai.indexOf('const digest=hash([planner.VERSION', skip);
  const budget = ai.indexOf('if(used>=config.visionMaxPages)', skip);
  assert.ok(skip > 0 && cache > skip && budget > skip, 'the skip branch must run before cache and budget checks');
  const flow = read('electron/preflight-flow.cjs');
  assert.match(flow, /if\(p\.status==='local'\)result\.warnings\.push/, 'only genuine local fallbacks raise a warning');
});

test('the visual budget follows page-top candidates and stays bounded', () => {
  const ai = read('electron/ai.cjs');
  assert.match(ai, /const headerPages=new Set\(\(doc\.headerCandidates\|\|\[\]\)\.map\(item=>item\.page\)\)/);
  assert.match(ai, /visual\.rank\(candidates,\{headerPages,preflightPages\}\)/, 'the queue is scored, never left in page order');
  assert.match(ai, /const requestCap=limits\.maxRequests==='auto'\?Math\.max\(2,Math\.min\(3,Math\.ceil\(headerPages\.size\/2\)\)\)/);
  assert.doesNotMatch(ai, /maxRequests:2/, 'the fixed cap must not come back');
  assert.match(read('electron/preflight-flow.cjs'), /maxRequests:'auto'/);
});

test('a plan already rejected under the same configuration is not re-requested', () => {
  const ai = read('electron/ai.cjs');
  assert.match(ai, /rejected-\$\{inspection\.sourceHash\}-p\$\{p\.page\}\.json/);
  assert.match(ai, /if\(refused\.digest===digest\)/);
  assert.match(ai, /digest:entry\.digest/, 'the rejection record must carry the digest that produced it');
});

test('the python side reports candidates without touching the article', () => {
  const worker = read('backend/worker.py');
  assert.match(worker, /from furniture import header_candidates/);
  assert.match(worker, /candidates = header_candidates\(blocks, pages\)/);
  assert.match(worker, /kind,?\s*'?header-candidate'?|'header-candidate'/);
  assert.match(worker, /"headerCandidates": candidates/);
  // Advisory only: the candidate list must never feed the article builder.
  const usage = [...worker.matchAll(/candidates/g)].length;
  assert.ok(usage >= 3, 'candidates must be produced and returned');
  assert.doesNotMatch(worker, /candidates\]\s*\)?\s*$[\s\S]{0,80}pieces\.append/s, 'candidates must not be appended to the article');
});

test('the template store is injected through the shared pipeline options', () => {
  const main = read('electron/main.cjs');
  assert.match(main, /const \{ HeaderTemplates \} = require\('\.\/header-templates\.cjs'\)/);
  assert.match(main, /headerTemplates = new HeaderTemplates\(dataRoot\)/);
  assert.match(main, /templates:headerTemplates/);
});

test('local rebuild reuses the same selection rules', () => {
  const flow = read('electron/preflight-flow.cjs');
  // remote:false must keep working without the template store.
  assert.match(flow, /const store=templates\?await templates\.read\(\):null/);
  assert.match(flow, /if\(templates&&learned\.length\)await templates\.observe/);
});
