// Current packaged translation regression, including the v0.5.8 cosmetic tiers.
const path = require('node:path');
process.env.READER_TEST_EXE = path.resolve(__dirname, `../release/v${require('../package.json').version}/win-unpacked/Local Reader.exe`);
require('./translation-e2e.cjs');
