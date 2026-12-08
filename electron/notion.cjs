'use strict';
// Notion publisher.
//
// Scope: move already-finished content (reading script or Chinese translation)
// into a Notion page the user names by URL. This module makes no AI calls and
// never rewrites the document; it only transports content that already exists.
//
// Failure policy: never leave half a document on the page. If any request fails
// after writing started, the blocks written by this run are deleted (append
// mode) or the created sub-page is archived (sub-page mode).

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { compile, planBatches, countBlocks } = require('./notion-blocks.cjs');

const API_ROOT = 'https://api.notion.com/v1';
const NOTION_VERSION = '2026-03-11';
const MAX_BLOCKS_PER_REQUEST = 100;
const DEFAULT_FILE_LIMIT = 5 * 1024 * 1024;
const REQUEST_INTERVAL_MS = 360;

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// Notion comments attach to a whole block, never to a text range inside it.
// The published body carries the [备注 N] marker right after the annotated
// sentence, so the comment itself only carries the note: repeating the quoted
// sentence would show the same text twice.
const COMMENT_CHUNK = 1800;
const COMMENT_LIMIT = 18000;
const NOTE_MARK = /\[备注\s*(\d+)\]/g;

function blockText(block) {
  const payload = block?.[block?.type];
  let text = '';
  if (Array.isArray(payload?.rich_text)) {
    text = payload.rich_text.map(item => item?.text?.content || item?.plain_text || '').join('');
  }
  if (Array.isArray(payload?.children)) {
    for (const child of payload.children) text += '\n' + blockText(child);
  }
  return text;
}

// Which top-level block carries each note marker. Only top-level indexes are
// recorded: list children are created with their parent and cannot be targeted
// reliably, so a nested note anchors on the item that contains it.
function anchorIndexes(blocks) {
  const map = new Map();
  blocks.forEach((block, index) => {
    for (const match of blockText(block).matchAll(NOTE_MARK)) {
      const note = Number(match[1]);
      if (Number.isFinite(note) && !map.has(note)) map.set(note, index);
    }
  });
  return map;
}

function commentPlainText(note) {
  const header = `批注 ${note.index} · 第 ${note.page} 页 · ${note.language === 'chinese' ? '中文' : '英文'}`;
  const body = String(note.body || '').trim();
  return [header, body].filter(Boolean).join('\n');
}

function commentRich(text) {
  const value = text.length > COMMENT_LIMIT ? `${text.slice(0, COMMENT_LIMIT)}…` : text;
  const items = [];
  for (let offset = 0; offset < value.length; offset += COMMENT_CHUNK) {
    items.push({ type: 'text', text: { content: value.slice(offset, offset + COMMENT_CHUNK) } });
  }
  return items.length ? items : [{ type: 'text', text: { content: '' } }];
}

function pageIdFromUrl(input) {
  const value = String(input || '').trim();
  if (!value) throw new Error('请填写 Notion 页面链接。');
  const compact = value.replace(/-/g, '');
  if (/^[0-9a-f]{32}$/i.test(compact) && !/^https?:/i.test(value)) return formatId(compact);
  let url;
  try { url = new URL(value); } catch { throw new Error('链接格式无法识别，请粘贴完整的 Notion 页面地址。'); }
  if (!/(^|\.)notion\.(so|site|com)$/i.test(url.hostname)) throw new Error('这不是 Notion 页面链接。');
  if (url.searchParams.get('v')) throw new Error('这是数据库视图链接。请打开具体页面后再复制地址，发布目标必须是页面。');
  const segments = url.pathname.split('/').filter(Boolean);
  const last = decodeURIComponent(segments[segments.length - 1] || '');
  const dashed = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.exec(last);
  if (dashed) return formatId(dashed[0].replace(/-/g, ''));
  const trailing = /([0-9a-f]{32})$/i.exec(last.replace(/-/g, ''));
  if (trailing) return formatId(trailing[1]);
  throw new Error('链接里找不到页面编号，请确认复制的是页面地址（地址末尾应有 32 位字符）。');
}

