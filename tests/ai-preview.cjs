const { _electron: electron } = require('playwright');
const path = require('node:path');
const fs = require('node:fs/promises');
const ROOT = path.resolve(__dirname, '..');
const { newestExe } = require('./exe-path.cjs');
(async () => {
  const data = path.join(ROOT, 'tmp', 'ai-preview-' + Date.now());
  const app = await electron.launch({ executablePath: newestExe(), args: ['--disable-gpu'], env: { ...process.env, READER_DATA_DIR: data }, timeout: 60000 });
  try {
    const page = await app.firstWindow({ timeout: 60000 });
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.show(); w.restore(); w.focus(); });
    await page.bringToFront();
    await page.waitForFunction(() => document.querySelector('.model-status')?.textContent?.includes('AI ·'), null, { timeout: 60000 });
    await page.getByRole('button', { name: '设置与备份', exact: true }).click();
    await page.getByLabel('处理方式', { exact: true }).selectOption('ai');
    await page.getByLabel('选择模型', { exact: true }).waitFor();
    await page.waitForTimeout(300);
    const output = path.join(ROOT, 'output', 'ai-settings.png');
    // Capture the actual desktop renderer. No key is entered or saved.
    const bytes = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
    await fs.writeFile(output, Buffer.from(bytes, 'base64'));
    console.log('Settings preview:', output);
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
