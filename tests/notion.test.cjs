const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { compile, planBatches, countBlocks, nearestBackground } = require('../electron/notion-blocks.cjs');
const { NotionService, pageIdFromUrl, publishHash } = require('../electron/notion.cjs');

const PAGE = '1f2e3d4c5b6a7890abcdef1234567890';
const DASHED = '1f2e3d4c-5b6a-7890-abcd-ef1234567890';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function mock(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const route = url.replace('https://api.notion.com/v1', '');
    const call = { route, method: init.method || 'GET', body: init.body };
    calls.push(call);
    for (const entry of routes) if (entry.match(route, call)) return entry.reply(call, calls);
    return json({ message: `unexpected ${call.method} ${route}` }, 500);
  };
  fetch.calls = calls;
  return fetch;
}

const secure = {
  isEncryptionAvailable: () => true,
  encryptString: value => Buffer.from(`enc:${value}`, 'utf8'),
  decryptString: value => value.toString('utf8').replace(/^enc:/, ''),
};

async function folder() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-notion-'));
  await fs.mkdir(path.join(root, 'assets'), { recursive: true });
  await fs.writeFile(path.join(root, 'assets', 'p1-f1.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]));
  return root;
}

test('page links of every documented shape resolve to one page id', () => {
  assert.equal(pageIdFromUrl(`https://www.notion.so/work/Title-${PAGE}`), DASHED);
  assert.equal(pageIdFromUrl(`https://www.notion.so/${PAGE}?pvs=4`), DASHED);
  assert.equal(pageIdFromUrl(`https://ivonc.notion.site/Doc-${PAGE}`), DASHED);
  assert.equal(pageIdFromUrl(`https://www.notion.so/${DASHED}`), DASHED);
  assert.equal(pageIdFromUrl(PAGE), DASHED);
  assert.equal(pageIdFromUrl(`  ${DASHED}  `), DASHED);
});

test('database views and foreign hosts are refused with an actionable message', () => {
  assert.throws(() => pageIdFromUrl(`https://www.notion.so/${PAGE}?v=${PAGE}`), /数据库视图/);
  assert.throws(() => pageIdFromUrl('https://example.com/abc'), /不是 Notion 页面链接/);
  assert.throws(() => pageIdFromUrl('not a link at all'), /链接格式无法识别/);
  assert.throws(() => pageIdFromUrl('https://www.notion.so/short'), /找不到页面编号/);
  assert.throws(() => pageIdFromUrl(''), /请填写/);
});

test('the export H1 is only dropped when the caller asks for it', () => {
  const markdown = '# 报告标题\n\n正文';
  assert.equal(compile(markdown, { stripTitle: true }).blocks[0].type, 'paragraph');
  assert.equal(compile(markdown, { stripTitle: false }).blocks[0].type, 'heading_1');
});

test('headings keep their level down to three, and deeper headings clamp', () => {
  const result = compile('## 二级\n\n### 三级\n\n#### 四级', { stripTitle: true });
  assert.deepEqual(result.blocks.map(block => block.type), ['heading_2', 'heading_3', 'heading_3']);
});

test('inline marks become Notion annotations and survive a closing highlight', () => {
  const result = compile('前**粗**中*斜*后`码` <mark style="background-color:#fff2a8">亮</mark> 尾', { stripTitle: true });
  const rich = result.blocks[0].paragraph.rich_text;
  const find = content => rich.find(item => item.text.content.includes(content));
  assert.equal(find('粗').annotations.bold, true);
  assert.equal(find('斜').annotations.italic, true);
  assert.equal(find('码').annotations.code, true);
  assert.equal(find('亮').annotations.color, 'yellow_background');
  assert.equal(find('尾').annotations, undefined);
});

test('links stay clickable', () => {
  const result = compile('[示例](https://example.com/a?b=1)', { stripTitle: true });
  assert.equal(result.blocks[0].paragraph.rich_text[0].text.link.url, 'https://example.com/a?b=1');
});

test('GFM tables become Notion tables with an equal cell count per row', () => {
  const result = compile('| 指标 | 数值 |\n|---|---|\n| CPI | 3.4% |\n| PCE | 2.8% |', { stripTitle: true });
  const table = result.blocks[0];
  assert.equal(table.type, 'table');
  assert.equal(table.table.table_width, 2);
  assert.equal(table.table.has_column_header, true);
  assert.equal(table.table.children.length, 3);
  for (const row of table.table.children) assert.equal(row.table_row.cells.length, 2);
  assert.equal(table.table.children[1].table_row.cells[0][0].text.content, 'CPI');
});

test('merged structural tables flatten without losing text and say so', () => {
  const html = '<table><tr><th colspan="2">合并表头</th></tr><tr><td>a</td><td>b</td></tr></table>';
  const result = compile(html, { stripTitle: true });
  const table = result.blocks[0];
  assert.equal(table.table.table_width, 2);
  assert.equal(table.table.children[0].table_row.cells[0][0].text.content, '合并表头');
  assert.equal(table.table.children[0].table_row.cells[1][0].text.content, '');
  assert.ok(result.warnings.some(warning => warning.includes('合并单元格')));
});

test('long tables split at the row cap and repeat the header', () => {
  const rows = Array.from({ length: 120 }, (_, index) => `| r${index} | ${index} |`).join('\n');
  const result = compile(`| a | b |\n|---|---|\n${rows}`, { stripTitle: true });
  const tables = result.blocks.filter(block => block.type === 'table');
  assert.equal(tables.length, 2);
  assert.equal(tables[1].table.children[0].table_row.cells[0][0].text.content, 'a');
  assert.ok(result.warnings.some(warning => warning.includes('拆成 2 张表')));
});

test('local and remote images are distinguished; unsupported sources warn', () => {
  const result = compile('![本地](assets/p1-f1.png)\n\n![远程](https://example.com/x.png)\n\n![坏](./local.png)', { stripTitle: true });
  const images = result.blocks.filter(block => block.type === 'image');
  assert.equal(images.length, 2);
  assert.equal(images[0].image.__asset.src, 'assets/p1-f1.png');
  assert.equal(images[1].image.external.url, 'https://example.com/x.png');
  assert.ok(result.warnings.some(warning => warning.includes('图片地址不受支持')));
});

test('reader protocol URLs are reduced to their asset path', () => {
  const result = compile(`![x](reader://document/${DASHED}/assets/p2-f3.png)`, { stripTitle: true });
  assert.equal(result.blocks[0].image.__asset.src, 'assets/p2-f3.png');
});

test('list nesting stops at two levels and marks what it folded', () => {
  const result = compile('- 一\n  - 二\n    - 三\n- 四', { stripTitle: true });
  const top = result.blocks.filter(block => block.type === 'bulleted_list_item');
  assert.equal(top.length, 2);
  const nested = top[0].bulleted_list_item.children;
  assert.deepEqual(nested.map(block => block.bulleted_list_item.rich_text[0].text.content), ['二', '· 三']);
  assert.equal(nested[1].bulleted_list_item.children, undefined);
  assert.ok(result.warnings.some(warning => warning.includes('列表超过两层')));
});

test('code fences map to the closest Notion language', () => {
  const result = compile('```js\nlet a=1\n```\n\n```unknownlang\nx\n```', { stripTitle: true });
  assert.equal(result.blocks[0].code.language, 'javascript');
  assert.equal(result.blocks[1].code.language, 'plain text');
  assert.equal(result.blocks[0].code.rich_text[0].text.content, 'let a=1');
});

test('quotes, dividers and empty input are handled', () => {
  const result = compile('> 引用一行\n\n---', { stripTitle: true });
  assert.deepEqual(result.blocks.map(block => block.type), ['quote', 'divider']);
  assert.deepEqual(compile('', { stripTitle: true }).blocks, []);
});

test('text longer than the Notion per-item limit is split, not truncated', () => {
  const paragraph = '字'.repeat(4500);
  const result = compile(paragraph, { stripTitle: true });
  const rich = result.blocks[0].paragraph.rich_text;
  assert.equal(rich.length, 3);
  assert.equal(rich.map(item => item.text.content.length).reduce((total, value) => total + value, 0), 4500);
  for (const item of rich) assert.ok(item.text.content.length <= 2000);
});

test('batches never exceed 100 blocks counted with nested children', () => {
  const markdown = Array.from({ length: 150 }, (_, index) => `段落 ${index}`).join('\n\n');
  const batches = planBatches(compile(markdown, { stripTitle: true }).blocks, 100);
  assert.equal(batches.length, 2);
  for (const batch of batches) assert.ok(countBlocks(batch) <= 100);
});

test('colour mapping picks the nearest Notion background', () => {
  assert.equal(nearestBackground('#fff2a8'), 'yellow_background');
  assert.equal(nearestBackground('#d3e5ef'), 'blue_background');
  assert.equal(nearestBackground('nope'), null);
});

test('token is stored encrypted and never returned to the renderer', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-notion-settings-'));
  const service = new NotionService(root, secure, { fetch: mock([]) });
  const saved = await service.save({ token: 'ntn_secret_value', defaultPageUrl: `https://www.notion.so/${PAGE}` });
  assert.deepEqual(saved, { tokenConfigured: true, defaultPageUrl: `https://www.notion.so/${PAGE}`, version: 1 });
  const raw = JSON.parse(await fs.readFile(path.join(root, 'notion.json'), 'utf8'));
  assert.ok(!JSON.stringify(raw).includes('ntn_secret_value'));
  assert.equal(Buffer.from(raw.encryptedToken, 'base64').toString('utf8'), 'enc:ntn_secret_value');
  assert.equal(await service.token(), 'ntn_secret_value');
  const cleared = await service.save({ clearToken: true });
  assert.equal(cleared.tokenConfigured, false);
});

