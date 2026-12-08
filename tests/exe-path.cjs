// Resolves the packaged executable used by the manual package tests.
//
// Old builds are pruned by scripts/cleanup-builds.ps1 (retention: 2 by default),
// so a test must never pin a version that may no longer exist. Set
// READER_TEST_EXE when a specific build genuinely matters.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function newestExe() {
  if (process.env.READER_TEST_EXE) return process.env.READER_TEST_EXE;
  const release = path.join(ROOT, 'release');
  if (!fs.existsSync(release)) throw new Error('release/ is missing. Run scripts\\package.ps1 first.');
  const versions = fs.readdirSync(release, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^v\d+(\.\d+)+$/.test(entry.name))
    .map(entry => ({ name: entry.name, parts: entry.name.slice(1).split('.').map(Number) }))
    .sort((a, b) => {
      const len = Math.max(a.parts.length, b.parts.length);
      for (let i = 0; i < len; i += 1) {
        const delta = (b.parts[i] || 0) - (a.parts[i] || 0);
        if (delta) return delta;
      }
      return 0;
    });
  for (const version of versions) {
    const exe = path.join(release, version.name, 'win-unpacked', 'Local Reader.exe');
    if (fs.existsSync(exe)) return exe;
  }
  throw new Error('No packaged build found under release/. Run scripts\\package.ps1 first.');
}

module.exports = { ROOT, newestExe };
