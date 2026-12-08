const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const http = require('node:http');
const ROOT = path.resolve(__dirname, '..');
const DATA = path.join(ROOT, 'tmp', 'ai-e2e', 'data-' + Date.now());
const packaged = process.env.READER_TEST_EXE;
const errors = [], calls = [];
let app, page, behavior = 'valid', server;
function envelope(value, finish = 'stop') { return { model: 'mock-compatible-model', choices: [{ finish_reason: finish, message: { content: typeof value === 'string' ? value : JSON.stringify(value) } }], usage: { prompt_tokens: 100, completion_tokens: 50 } }; }
async function start() {
  app = await electron.launch({ executablePath: packaged || require('electron'), args: packaged ? ['--disable-gpu'] : [ROOT, '--disable-gpu'], env: { ...process.env, READER_DATA_DIR: DATA }, timeout: 60000 });
  page = await app.firstWindow({ timeout: 60000 });
  page.on('pageerror', e => errors.push(e.message));
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.show(); w.focus(); });
  await page.bringToFront();
  await page.waitForFunction(() => /已就绪|AI ·/.test(document.querySelector('.model-status')?.textContent || ''), null, { timeout: 60000 });
}
async function idle() { await page.waitForFunction(() => !document.querySelector('.progress-banner'), { timeout: 120000 }); await page.evaluate(() => window.readerFlush()); }
async function main() {
  await fs.mkdir(DATA, { recursive: true });
  server = http.createServer(async (request, response) => {
    let raw = ''; for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw); calls.push({ body, url: request.url, authorized: request.headers.authorization === 'Bearer fake-desktop-test-key' });
    if (behavior === 'hold') return;
    if (behavior === 'unauthorized') { response.writeHead(401); response.end('secret fake-desktop-test-key'); return; }
    const items = JSON.parse(body.messages[1].content);
    let result;
    if (body.messages[0].content.includes('Classify the reading role')) result = {items:items.map(i=>({id:i.id,role:'body',confidence:'high',reason:'Retain QA content'}))};
    else if (body.messages[0].content.includes('groups')) {
      const groups = items.map(u => ({ ids: [u.id], kind: u.fixed ? 'keep' : u.level ? 'heading' : 'paragraph', ...(u.level ? { level: u.level } : {}) }));
      for (let i = 0; i + 1 < items.length; i++) {
        if (items[i].text === 'The sentence is' && items[i+1].text === 'continued without a new paragraph.') {
          groups.splice(i, 2, { ids: [items[i].id, items[i+1].id], kind: 'paragraph' }); break;
        }
      }
      if (behavior === 'omit') groups.pop();
      result = { groups: groups.map(group => ({ ...group, level: group.level ?? null, unwrap: group.unwrap ?? false })), issues: [] };
    } else if (Array.isArray(items)) result = { items: items.map(item => ({ id: item.id, spans: item.spans.map(span => body.messages[0].content.includes('input ids and spans unchanged') ? span : '中文译文：' + (behavior === 'bad-term' ? span : span.replace(/\brevenue\b/ig, '收入')).replace(behavior === 'bad-number' ? /12%/g : /NEVER_MATCH_SENTINEL/g, '13%')) })) };
    else result = 'OK';
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(envelope(result)));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1';
  await start();
  assert.equal((await page.evaluate(() => window.reader.aiSettings())).enabled, true, 'New workspaces default to AI import');
  await app.evaluate(({ dialog }, fixture) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] }); }, path.join(ROOT, 'tmp', 'tests', 'fixture.pdf'));
  await page.getByRole('button', { name: '导入第一份文档', exact: true }).click();
  await page.getByLabel('API 密钥', { exact: true }).waitFor();
  assert.equal((await page.evaluate(() => window.reader.list())).length, 0, 'Missing API key must block extraction/import and open settings');
  assert.equal(calls.length, 0);
  await page.getByRole('button', { name: '关闭提示', exact: true }).click().catch(() => {});

  await page.getByLabel('处理方式', { exact: true }).selectOption('ai');
  await page.getByLabel('选择模型', { exact: true }).selectOption('deepseek-v4-pro');
  assert.equal(await page.getByLabel('选择模型', { exact: true }).inputValue(), 'deepseek-v4-pro');
  await page.getByLabel('选择模型', { exact: true }).selectOption('deepseek-flash');
  assert.equal(calls.length, 0, 'Changing model selection alone must not call API');
  await page.getByLabel('思考强度', { exact: true }).selectOption('high');
  assert.equal(await page.getByLabel('输出长度上限', { exact: true }).inputValue(), '32768');
  assert.deepEqual(await page.getByLabel('思考强度', { exact: true }).locator('option').evaluateAll(nodes => nodes.map(n => n.value)), ['none', 'low', 'high', 'max']);
  assert.equal(calls.length, 0);
  await page.getByLabel('AI 服务商', { exact: true }).selectOption('custom');
  await page.getByLabel('API 地址', { exact: true }).fill(endpoint);
  await page.getByLabel('模型名称', { exact: true }).fill('test-model');
  await page.getByLabel('思考强度', { exact: true }).selectOption('high');
  await page.getByLabel('输出长度上限', { exact: true }).fill('32768');
  await page.getByLabel('请求等待时间', { exact: true }).fill('300');
  await page.getByLabel('整理补充要求', { exact: true }).fill('保留来源行');
  await page.getByLabel('翻译补充要求', { exact: true }).fill('使用严谨的研究语气');
  await page.getByLabel('术语表', { exact: true }).fill('Revenue = 收入');
  await page.getByLabel('正文行距', { exact: true }).fill('2.1');
  await page.getByLabel('段间距', { exact: true }).fill('0.8');
  await page.getByLabel('API 密钥', { exact: true }).fill('fake-desktop-test-key');
  await page.getByRole('button', { name: '保存并测试连接', exact: true }).click();
  await page.getByText('连接成功', { exact: false }).waitFor({ timeout: 60000 });
  assert.equal(await page.getByLabel('API 密钥', { exact: true }).inputValue(), '');
  assert.equal(calls[0].body.reasoning_effort, 'high'); assert.equal(calls[0].body.max_tokens, 32768);
  const config = await page.evaluate(() => window.reader.aiSettings());
  assert.equal(config.reasoningEffort, 'high'); assert.equal(config.maxTokens, 32768); assert.equal(config.timeoutSeconds, 300);
  assert.equal(config.strictValidation, true); assert.equal(config.glossary, 'Revenue = 收入'); assert.equal(config.lineHeight, 2.1);
  assert.equal(config.keyConfigured, true); assert.equal(config.apiKey, undefined); assert.equal(config.encryptedKey, undefined);
  const diskSettings = await fs.readFile(path.join(DATA, 'application', 'ai-settings.json'), 'utf8');
  assert.doesNotMatch(diskSettings, /fake-desktop-test-key/);
  await page.getByLabel('翻译补充要求', { exact: true }).scrollIntoViewIfNeeded();
  await page.waitForTimeout(250);
  const settingsCapture = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
  await fs.writeFile(path.join(ROOT, 'output', 'format-settings-v035.png'), Buffer.from(settingsCapture, 'base64'));
  if (process.env.READER_SKIP_SCREENSHOTS !== '1') await page.screenshot({ path: path.join(ROOT, 'output', 'ai-settings.png') }).catch(() => {});
  await page.getByRole('button', { name: '关闭设置', exact: true }).click();
  await app.evaluate(({ dialog }, fixture) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] }); }, path.join(ROOT, 'tmp', 'tests', 'fixture.pdf'));
  await page.getByRole('button', { name: '导入第一份文档', exact: true }).click();
  await page.locator('.reader-prose table').waitFor({ timeout: 120000 });
  await idle();
  let doc = await page.evaluate(async () => window.reader.open((await window.reader.list())[0].id));
  assert.ok(doc.aiOrganization, 'PDF import must invoke AI organization automatically');
  assert.equal(doc.aiOrganization.model, 'mock-compatible-model');
  const originalImages = JSON.stringify(doc.english).match(/reader:\/\/document\/[^"]+\.png/g) || [];
  assert.ok(originalImages.length);
  assert.doesNotMatch(JSON.stringify(doc.english), /assets\/page-/);
  // Use actual editor controls for formatting and a note.
  await page.locator('[data-language="english"] .reader-prose > p').filter({hasText:'The company reported revenue growth of 12% in 2025.'}).click({ clickCount: 3 });
  await page.waitForFunction(() => window.getSelection()?.toString().includes('12%'));
  await page.waitForTimeout(150);
  await page.getByRole('button', { name: '阅读模式', exact: true }).click();
  await page.getByRole('button', { name: '加粗 Ctrl+B' }).click();
  await page.getByRole('button', { name: '高亮标注', exact: true }).click();
  await page.getByRole('button', { name: '添加备注', exact: true }).first().click();
  await page.getByLabel('备注内容', { exact: true }).fill('AI 测试备注，必须保留');
  await page.getByRole('button', { name: '保存备注', exact: true }).click();
  await page.evaluate(() => window.readerFlush());
  await page.evaluate(async () => {
    const doc = await window.reader.open((await window.reader.list())[0].id);
    doc.english.content.push({ type: 'paragraph', attrs: { page: 3, blockId: 'wrap-a' }, content: [{ type: 'text', text: 'The sentence is' }] },
      { type: 'paragraph', attrs: { page: 3, blockId: 'wrap-b' }, content: [{ type: 'text', text: 'continued without a new paragraph.', marks: [{ type: 'bold' }] }] });
    await window.reader.save({ id: doc.id, english: doc.english });
  });
  await page.locator('.document-more').evaluate(el=>{el.open=true;});
  await page.getByRole('button', { name: 'AI 整理', exact: true }).click(); await idle();
  doc = await page.evaluate(async () => window.reader.open((await window.reader.list())[0].id));
  assert.match(JSON.stringify(doc.english), /annotation/); assert.match(JSON.stringify(doc.english), /highlight/);
  assert.equal(doc.comments.length, 1);
  const merged = doc.english.content.find(n => n.attrs?.blockId === 'wrap-a');
  assert.equal(merged.content.map(n => n.text || '').join(''), 'The sentence is continued without a new paragraph.');
  assert.equal(merged.content.at(-1).marks[0].type, 'bold');
  assert.deepEqual(merged.attrs.sourceIds, ['wrap-a', 'wrap-b']);
  assert.match(await page.locator('.reader-prose').innerText(), /The sentence is continued without a new paragraph/);
  await page.locator('.document-more').evaluate(el=>{el.open=true;});
  await page.getByRole('button', { name: '翻译为中文', exact: true }).click();
  await page.locator('[data-language="chinese"] .reader-prose').waitFor({ timeout: 120000 }); await idle();
  doc = await page.evaluate(async () => window.reader.open((await window.reader.list())[0].id));
  assert.equal(doc.translation.model, 'mock-compatible-model'); assert.equal(doc.chineseStale, false);
  assert.equal(doc.translation.validation.mode, 'strict'); assert.equal(doc.translation.validation.glossaryEntries, 1);
  assert.equal(await page.locator('.reader-prose').first().evaluate(node => { const style = getComputedStyle(node); return Math.round(parseFloat(style.lineHeight) / parseFloat(style.fontSize) * 1000) / 1000; }), 2.1);
  assert.ok(calls.some(c => c.body.messages[0].content.includes('保留来源行')));
  assert.ok(calls.some(c => c.body.messages[0].content.includes('使用严谨的研究语气') && c.body.messages[0].content.includes('收入')));
  assert.match(JSON.stringify(doc.chinese), /中文译文/); assert.match(JSON.stringify(doc.chinese), /highlight/);
  assert.doesNotMatch(JSON.stringify(doc.chinese), /"type":"annotation"/);
  assert.match(JSON.stringify(doc.english), /annotation/); assert.equal(doc.comments.length, 1);
  assert.deepEqual(JSON.stringify(doc.chinese).match(/reader:\/\/document\/[^"]+\.png/g), originalImages);
  assert.ok(calls.every(c => c.authorized && c.url === '/v1/chat/completions'));
  assert.ok(calls.every(c => !JSON.stringify(c.body).includes('AI 测试备注')));
  const id = doc.id, before = JSON.stringify(doc.english), chineseBefore = JSON.stringify(doc.chinese);
  behavior = 'omit';
  const rejected = await page.evaluate(async id => { try { await window.reader.organize(id); return ''; } catch (e) { return e.message; } }, id);
  assert.match(rejected, /遗漏/);
  assert.equal(JSON.stringify((await page.evaluate(id => window.reader.open(id), id)).english), before);
  const beforeCachedRetry = calls.length;
  const cachedRetry = await page.evaluate(id => window.reader.translate(id), id);
  assert.equal(calls.length, beforeCachedRetry);
  assert.equal(cachedRetry.translation.requests, 0);
  const cacheFolder = path.join(DATA, 'application', 'translation-cache');
  assert.ok(cacheFolder.startsWith(path.join(ROOT, 'tmp') + path.sep));
  await fs.rm(cacheFolder, { recursive: true, force: true });
  behavior = 'unauthorized';
  const unauthorized = await page.evaluate(async id => { try { await window.reader.translate(id); return ''; } catch (e) { return e.message; } }, id);
  assert.match(unauthorized, /401/); assert.doesNotMatch(unauthorized, /fake-desktop/);
  assert.equal(JSON.stringify((await page.evaluate(id => window.reader.open(id), id)).chinese), chineseBefore);

  for (const [failure, pattern] of [['bad-number', '校验失败'], ['bad-term', '指定术语']]) {
    behavior = failure;
    await page.evaluate(async ({ config, failure }) => window.reader.saveAiSettings({ ...config, translationInstructions: config.translationInstructions + failure }), { config, failure });
    const failureMessage = await page.evaluate(async id => { try { await window.reader.translate(id); return ''; } catch (e) { return e.message; } }, id);
    assert.match(failureMessage, new RegExp(pattern));
    const preserved = await page.evaluate(id => window.reader.open(id), id);
    assert.equal(JSON.stringify(preserved.chinese), chineseBefore); assert.equal(JSON.stringify(preserved.english), before);
  }
  behavior = 'valid'; await page.evaluate(config => window.reader.saveAiSettings(config), config);
  behavior = 'hold';
  const cancellation = page.evaluate(async id => { try { await window.reader.organize(id); return ''; } catch (e) { return e.message; } }, id);
  await page.waitForTimeout(250); await page.evaluate(() => window.reader.cancelAi());
  assert.match(await cancellation, /取消/);
  assert.equal(JSON.stringify((await page.evaluate(id => window.reader.open(id), id)).english), before);
  behavior = 'valid';
  console.log('AI import, editing, translation, rejection and cancellation passed');
  await app.close(); await start();
  const reopenedSettings = await page.evaluate(() => window.reader.aiSettings());
  assert.equal(reopenedSettings.glossary, 'Revenue = 收入'); assert.equal(reopenedSettings.lineHeight, 2.1); assert.equal(reopenedSettings.paragraphSpacing, 0.8);
  assert.equal(reopenedSettings.keyConfigured, true); assert.equal(reopenedSettings.reasoningEffort, 'high'); assert.equal(reopenedSettings.timeoutSeconds, 300);
  await page.locator('.document-item').first().click();
  await page.locator('.reader-prose').waitFor();
  assert.equal(await page.locator('.reader-prose .annotation').count(), 1);
  assert.ok((await page.evaluate(id => window.reader.open(id), id)).chinese);
  await page.getByRole('button', { name: '设置与备份', exact: true }).click();
  await page.getByRole('button', { name: '保存并测试连接', exact: true }).click();
  await page.getByText('连接成功', { exact: false }).waitFor();
  // Export retains GFM table and graph assets; contains no key.
  await page.getByRole('button', { name: '关闭设置', exact: true }).click();
  const exportRoot = path.join(DATA, 'exports'); await fs.mkdir(exportRoot);
  await app.evaluate(({ dialog }, dir) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] }); }, exportRoot);
  await page.getByRole('button', { name: '导出', exact: true }).click(); await idle();
  const exportDir = path.join(exportRoot, (await fs.readdir(exportRoot))[0]);
  const markdown = await fs.readFile(path.join(exportDir, 'fixture.md'), 'utf8');
  assert.match(markdown, /\| Quarter \| Revenue \| Margin \|/);
  assert.match(markdown, /AI 测试备注/);
  assert.doesNotMatch(markdown, /fake-desktop-test-key|page-\d+\.png/);
  const quality = JSON.parse(await fs.readFile(path.join(exportDir, 'quality.json'), 'utf8'));
  assert.ok(quality.aiOrganization); assert.equal(quality.translation.model, 'mock-compatible-model');
  assert.equal(quality.translation.validation.version, 'format-policy-v1'); assert.equal(quality.translation.validation.status, 'passed-automatic-checks');
  await page.getByRole('button', { name: '设置与备份', exact: true }).click();
  await page.getByLabel('输出约束', { exact: true }).selectOption('schema');
  await page.getByRole('button', { name: '保存并测试连接', exact: true }).click();
  await page.getByText('已验证严格结构化输出', { exact: false }).waitFor();
  assert.equal(calls.at(-1).body.response_format.type, 'json_schema');
  await page.getByRole('button', { name: '关闭设置', exact: true }).click();
  const schemaDoc = await page.evaluate(id => window.reader.translate(id), id);
  assert.equal(schemaDoc.translation.validation.structuredOutput, 'schema');
  assert.ok(calls.slice(-schemaDoc.translation.requests).every(call => call.body.response_format.type === 'json_schema'));

  // Test the actual Markdown module with the renderer DOM.
  const markdownBundle = require('esbuild').buildSync({ entryPoints: [path.join(ROOT, 'src/markdown.ts')], bundle: true, format: 'iife', globalName: 'ReaderMarkdownTest', platform: 'browser', write: false }).outputFiles[0].text;
  await page.evaluate(source => { eval(source + '\n globalThis.readerMarkdownTests = ReaderMarkdownTest;'); }, markdownBundle);
  const markdownChecks = await page.evaluate(() => {
    const module = window.readerMarkdownTests, doc = { comments: [{ id: 'note' }] };
    const safe = module.markdownHtml('[Source](https://example.com/Case)\n\n[bad](javascript:alert(1))');
    const merged = module.contentMarkdown('<table><tbody><tr><th colspan="2">Group</th></tr><tr><td><span data-note-id="note"><strong>12%</strong></span></td><td>USD 5 million</td></tr></tbody></table>', doc);
    const regular = module.contentMarkdown('<table><tbody><tr><th>Name</th><th>Value</th></tr><tr><td>A | B</td><td>12%</td></tr></tbody></table>', doc);
    const noHeader = module.contentMarkdown('<table><tbody><tr><td>A</td><td>12%</td></tr></tbody></table>', doc);
    return { safe, merged, regular, noHeader };
  });
  assert.match(markdownChecks.safe, /href="https:\/\/example.com\/Case"/); assert.doesNotMatch(markdownChecks.safe, /href="javascript:/);
  assert.match(markdownChecks.merged, /colspan="2"/); assert.match(markdownChecks.merged, /<strong>12%<\/strong>/); assert.match(markdownChecks.merged, /\[备注 1\]/);
  assert.match(markdownChecks.regular, /\| Name \| Value \|/); assert.match(markdownChecks.regular, /A \\\| B/); assert.match(markdownChecks.noHeader, /<table>/);
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(DATA, 'verification.json'), JSON.stringify({ status: 'pass', packaged: !!packaged, api: 'LOCAL MOCK ONLY; no live DeepSeek credentials used', requests: calls.length, checks: ['AI import default + missing key opens settings without requests', 'Flash / V4 Pro selector + custom model', 'Settings UI + DPAPI encrypted credentials + restart', 'automatic PDF -> AI layout', 'bold/highlight/notes survive manual AI layout', 'AI translation routing + spans + chart assets', 'invalid output and HTTP failure retain previous content', 'cancel request', 'GFM Markdown export + audit metadata', 'custom rules + glossary reach API', 'strict number/term failure preserves saved translation', 'schema capability probe + full translation', 'line height/paragraph spacing persist', 'merged/headerless table HTML + link retention'], errors }, null, 2));
  await app.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  console.log('AI desktop flow checks passed:', DATA);
}
main().catch(async error => { console.error(error); await app?.close().catch(() => {}); server?.closeAllConnections(); server?.close(); process.exitCode = 1; });