test('a saved page link is validated before it is persisted', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'reader-notion-settings-'));
  const service = new NotionService(root, secure, { fetch: mock([]) });
  await assert.rejects(() => service.save({ defaultPageUrl: 'https://example.com/x' }), /不是 Notion 页面链接/);
});

test('publishing appends blocks and attaches uploaded images', async () => {
  const root = await folder();
  const fetch = mock([
    { match: (route) => route === `/blocks/${DASHED}`, reply: () => json({ object: 'page', id: DASHED, url: `https://www.notion.so/${PAGE}` }) },
    { match: (route) => route === '/users/me', reply: () => json({ bot: { workspace_name: 'WS', workspace_limits: { max_file_upload_size_in_bytes: 5 * 1024 * 1024 } } }) },
    { match: (route, call) => route === '/file_uploads' && call.method === 'POST', reply: () => json({ id: 'fu1', status: 'pending', upload_url: 'https://api.notion.com/v1/file_uploads/fu1/send' }) },
    { match: (route) => route === '/file_uploads/fu1/send', reply: () => json({ id: 'fu1', status: 'uploaded' }) },
    { match: (route, call) => route === `/blocks/${DASHED}/children` && call.method === 'PATCH', reply: () => json({ results: [{ id: 'b1' }] }) },
  ]);
  const service = new NotionService(root, secure, { fetch, interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  const progress = [];
  const record = await service.publish({
    folder: root,
    markdown: '# 标题\n\n正文 **粗**\n\n![图](assets/p1-f1.png)',
    language: 'chinese',
    pageUrl: `https://www.notion.so/${PAGE}`,
    mode: 'append',
    title: '标题',
    stripTitle: true,
    onProgress: value => progress.push(value),
  });
  assert.equal(record.duplicate, undefined);
  assert.equal(record.images, 1);
  assert.equal(record.mode, 'append');
  assert.deepEqual(record.blockIds, ['b1']);
  assert.ok(progress.length >= 2);
  const patch = fetch.calls.filter(call => call.method === 'PATCH').pop();
  const children = JSON.parse(patch.body).children;
  const image = children.find(block => block.type === 'image');
  assert.deepEqual(image.image, { type: 'file_upload', file_upload: { id: 'fu1' }, caption: [{ type: 'text', text: { content: '图' } }] });
  assert.equal(children[0].type, 'paragraph', 'title heading is stripped');
});

test('republishing identical content is skipped without touching the page', async () => {
  const root = await folder();
  const fetch = mock([
    { match: (route) => route === `/blocks/${DASHED}`, reply: () => json({ object: 'page', id: DASHED }) },
    { match: (route) => route === '/users/me', reply: () => json({ bot: {} }) },
    { match: (route, call) => route === `/blocks/${DASHED}/children`, reply: () => json({ results: [{ id: 'b1' }] }) },
  ]);
  const service = new NotionService(root, secure, { fetch, interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  const payload = { folder: root, markdown: '正文', language: 'english', pageUrl: `https://www.notion.so/${PAGE}`, mode: 'append', title: 't' };
  const first = await service.publish(payload);
  const writes = fetch.calls.filter(call => call.method === 'PATCH').length;
  const second = await service.publish({ ...payload, existing: [first] });
  assert.equal(second.duplicate, true);
  assert.equal(fetch.calls.filter(call => call.method === 'PATCH').length, writes);
});

test('a missing page surfaces the sharing hint instead of a raw 404', async () => {
  const service = new NotionService(await folder(), secure, { fetch: mock([{ match: route => route.startsWith('/blocks/'), reply: () => json({ message: 'Not found' }, 404) }]), interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  await assert.rejects(() => service.publish({ folder: os.tmpdir(), markdown: 'x', language: 'english', pageUrl: `https://www.notion.so/${PAGE}`, mode: 'append', title: 't' }), /尚未把此集成加入连接/);
});

test('rate limiting is retried instead of failing the publish', async () => {
  const root = await folder();
  let hits = 0;
  const fetch = mock([
    { match: route => route === `/blocks/${DASHED}`, reply: () => { hits++; return hits === 1 ? json({ message: 'rate limited' }, 429) : json({ object: 'page', id: DASHED }); } },
    { match: route => route === '/users/me', reply: () => json({ bot: {} }) },
    { match: (route, call) => route === `/blocks/${DASHED}/children` && call.method === 'PATCH', reply: () => json({ results: [{ id: 'b9' }] }) },
  ]);
  const service = new NotionService(root, secure, { fetch, interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  const record = await service.publish({ folder: root, markdown: '正文', language: 'english', pageUrl: `https://www.notion.so/${PAGE}`, mode: 'append', title: 't' });
  assert.equal(hits, 2);
  assert.deepEqual(record.blockIds, ['b9']);
});

test('a failed append deletes the blocks written by this run', async () => {
  const root = await folder();
  let patches = 0;
  const fetch = mock([
    { match: route => route === `/blocks/${DASHED}`, reply: () => json({ object: 'page', id: DASHED }) },
    { match: route => route === '/users/me', reply: () => json({ bot: {} }) },
    {
      match: (route, call) => route === `/blocks/${DASHED}/children` && call.method === 'PATCH',
      reply: () => { patches++; return patches === 1 ? json({ results: [{ id: 'keep-me' }] }) : json({ message: 'bad block' }, 400); },
    },
    { match: (route, call) => route === '/blocks/keep-me' && call.method === 'DELETE', reply: () => json({}) },
  ]);
  const service = new NotionService(root, secure, { fetch, interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  const markdown = Array.from({ length: 150 }, (_, index) => `段落 ${index}`).join('\n\n');
  await assert.rejects(() => service.publish({ folder: root, markdown, language: 'english', pageUrl: `https://www.notion.so/${PAGE}`, mode: 'append', title: 't' }), /已全部回滚/);
  assert.ok(fetch.calls.some(call => call.method === 'DELETE' && call.route === '/blocks/keep-me'));
});

test('sub-page mode creates a page and archives it when writing fails', async () => {
  const root = await folder();
  let patches = 0;
  const fetch = mock([
    { match: route => route === `/blocks/${DASHED}`, reply: () => json({ object: 'page', id: DASHED }) },
    { match: route => route === '/users/me', reply: () => json({ bot: {} }) },
    { match: (route, call) => route === '/pages' && call.method === 'POST', reply: () => json({ id: 'newpage', url: 'https://www.notion.so/newpage' }) },
    {
      match: (route, call) => route === '/blocks/newpage/children' && call.method === 'PATCH',
      reply: () => { patches++; return patches === 1 ? json({ results: [{ id: 'x1' }] }) : json({ message: 'nope' }, 400); },
    },
    { match: (route, call) => route === '/pages/newpage' && call.method === 'PATCH', reply: () => json({ id: 'newpage', archived: true }) },
  ]);
  const service = new NotionService(root, secure, { fetch, interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  const markdown = Array.from({ length: 250 }, (_, index) => `段落 ${index}`).join('\n\n');
  await assert.rejects(() => service.publish({ folder: root, markdown, language: 'english', pageUrl: `https://www.notion.so/${PAGE}`, mode: 'subpage', title: '子页' }), /已全部回滚/);
  const created = fetch.calls.find(call => call.route === '/pages' && call.method === 'POST');
  assert.equal(JSON.parse(created.body).properties.title.title[0].text.content, '子页');
  assert.ok(fetch.calls.some(call => call.method === 'PATCH' && call.route === '/pages/newpage'));
});

test('the publisher never imports the AI stack and only talks to api.notion.com', async () => {
  for (const name of ['notion.cjs', 'notion-blocks.cjs']) {
    const source = await fs.readFile(path.join(__dirname, '..', 'electron', name), 'utf8');
    assert.ok(!/require\(['"]\.\/(ai|translation|preflight|assistant)\.cjs/.test(source), `${name} must not depend on the AI stack`);
    const hosts = [...source.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map(match => match[1]);
    for (const host of hosts) assert.equal(host, 'api.notion.com', `${name} must only reach Notion`);
  }
});

test('an oversized image becomes a visible placeholder instead of failing the publish', async () => {
  const root = await folder();
  const fetch = mock([
    { match: route => route === `/blocks/${DASHED}`, reply: () => json({ object: 'page', id: DASHED }) },
    { match: route => route === '/users/me', reply: () => json({ bot: { workspace_limits: { max_file_upload_size_in_bytes: 4 } } }) },
    { match: (route, call) => route === `/blocks/${DASHED}/children`, reply: () => json({ results: [{ id: 'b1' }] }) },
  ]);
  const service = new NotionService(root, secure, { fetch, interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  const record = await service.publish({ folder: root, markdown: '![图](assets/p1-f1.png)', language: 'english', pageUrl: `https://www.notion.so/${PAGE}`, mode: 'append', title: 't' });
  assert.equal(record.images, 0);
  assert.equal(record.skippedImages.length, 1);
  assert.ok(record.warnings.some(warning => warning.includes('超过 Notion 单文件上限')));
  const children = JSON.parse(fetch.calls.filter(call => call.method === 'PATCH').pop().body).children;
  assert.equal(children[0].type, 'paragraph');
  assert.ok(children[0].paragraph.rich_text[0].text.content.includes('图片未发布'));
});

test('one publish carries the original and its translation as two sections', async () => {
  const root = await folder();
  const patches = [];
  const fetch = mock([
    { match: route => route === `/blocks/${DASHED}`, reply: () => json({ object: 'page', id: DASHED, url: `https://www.notion.so/${PAGE}` }) },
    { match: route => route === '/users/me', reply: () => json({ bot: {} }) },
    { match: (route, call) => route === `/blocks/${DASHED}/children` && call.method === 'PATCH', reply: call => { patches.push(JSON.parse(call.body).children); return json({ results: [{ id: 'b1' }, { id: 'b2' }, { id: 'b3' }] }); } },
  ]);
  const service = new NotionService(root, secure, { fetch, interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  const record = await service.publish({
    folder: root,
    documents: [
      { language: 'english', markdown: 'Original body' },
      { language: 'chinese', markdown: '中文译文' },
    ],
    language: 'english',
    pageUrl: `https://www.notion.so/${PAGE}`,
    mode: 'append',
    title: 't',
  });
  assert.equal(record.language, 'both');
  assert.deepEqual(record.languages, ['english', 'chinese']);
  assert.deepEqual(patches.flat().map(block => block.type), ['paragraph', 'divider', 'paragraph']);
  assert.equal(patches.flat()[2].paragraph.rich_text[0].text.content, '中文译文');
});

test('in sub-page mode only the first document drops its title heading', async () => {
  const root = await folder();
  let created = null;
  let written = null;
  const fetch = mock([
    { match: route => route === `/blocks/${DASHED}`, reply: () => json({ object: 'page', id: DASHED, url: `https://www.notion.so/${PAGE}` }) },
    { match: route => route === '/users/me', reply: () => json({ bot: {} }) },
    { match: (route, call) => route === '/pages' && call.method === 'POST', reply: call => { created = JSON.parse(call.body); return json({ id: 'sub1', url: 'https://www.notion.so/sub1' }); } },
    { match: (route, call) => route === '/blocks/sub1/children' && call.method === 'PATCH', reply: call => { written = JSON.parse(call.body).children; return json({ results: written.map((_, index) => ({ id: `b${index}` })) }); } },
  ]);
  const service = new NotionService(root, secure, { fetch, interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  const record = await service.publish({
    folder: root,
    documents: [
      { language: 'english', markdown: '# 标题\n\n英文正文' },
      { language: 'chinese', markdown: '# 标题\n\n中文译文' },
    ],
    language: 'english',
    pageUrl: `https://www.notion.so/${PAGE}`,
    mode: 'subpage',
    title: '标题',
    stripTitle: true,
  });
  assert.equal(record.pageId, 'sub1');
  // The child page is created empty so every block id comes back from append.
  assert.equal(created.children, undefined);
  assert.deepEqual(written.map(block => block.type), ['paragraph', 'divider', 'heading_1', 'paragraph']);
});

test('a single document keeps the hash earlier releases recorded', async () => {
  const root = await folder();
  const fetch = mock([
    { match: route => route === `/blocks/${DASHED}`, reply: () => json({ object: 'page', id: DASHED }) },
    { match: route => route === '/users/me', reply: () => json({ bot: {} }) },
    { match: (route, call) => route === `/blocks/${DASHED}/children`, reply: () => json({ results: [{ id: 'b1' }] }) },
  ]);
  const service = new NotionService(root, secure, { fetch, interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  const record = await service.publish({ folder: root, markdown: '正文', language: 'english', pageUrl: `https://www.notion.so/${PAGE}`, mode: 'append', title: 't' });
  assert.equal(record.hash, publishHash('正文', 'english', DASHED, 'append'));
  assert.equal(record.language, 'english');
  assert.deepEqual(record.languages, ['english']);
});

test('a multi-document publish refuses an empty half before touching the page', async () => {
  const root = await folder();
  const fetch = mock([]);
  const service = new NotionService(root, secure, { fetch, interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  await assert.rejects(() => service.publish({
    folder: root,
    documents: [{ language: 'english', markdown: '正文' }, { language: 'chinese', markdown: '   ' }],
    language: 'english',
    pageUrl: `https://www.notion.so/${PAGE}`,
    mode: 'append',
    title: 't',
  }), /没有可发布的内容/);
  assert.equal(fetch.calls.length, 0);
});

test('annotations become block comments on the paragraph that carries them', async () => {
  const root = await folder();
  const posted = [];
  const fetch = mock([
    { match: route => route === `/blocks/${DASHED}`, reply: () => json({ object: 'page', id: DASHED }) },
    { match: route => route === '/users/me', reply: () => json({ bot: {} }) },
    { match: (route, call) => route === `/blocks/${DASHED}/children` && call.method === 'PATCH', reply: call => {
      const children = JSON.parse(call.body).children;
      return json({ results: children.map((_, index) => ({ id: `b${index}` })) });
    } },
    { match: (route, call) => route === '/comments' && call.method === 'POST', reply: call => { posted.push(JSON.parse(call.body)); return json({ object: 'comment', id: `c${posted.length}` }); } },
  ]);
  const service = new NotionService(root, secure, { fetch, interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  const record = await service.publish({
    folder: root,
    markdown: '第一段 [备注 1]\n\n第二段 [备注 2]',
    language: 'english',
    pageUrl: `https://www.notion.so/${PAGE}`,
    mode: 'append',
    title: 't',
    comments: [
      { index: 1, page: 3, language: 'english', quote: '第一段', body: '我的理解' },
      { index: 2, page: 4, language: 'english', quote: '第二段', body: '需要核对' },
    ],
  });
  assert.equal(record.comments.total, 2);
  assert.equal(record.comments.posted.length, 2);
  assert.deepEqual(record.comments.failed, []);
  assert.deepEqual(posted.map(item => item.parent), [{ block_id: 'b0' }, { block_id: 'b1' }]);
  assert.ok(posted[0].rich_text[0].text.content.includes('批注 1'));
  assert.ok(posted[0].rich_text[0].text.content.includes('我的理解'));
  // The body already marks the sentence with [备注 N]; the comment must not
  // repeat it a second time.
  assert.equal(posted[0].rich_text[0].text.content.includes('原文：'), false);
  assert.equal(posted[0].rich_text[0].text.content.includes('第一段'), false);
});

test('a note without an anchor falls back to a page comment and is reported', async () => {
  const root = await folder();
  const posted = [];
  const fetch = mock([
    { match: route => route === `/blocks/${DASHED}`, reply: () => json({ object: 'page', id: DASHED }) },
    { match: route => route === '/users/me', reply: () => json({ bot: {} }) },
    { match: (route, call) => route === `/blocks/${DASHED}/children` && call.method === 'PATCH', reply: () => json({ results: [{ id: 'b0' }] }) },
    { match: (route, call) => route === '/comments' && call.method === 'POST', reply: call => { posted.push(JSON.parse(call.body)); return json({ object: 'comment', id: 'c1' }); } },
  ]);
  const service = new NotionService(root, secure, { fetch, interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  const record = await service.publish({
    folder: root,
    markdown: '正文没有锚点',
    language: 'english',
    pageUrl: `https://www.notion.so/${PAGE}`,
    mode: 'append',
    title: 't',
    comments: [{ index: 1, page: 2, language: 'english', quote: '正文没有锚点', body: '仍要保留' }],
  });
  assert.deepEqual(posted[0].parent, { page_id: DASHED });
  assert.equal(record.comments.posted[0].anchored, false);
  assert.ok(record.warnings.some(warning => warning.includes('未定位到原文段落')));
});

test('the comment carries only the note, never the annotated sentence again', async () => {
  const root = await folder();
  const posted = [];
  const fetch = mock([
    { match: route => route === `/blocks/${DASHED}`, reply: () => json({ object: 'page', id: DASHED }) },
    { match: route => route === '/users/me', reply: () => json({ bot: {} }) },
    { match: (route, call) => route === `/blocks/${DASHED}/children` && call.method === 'PATCH', reply: () => json({ results: [{ id: 'b0' }] }) },
    { match: (route, call) => route === '/comments' && call.method === 'POST', reply: call => { posted.push(JSON.parse(call.body)); return json({ object: 'comment', id: 'c1' }); } },
  ]);
  const service = new NotionService(root, secure, { fetch, interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  await service.publish({
    folder: root,
    markdown: '息差仍然偏薄 [备注 1]',
    language: 'english',
    pageUrl: `https://www.notion.so/${PAGE}`,
    mode: 'append',
    title: 't',
    comments: [{ index: 1, page: 2, language: 'english', quote: '息差仍然偏薄', body: '这一点值得跟踪' }],
  });
  const text = posted[0].rich_text.map(item => item.text.content).join('');
  assert.equal(text, '批注 1 · 第 2 页 · 英文\n这一点值得跟踪');
  assert.equal(text.includes('息差仍然偏薄'), false);
});

test('notes whose anchor disappeared are skipped with a warning', async () => {
  const root = await folder();
  const fetch = mock([
    { match: route => route === `/blocks/${DASHED}`, reply: () => json({ object: 'page', id: DASHED }) },
    { match: route => route === '/users/me', reply: () => json({ bot: {} }) },
    { match: (route, call) => route === `/blocks/${DASHED}/children` && call.method === 'PATCH', reply: () => json({ results: [{ id: 'b0' }] }) },
  ]);
  const service = new NotionService(root, secure, { fetch, interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  const record = await service.publish({
    folder: root,
    markdown: '正文',
    language: 'english',
    pageUrl: `https://www.notion.so/${PAGE}`,
    mode: 'append',
    title: 't',
    comments: [{ index: 1, page: 2, language: 'english', quote: '', body: '旧批注', orphaned: true }],
  });
  assert.equal(record.comments.posted.length, 0);
  assert.equal(record.comments.skipped, 1);
  assert.ok(record.warnings.some(warning => warning.includes('原文位置已丢失')));
  assert.equal(fetch.calls.filter(call => call.route === '/comments').length, 0);
});

test('a missing comment capability leaves the body published and names the cause', async () => {
  const root = await folder();
  const fetch = mock([
    { match: route => route === `/blocks/${DASHED}`, reply: () => json({ object: 'page', id: DASHED }) },
    { match: route => route === '/users/me', reply: () => json({ bot: {} }) },
    { match: (route, call) => route === `/blocks/${DASHED}/children` && call.method === 'PATCH', reply: () => json({ results: [{ id: 'b0' }] }) },
    { match: (route, call) => route === '/comments' && call.method === 'POST', reply: () => json({ message: 'Insufficient permissions' }, 403) },
  ]);
  const service = new NotionService(root, secure, { fetch, interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  const record = await service.publish({
    folder: root,
    markdown: '正文 [备注 1]',
    language: 'english',
    pageUrl: `https://www.notion.so/${PAGE}`,
    mode: 'append',
    title: 't',
    comments: [{ index: 1, page: 1, language: 'english', quote: '正文', body: '批注' }],
  });
  assert.ok(record.blocks > 0, 'the document stays published');
  assert.equal(record.comments.failed.length, 1);
  assert.ok(record.warnings.some(warning => warning.includes('Insert comments')));
});

test('undoing a publish deletes its comments before the blocks', async () => {
  const root = await folder();
  const order = [];
  const fetch = mock([
    { match: (route, call) => /^\/comments\/c\d+$/.test(route) && call.method === 'DELETE', reply: call => { order.push(call.route); return json({ object: 'comment', id: 'c1' }); } },
    { match: (route, call) => /^\/blocks\/b\d+$/.test(route) && call.method === 'DELETE', reply: call => { order.push(call.route); return json({}); } },
  ]);
  const service = new NotionService(root, secure, { fetch, interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  await service.remove({
    mode: 'append',
    pageId: DASHED,
    blockIds: ['b1', 'b2'],
    comments: { posted: [{ index: 1, id: 'c1' }, { index: 2, id: 'c2' }] },
  });
  assert.deepEqual(order, ['/comments/c2', '/comments/c1', '/blocks/b2', '/blocks/b1']);
});

test('a changed annotation produces a new hash, so the comment can move to a new block', async () => {
  const root = await folder();
  const fetch = mock([
    { match: route => route === `/blocks/${DASHED}`, reply: () => json({ object: 'page', id: DASHED }) },
    { match: route => route === '/users/me', reply: () => json({ bot: {} }) },
    { match: (route, call) => route === `/blocks/${DASHED}/children` && call.method === 'PATCH', reply: () => json({ results: [{ id: 'b0' }] }) },
    { match: (route, call) => route === '/comments' && call.method === 'POST', reply: () => json({ object: 'comment', id: `c${Math.random().toString(16).slice(2)}` }) },
  ]);
  const service = new NotionService(root, secure, { fetch, interval: 0, retryBase: 0 });
  service.cachedToken = 'token';
  const payload = { folder: root, markdown: '正文 [备注 1]', language: 'english', pageUrl: `https://www.notion.so/${PAGE}`, mode: 'append', title: 't' };
  const note = body => [{ index: 1, page: 1, language: 'english', quote: '正文', body }];
  const first = await service.publish({ ...payload, comments: note('第一版') });
  const same = await service.publish({ ...payload, comments: note('第一版'), existing: [first] });
  assert.equal(same.duplicate, true);
  const changed = await service.publish({ ...payload, comments: note('第二版'), existing: [first] });
  assert.notEqual(changed.hash, first.hash);
  assert.equal(changed.duplicate, undefined);
});