function formatId(value) {
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

function publishHash(markdown, language, pageId, mode, comments = '') {
  // Older records were hashed without comments. Keeping the extra component
  // out of the input when it is empty preserves those hashes byte for byte.
  const parts = [markdown, language, pageId, mode];
  if (comments) parts.push(comments);
  return crypto.createHash('sha256').update(parts.join('\u0000'), 'utf8').digest('hex');
}

function errorMessage(status, value, label = '') {
  const detail = value?.message || value?.error || '';
  if (status === 401) return 'Notion 密钥无效或已被撤销，请在连接设置中重新填写。';
  if (status === 403 && label === 'comment') {
    return '该集成未开启评论权限。请在 Notion 开发者后台为这个连接勾选 Insert comments，保存后重试。';
  }
  if (status === 403) return '该集成没有这个页面的写入权限，请在页面右上角 … → 连接 中添加此集成。';
  if (status === 404) return '找不到该页面。常见原因：链接填错，或该页面尚未把此集成加入连接（页面右上角 … → 连接 → 添加集成）。';
  if (status === 400) return `Notion 拒绝了这次写入：${detail || '请求内容不符合其格式要求'}`;
  if (status === 409) return 'Notion 报告编辑冲突，请稍后重试。';
  if (status === 429) return 'Notion 接口限流，请稍后再试。';
  return `Notion 返回错误 ${status}${detail ? `：${detail}` : ''}`;
}

class NotionService {
  constructor(root, secure, options = {}) {
    this.file = path.join(root, 'notion.json');
    this.secure = secure;
    this.fetch = options.fetch || globalThis.fetch;
    this.interval = Number.isFinite(options.interval) ? options.interval : REQUEST_INTERVAL_MS;
    this.retryBase = Number.isFinite(options.retryBase) ? options.retryBase : 1000;
    this.nextRequestAt = 0;
    this.cachedToken = null;
    this.limitBytes = DEFAULT_FILE_LIMIT;
  }

  async read() {
    try { return JSON.parse(await fs.readFile(this.file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return { version: 1 }; throw new Error('Notion 设置无法读取，请重新保存。'); }
  }

  async settings() {
    const saved = await this.read();
    return { tokenConfigured: !!saved.encryptedToken, defaultPageUrl: saved.defaultPageUrl || '', version: saved.version || 1 };
  }

  async save(value = {}) {
    const saved = await this.read();
    const next = { version: 1, encryptedToken: saved.encryptedToken || '', defaultPageUrl: saved.defaultPageUrl || '' };
    if (value.clearToken) next.encryptedToken = '';
    else if (typeof value.token === 'string' && value.token.trim()) {
      if (!this.secure?.isEncryptionAvailable?.()) throw new Error('当前系统不支持加密存储，无法保存 Notion 密钥。');
      next.encryptedToken = this.secure.encryptString(value.token.trim()).toString('base64');
      this.cachedToken = value.token.trim();
    }
    if (typeof value.defaultPageUrl === 'string') {
      const url = value.defaultPageUrl.trim();
      if (url) pageIdFromUrl(url); // Validate before persisting.
      next.defaultPageUrl = url;
    }
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    await fs.writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
    await fs.rename(temp, this.file);
    return this.settings();
  }

  async token() {
    if (this.cachedToken) return this.cachedToken;
    const saved = await this.read();
    if (!saved.encryptedToken) throw new Error('尚未配置 Notion 密钥，请先在发布窗口中填写。');
    try { this.cachedToken = this.secure.decryptString(Buffer.from(saved.encryptedToken, 'base64')); }
    catch { throw new Error('无法解密 Notion 密钥，请重新填写。'); }
    return this.cachedToken;
  }

  async waitTurn() {
    const now = Date.now();
    const wait = Math.max(0, this.nextRequestAt - now);
    this.nextRequestAt = Math.max(now, this.nextRequestAt) + this.interval;
    if (wait) await delay(wait);
  }

  async request(endpoint, { method = 'GET', body, attempt = 0, label = '' } = {}) {
    const url = /^https?:\/\//i.test(endpoint) ? endpoint : `${API_ROOT}${endpoint}`;
    await this.waitTurn();
    const headers = { Authorization: `Bearer ${await this.token()}`, 'Notion-Version': NOTION_VERSION };
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    let response;
    try {
      response = await this.fetch(url, { method, headers, body: payload });
    } catch {
      if (attempt < 2) { await delay(700 * (attempt + 1)); return this.request(endpoint, { method, body, attempt: attempt + 1, label }); }
      throw new Error('无法连接 Notion，请检查网络或代理设置。');
    }
    if ((response.status === 429 || response.status >= 500) && attempt < 3) {
      const retryAfter = Number(response.headers.get('retry-after'));
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 12000) : Math.min(this.retryBase * 2 ** attempt, 12000);
      await delay(wait);
      return this.request(endpoint, { method, body, attempt: attempt + 1, label });
    }
    const text = await response.text();
    let value = null;
    try { value = text ? JSON.parse(text) : null; } catch { value = null; }
    if (!response.ok) throw new Error(errorMessage(response.status, value, label));
    return value;
  }

  async verify(pageUrl) {
    const me = await this.request('/users/me');
    const limit = me?.bot?.workspace_limits?.max_file_upload_size_in_bytes;
    if (Number.isFinite(limit) && limit > 0) this.limitBytes = limit;
    const result = { workspace: me?.bot?.workspace_name || '', owner: me?.name || '', fileLimitBytes: this.limitBytes, page: null };
    if (pageUrl) {
      const id = pageIdFromUrl(pageUrl);
      const page = await this.request(`/blocks/${id}`);
      if (page?.object === 'database') throw new Error('这个链接指向数据库，不是页面。请打开具体页面后复制地址。');
      result.page = {
        id,
        title: pageTitle(page) || '未命名页面',
        url: page?.url || pageUrl,
        archivable: page?.object === 'page',
      };
    }
    return result;
  }

  async uploadImages(folder, images, onProgress) {
    const ids = new Map();
    const skipped = [];
    const unique = [...new Map(images.map(image => [image.src, image])).values()];
    let index = 0;
    for (const image of unique) {
      index++;
      if (image.kind === 'external') continue;
      onProgress({ label: '上传图片到 Notion', current: index, total: unique.length });
      let bytes;
      const file = path.resolve(folder, image.src);
      if (!file.startsWith(path.resolve(folder) + path.sep)) throw new Error('图片路径越界，已中止发布。');
      try { bytes = await fs.readFile(file); }
      catch { skipped.push({ src: image.src, reason: '本地图片缺失' }); continue; }
      if (bytes.length > this.limitBytes) {
        skipped.push({ src: image.src, reason: `超过 Notion 单文件上限 ${(this.limitBytes / 1024 / 1024).toFixed(1)}MB` });
        continue;
      }
      const contentType = /\.png$/i.test(image.src) ? 'image/png'
        : /\.jpe?g$/i.test(image.src) ? 'image/jpeg'
          : /\.gif$/i.test(image.src) ? 'image/gif'
            : /\.webp$/i.test(image.src) ? 'image/webp' : 'application/octet-stream';
      const created = await this.request('/file_uploads', {
        method: 'POST',
        body: { mode: 'single_part', filename: image.filename || path.basename(image.src), content_type: contentType },
      });
      const form = new FormData();
      form.append('file', new Blob([bytes], { type: contentType }), image.filename || path.basename(image.src));
      await this.request(created.upload_url || `/file_uploads/${created.id}/send`, { method: 'POST', body: form });
      ids.set(image.src, created.id);
    }
    return { ids, skipped };
  }

  // Replaces internal asset markers with real file_upload references. Images
  // that could not be uploaded become a visible paragraph, never a silent gap.
  hydrate(blocks, ids, skipped) {
    const missing = new Map(skipped.map(item => [item.src, item.reason]));
    const walk = list => list.flatMap(block => {
      if (block.type !== 'image' || block.image.type !== '__asset') {
        const payload = block[block.type];
        if (payload && Array.isArray(payload.children)) payload.children = walk(payload.children);
        return [block];
      }
      const src = block.image.__asset.src;
      const id = ids.get(src);
      if (id) return [{ object: 'block', type: 'image', image: { type: 'file_upload', file_upload: { id }, caption: block.image.caption || [] } }];
      const reason = missing.get(src) || '图片未上传';
      return [{ object: 'block', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: `（图片未发布：${reason}）` }, annotations: { italic: true, color: 'gray' } }] } }];
    });
    return walk(blocks);
  }

  async rollback(page, blockIds, mode) {
    try {
      if (mode === 'subpage' && page?.created) {
        await this.request(`/pages/${page.id}`, { method: 'PATCH', body: { archived: true } });
        return true;
      }
      for (const id of [...blockIds].reverse()) await this.request(`/blocks/${id}`, { method: 'DELETE' });
      return true;
    } catch { return false; }
  }

  // Accepts either one document (markdown + language) or an ordered list of
  // documents. Several documents go into the same target in order, so
  // "original and translation" stays a single publish record with a single undo.
  async publish({ folder, markdown, language, documents, comments = [], pageUrl, mode = 'append', title, stripTitle = false, existing = [], onProgress = () => {} }) {
    const docs = Array.isArray(documents) && documents.length
      ? documents.map(item => ({
        language: item?.language === 'chinese' ? 'chinese' : 'english',
        markdown: typeof item?.markdown === 'string' ? item.markdown : '',
      }))
      : [{ language: language === 'chinese' ? 'chinese' : 'english', markdown: typeof markdown === 'string' ? markdown : '' }];
    if (docs.some(item => !item.markdown.trim())) throw new Error('当前文档没有可发布的内容。');
    if (!['append', 'subpage'].includes(mode)) throw new Error('发布方式无效。');
    // Notes follow the documents actually being published: a Chinese-only
    // publish never tries to anchor annotations that live in the English body.
    const published = new Set(docs.map(item => item.language));
    const notes = (Array.isArray(comments) ? comments : [])
      .map(item => ({
        index: Number(item?.index),
        page: Number(item?.page) || 0,
        language: item?.language === 'chinese' ? 'chinese' : 'english',
        quote: typeof item?.quote === 'string' ? item.quote : '',
        body: typeof item?.body === 'string' ? item.body : '',
        orphaned: !!item?.orphaned,
      }))
      .filter(item => Number.isFinite(item.index) && item.body.trim() && published.has(item.language))
      .sort((a, b) => a.index - b.index);
    const pageId = pageIdFromUrl(pageUrl);
    const combined = docs.length > 1 ? 'both' : docs[0].language;
    // A changed annotation must republish, otherwise the comment can never be
    // updated to the block it belongs to. Empty input keeps the legacy hash.
    const commentPrint = notes.length
      ? notes.map(item => [item.index, item.language, item.orphaned ? 1 : 0, item.quote, item.body].join('\u0001')).join('\u0000')
      : '';
    // Single-document hashes stay byte-identical to earlier records, so a
    // document published before this change is still recognised as duplicate.
    const hash = docs.length === 1
      ? publishHash(docs[0].markdown, docs[0].language, pageId, mode, commentPrint)
      : publishHash(docs.map(item => `${item.language}\u0001${item.markdown}`).join('\u0000'), combined, pageId, mode, commentPrint);
    // In sub-page mode the recorded pageId is the created child; comparing on
    // the original target keeps the duplicate guard working for both modes.
    const previous = existing.find(item => item.hash === hash && (item.targetPageId || item.pageId) === pageId);
    if (previous) return { ...previous, duplicate: true };

    onProgress({ label: '校验 Notion 页面', current: 0, total: 1 });
    const target = await this.request(`/blocks/${pageId}`);
    if (target?.object === 'database') throw new Error('这个链接指向数据库，不是页面。请打开具体页面后复制地址。');
    if (target?.object !== 'page' && target?.object !== 'block') throw new Error('目标不是可写入的页面。');

    // Confirm the workspace file limit before uploading so an oversized figure
    // is reported as a warning instead of a failed request mid-publish.
    try {
      const me = await this.request('/users/me');
      const limit = me?.bot?.workspace_limits?.max_file_upload_size_in_bytes;
      if (Number.isFinite(limit) && limit > 0) this.limitBytes = limit;
    } catch { /* The limit is advisory; the upload path still validates. */ }

    const parts = docs.map((item, index) => compile(item.markdown, { stripTitle: stripTitle && index === 0 }));
    const blocks = [];
    const images = [];
    const warnings = [];
    for (const [index, part] of parts.entries()) {
      // A divider keeps the two halves visually separate without touching text.
      if (index > 0) blocks.push({ object: 'block', type: 'divider', divider: {} });
      blocks.push(...part.blocks);
      images.push(...part.images);
      for (const warning of part.warnings) if (!warnings.includes(warning)) warnings.push(warning);
    }
    if (!blocks.some(block => block.type !== 'divider')) throw new Error('解析后没有可写入的块，已中止（未改动页面）。');

    const { ids, skipped } = await this.uploadImages(folder, images, onProgress);
    const hydrated = this.hydrate(blocks, ids, skipped);
    const batches = planBatches(hydrated, MAX_BLOCKS_PER_REQUEST);
    if (skipped.length) warnings.push(`${skipped.length} 张图片未发布：${skipped.map(item => item.reason).join('、')}。`);

    const createdIds = [];
    // Top-level block ids in write order. A null entry means the response
    // could not be matched one-to-one, so the note falls back to page level.
    const blockIds = [];
    const anchors = anchorIndexes(hydrated);
    let page = { id: pageId, url: target.url || pageUrl, created: false };
    let done = 0;
    const total = countBlocks(hydrated);
    try {
      if (mode === 'subpage') {
        // The page is created empty and filled through the same append path as
        // "append" mode: only that response carries the block ids comments need.
        const created = await this.request('/pages', {
          method: 'POST',
          body: {
            parent: { page_id: pageId },
            properties: { title: { title: [{ type: 'text', text: { content: title || '未命名文档' } }] } },
          },
        });
        page = { id: created.id, url: created.url || pageUrl, created: true };
      }
      for (const batch of batches) {
        onProgress({ label: '写入 Notion', current: done, total });
        const response = await this.request(`/blocks/${page.id}/children`, { method: 'PATCH', body: { children: batch } });
        const results = response?.results || [];
        for (const block of results) createdIds.push(block.id);
        if (results.length === batch.length) for (const block of results) blockIds.push(block.id);
        else for (let index = 0; index < batch.length; index++) blockIds.push(null);
        done += countBlocks(batch);
      }
    } catch (error) {
      const rolledBack = await this.rollback(page, createdIds, mode);
      const suffix = rolledBack
        ? ' 本次写入已全部回滚，页面未残留内容。'
        : ` 自动回滚未完成，页面可能残留 ${createdIds.length} 个块，请手动删除。`;
      throw new Error(`${error.message}${suffix}`);
    }

    // Comments come after the body: a permission or rate-limit failure must not
    // abort a document that is already complete. Each failure is a warning.
    const posted = [];
    const failed = [];
    const noteSkips = notes.filter(note => note.orphaned);
    const deliverable = notes.filter(note => !note.orphaned);
    let commented = 0;
    for (const note of deliverable) {
      onProgress({ label: '写入批注评论', current: commented++, total: deliverable.length });
      const anchor = anchors.get(note.index);
      const blockId = anchor === undefined ? null : blockIds[anchor] || null;
      try {
        const created = await this.request('/comments', {
          method: 'POST',
          label: 'comment',
          body: {
            parent: blockId ? { block_id: blockId } : { page_id: page.id },
            rich_text: commentRich(commentPlainText(note)),
          },
        });
        posted.push({ index: note.index, id: created?.id || '', blockId, anchored: !!blockId });
      } catch (error) {
        failed.push({ index: note.index, reason: error.message });
      }
    }
    if (noteSkips.length) warnings.push(`${noteSkips.length} 条批注的原文位置已丢失，未发布为评论。`);
    if (failed.length) {
      const reasons = [...new Set(failed.map(item => item.reason))].join('、');
      warnings.push(`${failed.length} 条批注未能发布为评论：${reasons}。`);
    }
    if (posted.some(item => !item.anchored)) {
      warnings.push(`${posted.filter(item => !item.anchored).length} 条批注未定位到原文段落，已作为页面评论发布。`);
    }

    onProgress({ label: '发布完成', current: total, total });
    return {
      id: crypto.randomUUID(),
      pageId: page.id,
      targetPageId: pageId,
      pageUrl: page.url,
      mode,
      language: combined,
      languages: docs.map(item => item.language),
      hash,
      title: title || '',
      blocks: total,
      images: ids.size,
      skippedImages: skipped,
      blockIds: createdIds,
      ...(notes.length ? { comments: { total: notes.length, posted, failed, skipped: noteSkips.length } } : {}),
      warnings,
      at: new Date().toISOString(),
    };
  }

  async remove(record) {
    if (!record) throw new Error('没有可撤销的发布记录。');
    // Comments go first: deleting the blocks underneath would make the threads
    // unreachable, and a connection can only delete the comments it created.
    for (const comment of [...(record.comments?.posted || [])].reverse()) {
      if (!comment?.id) continue;
      try { await this.request(`/comments/${comment.id}`, { method: 'DELETE', label: 'comment' }); }
      catch { /* already gone or not ours; the block removal below still applies */ }
    }
    if (record.mode === 'subpage' && record.pageId) {
      await this.request(`/pages/${record.pageId}`, { method: 'PATCH', body: { archived: true } });
      return { archived: true };
    }
    for (const id of [...(record.blockIds || [])].reverse()) await this.request(`/blocks/${id}`, { method: 'DELETE' });
    return { archived: false, deleted: (record.blockIds || []).length };
  }
}

function pageTitle(page) {
  const properties = page?.properties || {};
  for (const value of Object.values(properties)) {
    if (value?.type === 'title' && Array.isArray(value.title)) {
      const text = value.title.map(item => item.plain_text || item.text?.content || '').join('');
      if (text) return text;
    }
  }
  return '';
}

module.exports = { NotionService, pageIdFromUrl, publishHash, NOTION_VERSION, API_ROOT };
