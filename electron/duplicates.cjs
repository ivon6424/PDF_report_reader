'use strict';
// Duplicate detection over already-imported documents.
//
// Two independent signals, because neither is sufficient on its own:
//   - the SHA-256 of the original PDF catches "the same file imported twice",
//     including renames;
//   - the normalised title catches "the same report downloaded again", which
//     differs at byte level because of a new timestamp in the PDF metadata.
// Only candidates are reported. Nothing is merged or deleted automatically.

function normalizeTitle(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\.(pdf|md|markdown)$/i, '')
    .replace(/[（(]\s*\d{1,3}\s*[)）]/g, '')
    .replace(/[\s_\-—–·.,，。:：;；!！?？'"“”‘’()（）[\]【】]/g, '');
}

function groupDuplicates(items) {
  const list = Array.isArray(items) ? items.filter(item => item && item.id) : [];
  const byHash = new Map();
  const byTitle = new Map();
  for (const item of list) {
    const sha256 = String(item.sha256 || '').toLowerCase();
    if (/^[0-9a-f]{64}$/.test(sha256)) {
      if (!byHash.has(sha256)) byHash.set(sha256, []);
      byHash.get(sha256).push(item);
    }
    const key = normalizeTitle(item.title);
    if (key) {
      if (!byTitle.has(key)) byTitle.set(key, []);
      byTitle.get(key).push(item);
    }
  }
  const groups = [];
  const seen = new Set();
  for (const [sha256, documents] of byHash) {
    if (documents.length < 2) continue;
    groups.push({
      kind: 'file',
      key: sha256.slice(0, 12),
      reason: '同一个 PDF 文件导入了多次',
      documents: documents.map(pick),
    });
    seen.add(documents.map(item => item.id).sort().join('|'));
  }
  for (const [key, documents] of byTitle) {
    if (documents.length < 2) continue;
    // A title group that contains exactly the same documents as a file group is
    // the same finding twice; keep the stronger one.
    const signature = documents.map(item => item.id).sort().join('|');
    if (seen.has(signature)) continue;
    groups.push({
      kind: 'title',
      key,
      reason: '标题相同，可能是同一篇报告的不同副本',
      documents: documents.map(pick),
    });
  }
  return groups;
}

function pick(item) {
  return {
    id: item.id,
    title: item.title || '',
    pages: Number(item.pages) || 0,
    updatedAt: item.updatedAt || '',
    createdAt: item.createdAt || '',
    sha256: item.sha256 || '',
    tagged: !!item.tagged,
  };
}

module.exports = { groupDuplicates, normalizeTitle };
