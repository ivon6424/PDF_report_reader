'use strict';
// User-created folders for the document library. Stored next to the other
// application settings, so a document's own file never changes and deleting a
// document simply leaves a stale assignment behind (ignored when listed).

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const VERSION = 1;
const MAX_NAME = 60;
const EMPTY = () => ({ version: VERSION, folders: [], assignments: {} });

function cleanName(value) {
  const name = String(value ?? '').trim();
  if (!name) throw new Error('请填写文件夹名称。');
  if (name.length > MAX_NAME) throw new Error(`文件夹名称不能超过 ${MAX_NAME} 个字符。`);
  if (/[\u0000-\u001f]/.test(name)) throw new Error('文件夹名称包含不支持的字符。');
  return name;
}

class LibraryFolders {
  constructor(root) {
    this.file = path.join(root, 'library-folders.json');
  }

  async read() {
    let raw;
    try { raw = await fs.readFile(this.file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return EMPTY(); throw new Error('文件夹设置无法读取。'); }
    let value;
    try { value = JSON.parse(raw); } catch { throw new Error('文件夹设置已损坏，请检查数据目录。'); }
    const folders = Array.isArray(value?.folders)
      ? value.folders.filter(item => item && typeof item.id === 'string' && typeof item.name === 'string').map(item => ({ id: item.id, name: item.name, createdAt: item.createdAt || '' }))
      : [];
    const assignments = value?.assignments && typeof value.assignments === 'object' ? { ...value.assignments } : {};
    const ids = new Set(folders.map(item => item.id));
    for (const [documentId, folderId] of Object.entries(assignments)) {
      if (!ids.has(folderId)) delete assignments[documentId];
    }
    return { version: VERSION, folders, assignments };
  }

  async write(value) {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp`;
    await fs.writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
    await fs.rename(temp, this.file);
  }

  async apply(action = {}) {
    const state = await this.read();
    const kind = String(action.action || '');
    if (kind === 'create') {
      const name = cleanName(action.name);
      if (state.folders.some(item => item.name.toLowerCase() === name.toLowerCase())) throw new Error('已有同名文件夹。');
      state.folders.push({ id: crypto.randomUUID(), name, createdAt: new Date().toISOString() });
    } else if (kind === 'rename') {
      const folder = state.folders.find(item => item.id === action.id);
      if (!folder) throw new Error('找不到这个文件夹，可能已被删除。');
      const name = cleanName(action.name);
      if (state.folders.some(item => item !== folder && item.name.toLowerCase() === name.toLowerCase())) throw new Error('已有同名文件夹。');
      folder.name = name;
    } else if (kind === 'delete') {
      const index = state.folders.findIndex(item => item.id === action.id);
      if (index < 0) throw new Error('找不到这个文件夹，可能已被删除。');
      state.folders.splice(index, 1);
      // Documents return to the uncategorised list; nothing is deleted.
      for (const [documentId, folderId] of Object.entries(state.assignments)) {
        if (folderId === action.id) delete state.assignments[documentId];
      }
    } else if (kind === 'assign') {
      const documentId = String(action.documentId || '').trim();
      if (!documentId) throw new Error('没有指定文档。');
      const folderId = action.folderId == null ? null : String(action.folderId);
      if (folderId && !state.folders.some(item => item.id === folderId)) throw new Error('找不到这个文件夹，可能已被删除。');
      if (folderId) state.assignments[documentId] = folderId;
      else delete state.assignments[documentId];
    } else {
      throw new Error('无法识别的文件夹操作。');
    }
    await this.write(state);
    return state;
  }
}

module.exports = { LibraryFolders, cleanName, MAX_NAME, VERSION };
