const { test } = require('node:test');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), Module = require('node:module');
test('all desktop runtime modules parse, including the Electron-only startup entry', () => {
  const folder = path.join(__dirname, '../electron');
  for (const name of fs.readdirSync(folder).filter(name => name.endsWith('.cjs'))) {
    const file = path.join(folder, name);
    new vm.Script(Module.wrap(fs.readFileSync(file, 'utf8')), { filename: file });
  }
});
