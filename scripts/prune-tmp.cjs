// Prunes stale test sandboxes under tmp/.
//
// Test runs create one isolated data root per case (tmp/<name>-<random>), so the
// folder count grows by tens on every `npm test` and nothing ever removes them.
// This runs as npm `posttest` and deletes entries older than the retention
// window, which keeps today's run inspectable while stopping the accumulation.
//
// Safety:
//   * only operates inside <project>/tmp, resolved and verified as a child path;
//   * never touches tmp/opt-* (hand-written diagnostics and their evidence);
//   * never touches release/, data/ or anything outside tmp;
//   * a dry run is default for manual use; --apply is passed by npm posttest.
//
// Usage: node scripts/prune-tmp.cjs [--hours=24] [--apply]
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const TMP = path.join(ROOT, 'tmp');
const args = new Map(process.argv.slice(2).map(arg => {
  const [key, value = 'true'] = arg.replace(/^--/, '').split('=');
  return [key, value];
}));
const hours = Number(args.get('hours') || 24);
const apply = args.get('apply') === 'true';

if (!Number.isFinite(hours) || hours <= 0) {
  console.error('Invalid --hours value.');
  process.exit(1);
}
if (!fs.existsSync(TMP)) process.exit(0);

const cutoff = Date.now() - hours * 60 * 60 * 1000;
const victims = [];
for (const entry of fs.readdirSync(TMP, { withFileTypes: true })) {
  // Only sandbox directories are pruned. Loose files in tmp are almost always
  // migration evidence or one-off diagnostic output, and they are small.
  if (!entry.isDirectory()) continue;
  if (entry.name.startsWith('opt-')) continue;
  const target = path.join(TMP, entry.name);
  // Belt and braces: the resolved path must stay inside tmp.
  if (path.relative(TMP, target).startsWith('..')) continue;
  let stat;
  try { stat = fs.statSync(target); } catch { continue; }
  if (stat.mtimeMs < cutoff) victims.push({ target, mtime: stat.mtimeMs });
}

if (!victims.length) {
  console.log(`tmp: nothing older than ${hours}h.`);
  process.exit(0);
}

if (!apply) {
  console.log(`tmp: ${victims.length} item(s) older than ${hours}h would be removed. Re-run with --apply.`);
  process.exit(0);
}

let removed = 0;
for (const victim of victims) {
  try {
    fs.rmSync(victim.target, { recursive: true, force: true, maxRetries: 3 });
    removed += 1;
  } catch (error) {
    console.warn(`tmp: could not remove ${path.basename(victim.target)} (${error.code || error.message})`);
  }
}
console.log(`tmp: removed ${removed} stale item(s) older than ${hours}h.`);
