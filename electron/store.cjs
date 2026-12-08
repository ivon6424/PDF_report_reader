const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { renameWithRetry } = require('./atomic-file.cjs');
const { documentMeta } = require('./document-meta.cjs');

function safeId(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(id)) throw new Error('无效的文档编号');
  return id;
}
function resolveInside(root, relative) {
  const target = path.resolve(root, relative);
  if (target !== path.resolve(root) && !target.startsWith(path.resolve(root) + path.sep)) throw new Error('无效的文件路径');
  return target;
}
class Store {
  constructor(root) { this.root = root; this.queues = new Map(); this.libraryQueue = Promise.resolve(); }
  folder(id) { return path.join(this.root, 'documents', safeId(id)); }
  trashFolder(id) { return path.join(this.root, 'trash', safeId(id)); }
  enqueue(id, action) {
    safeId(id);
    const operation = (this.queues.get(id) || Promise.resolve()).catch(() => {}).then(action);
    this.queues.set(id, operation);
    return operation;
  }
  async libraryOrder() {
    try {
      const value = JSON.parse(await fs.readFile(path.join(this.root, 'application', 'library.json'), 'utf8'));
      if (!Array.isArray(value.order) || value.order.some(id => typeof id !== 'string')) throw new Error('文档顺序损坏');
      return value.order;
    } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }
  async move(id, beforeId) {
    safeId(id); if (beforeId !== null) safeId(beforeId);
    const operation = this.libraryQueue.catch(() => {}).then(async () => {
      const docs = await this.list();
      if (!docs.some(doc => doc.id === id) || (beforeId !== null && !docs.some(doc => doc.id === beforeId))) throw new Error('要移动的文档不存在');
      if (id === beforeId) return docs;
      const order = docs.map(doc => doc.id).filter(value => value !== id);
      order.splice(beforeId === null ? order.length : order.indexOf(beforeId), 0, id);
      // Keep deleted documents in their saved slots so restoration retains position.
      const saved = await this.libraryOrder();
      for (let i = 0; i < saved.length; i++) if (!docs.some(doc => doc.id === saved[i])) order.splice(Math.min(i, order.length), 0, saved[i]);
      const file = path.join(this.root, 'application', 'library.json');
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file + '.tmp', JSON.stringify({ order }), 'utf8');
      await fs.rename(file + '.tmp', file);
      return this.list();
    });
    this.libraryQueue = operation;
    return operation;
  }
  async remove(id) {
    return this.enqueue(id, async () => {
      await this.read(id);
      await fs.mkdir(path.join(this.root, 'trash'), { recursive: true });
      // Rename the whole directory, including original files, annotations and history.
      await fs.rename(this.folder(id), this.trashFolder(id));
    });
  }
  async trashed() {
    let entries;
    try { entries = await fs.readdir(path.join(this.root, 'trash'), { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    const docs = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try { const doc = JSON.parse(await fs.readFile(path.join(this.trashFolder(entry.name), 'document.json'), 'utf8')); docs.push({ id: entry.name, title: doc.title }); } catch { /* Ignore incomplete entries. */ }
    }
    return docs.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
  }
  async restoreDeleted(id) {
    return this.enqueue(id, async () => {
      const target = this.folder(id);
      try { await fs.access(target); throw new Error('同编号文档已存在，无法恢复'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      await fs.rename(this.trashFolder(id), target);
      return this.read(id);
    });
  }
  // Permanent removal only ever touches the trash folder. Anything still in the
  // library must be moved to the trash first, so a single call cannot destroy a
  // live document by mistake.
  async purge(id) {
    safeId(id);
    return this.enqueue(id, async () => {
      const folder = this.trashFolder(id);
      try { await fs.access(folder); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        throw new Error('回收站里没有这篇文档，可能已被彻底删除');
      }
      await fs.rm(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
      return true;
    });
  }
  async purgeAll() {
    let entries;
    try { entries = await fs.readdir(path.join(this.root, 'trash'), { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') return 0; throw error; }
    let removed = 0;
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^[a-zA-Z0-9-]{1,80}$/.test(entry.name)) continue;
      await fs.rm(path.join(this.root, 'trash', entry.name), { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
      removed += 1;
    }
    return removed;
  }
  async rememberOrder() {
    const operation = this.libraryQueue.catch(() => {}).then(async () => {
      const saved = await this.libraryOrder(), docs = await this.list();
      const missing = docs.map(doc => doc.id).filter(id => !saved.includes(id));
      if (!missing.length) return;
      const file = path.join(this.root, 'application', 'library.json');
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file + '.tmp', JSON.stringify({ order: [...missing, ...saved] }), 'utf8');
      await fs.rename(file + '.tmp', file);
    });
    this.libraryQueue = operation;
    return operation;
  }
  async init() { await fs.mkdir(path.join(this.root, 'documents'), { recursive: true }); await this.rememberOrder(); }
  async list() {
    const entries = await fs.readdir(path.join(this.root, 'documents'), { withFileTypes: true });
    const docs = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const doc = await this.read(entry.name);
        const meta = documentMeta(doc);
        docs.push({
          id: doc.id, title: doc.title, pages: doc.pages?.length || 0,
          updatedAt: doc.updatedAt, createdAt: doc.createdAt,
          translated: !!doc.chinese, stats: doc.stats, sourceType: doc.sourceType,
          review: doc.translation?.unresolvedSegments?.length || 0,
          pending: doc.translation?.pendingSegments?.length || 0,
          stale: !!doc.chineseStale, notes: doc.comments?.length || 0,
          // Derived fields are read from the document that was already parsed
          // above, so the library can filter and sort without a second pass.
          tables: doc.stats?.tables || 0, figures: doc.stats?.figures || 0,
          characters: doc.stats?.characters || 0, ocrPages: doc.stats?.ocrPages || 0,
          warnings: doc.warnings?.length || 0,
          org: meta.org, author: meta.author, docDate: meta.docDate,
          sourceSha256: doc.sourceSha256 || ''
        });
      } catch { /* An interrupted import is not a completed document. */ }
    }
    docs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    const order = await this.libraryOrder();
    const ordered = new Map(order.map((id, index) => [id, index]));
    return docs.sort((a, b) => (ordered.get(a.id) ?? -1) - (ordered.get(b.id) ?? -1));
  }
  async read(id) {
    const folder = this.folder(id);
    let raw;
    try { raw = await fs.readFile(path.join(folder, 'document.json'), 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; throw new Error('文档不存在或导入尚未完成'); }
    try { return JSON.parse(raw); }
    catch {
      const backups = (await fs.readdir(path.join(folder, 'history'))).filter(f => f.endsWith('.json')).sort().reverse();
      for (const backup of backups) {
        try { return JSON.parse(await fs.readFile(path.join(folder, 'history', backup), 'utf8')); } catch {}
      }
      throw new Error('文档存储损坏，且没有可用的历史版本');
    }
  }
  async write(doc, { snapshot = false } = {}) {
    safeId(doc.id);
    return this.enqueue(doc.id, () => this.writeNow(doc, { snapshot }));
  }
  async update(id, transform) {
    return this.enqueue(id, async () => {
      const result = await transform(await this.read(id));
      return this.writeNow(result.doc, { snapshot: !!result.snapshot });
    });
  }
  async writeNow(doc, { snapshot = false } = {}) {
      try { await fs.access(this.trashFolder(doc.id)); throw new Error('文档已在回收站，请先恢复'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      const folder = this.folder(doc.id);
      await fs.mkdir(folder, { recursive: true });
      const file = path.join(folder, 'document.json');
      if (snapshot) {
        const history = path.join(folder, 'history');
        await fs.mkdir(history, { recursive: true });
        try { await fs.copyFile(file, path.join(history, `${Date.now()}-${crypto.randomUUID().slice(0,8)}.json`)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        const versions = (await fs.readdir(history)).filter(f => f.endsWith('.json')).sort();
        for (const old of versions.slice(0, Math.max(0, versions.length - 30))) await fs.unlink(path.join(history, old));
      }
      const value = { ...doc, updatedAt: new Date().toISOString(), schemaVersion: 1 };
      const temporary = `${file}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(value, null, 2), 'utf8');
      await renameWithRetry(temporary, file);
      await this.rememberOrder();
      return value;
  }
  async versions(id) {
    const dir = path.join(this.folder(id), 'history');
    try { return (await fs.readdir(dir)).filter(f => f.endsWith('.json')).sort().reverse(); } catch { return []; }
  }
  async restoreVersion(id, version) {
    if (!/^\d+-[a-f0-9]{8}\.json$/.test(version)) throw new Error('无效的历史版本');
    const doc = JSON.parse(await fs.readFile(path.join(this.folder(id), 'history', version), 'utf8'));
    doc.id = id;
    return this.write(doc, { snapshot: true });
  }
}
module.exports = { Store, safeId, resolveInside };
