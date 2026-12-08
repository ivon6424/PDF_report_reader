'use strict';
// Library-level metadata that must never live inside a document file:
// user tags, the last time a document was opened, and a cached hash of the
// original PDF used by duplicate detection.
//
// Keeping it here means opening a document does not rewrite document.json, and
// deleting a document leaves at most a stale entry that is pruned on the next
// write. A corrupt file is reported instead of being silently reset, because a
// silent reset would discard the user's tags.

const fs = require('node:fs/promises');
const path = require('node:path');

const VERSION = 1;
const MAX_TAGS = 8;
const MAX_TAG = 20;
const EMPTY = () => ({ version: VERSION, tags: {}, visits: {}, hashes: {} });

function cleanTag(value) {
  const tag = String(value ?? '').trim();
  if (!tag) throw new Error('标签不能为空。');
  if (tag.length > MAX_TAG) throw new Error(`标签不能超过 ${MAX_TAG} 个字符。`);
  if (/[\u0000-\u001f]/.test(tag)) throw new Error('标签包含不支持的字符。');
  return tag;
}

// Case-insensitive de-duplication keeps "宏观" and "宏观" from appearing twice
// while preserving the spelling the user typed first.
function cleanTags(list) {
  if (!Array.isArray(list)) throw new Error('标签必须是数组。');
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const tag = cleanTag(item);
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length > MAX_TAGS) throw new Error(`每篇文档最多 ${MAX_TAGS} 个标签。`);
  }
  return out;
}

function cleanHash(value) {
  if (!value || typeof value !== 'object') return null;
  const sha256 = String(value.sha256 || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha256)) return null;
  return { sha256, size: Number(value.size) || 0, mtime: String(value.mtime || '') };
}

function cleanId(value) {
  const id = String(value || '');
  if (!/^[a-zA-Z0-9-]{1,80}$/.test(id)) throw new Error('无效的文档编号');
  return id;
}

class LibraryMeta {
  constructor(root) {
    this.file = path.join(root, 'library-meta.json');
    // Opening a document records a visit while the user may be editing tags in
    // the library. Serialising read-modify-write keeps one from dropping the
    // other's change.
    this.queue = Promise.resolve();
  }

  async read() {
    let raw;
    try { raw = await fs.readFile(this.file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return EMPTY(); throw new Error('文档库标签无法读取。'); }
    let value;
    try { value = JSON.parse(raw); } catch { throw new Error('文档库标签已损坏，请检查数据目录中的 library-meta.json。'); }
    const state = EMPTY();
    if (value?.tags && typeof value.tags === 'object') {
      for (const [id, tags] of Object.entries(value.tags)) {
        if (!/^[a-zA-Z0-9-]{1,80}$/.test(id) || !Array.isArray(tags)) continue;
        const kept = tags.map(tag => String(tag || '').trim()).filter(tag => tag && tag.length <= MAX_TAG).slice(0, MAX_TAGS);
        if (kept.length) state.tags[id] = kept;
      }
    }
    if (value?.visits && typeof value.visits === 'object') {
      for (const [id, at] of Object.entries(value.visits)) {
        if (!/^[a-zA-Z0-9-]{1,80}$/.test(id)) continue;
        const stamp = new Date(at);
        if (!Number.isNaN(stamp.getTime())) state.visits[id] = stamp.toISOString();
      }
    }
    if (value?.hashes && typeof value.hashes === 'object') {
      for (const [id, entry] of Object.entries(value.hashes)) {
        if (!/^[a-zA-Z0-9-]{1,80}$/.test(id)) continue;
        const hash = cleanHash(entry);
        if (hash) state.hashes[id] = hash;
      }
    }
    return state;
  }

  async write(value) {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    await fs.writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
    await fs.rename(temp, this.file);
  }

  async update(transform) {
    const operation = this.queue.catch(() => {}).then(async () => {
      const state = await this.read();
      const result = transform(state) || state;
      await this.write(result);
      return result;
    });
    this.queue = operation;
    return operation;
  }

  async setTags(id, list) {
    const documentId = cleanId(id);
    const tags = cleanTags(list);
    return this.update(state => {
      if (tags.length) state.tags[documentId] = tags;
      else delete state.tags[documentId];
      return state;
    });
  }

  async touch(id) {
    const documentId = cleanId(id);
    return this.update(state => {
      state.visits[documentId] = new Date().toISOString();
      return state;
    });
  }

  async setHash(id, entry) {
    const documentId = cleanId(id);
    const hash = cleanHash(entry);
    if (!hash) throw new Error('文件指纹无效。');
    return this.update(state => {
      state.hashes[documentId] = hash;
      return state;
    });
  }

  // Deleting or purging a document drops every trace of it. Called with the
  // remaining documents so long-lived libraries do not accumulate entries.
  async forget(ids) {
    const list = Array.isArray(ids) ? ids : [ids];
    return this.update(state => {
      for (const id of list) {
        const key = String(id || '');
        delete state.tags[key];
        delete state.visits[key];
        delete state.hashes[key];
      }
      return state;
    });
  }

  // Keeps the file bounded when documents are removed outside this app.
  async prune(validIds) {
    const keep = new Set(validIds || []);
    return this.update(state => {
      for (const key of Object.keys(state.tags)) if (!keep.has(key)) delete state.tags[key];
      for (const key of Object.keys(state.visits)) if (!keep.has(key)) delete state.visits[key];
      for (const key of Object.keys(state.hashes)) if (!keep.has(key)) delete state.hashes[key];
      return state;
    });
  }
}

module.exports = { LibraryMeta, cleanTag, cleanTags, cleanHash, MAX_TAGS, MAX_TAG, VERSION };
