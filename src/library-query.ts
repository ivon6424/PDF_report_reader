import type { Summary } from './types';

// Filtering and sorting run entirely on the summary objects the main process
// already returned, so changing a filter never touches the disk and never
// re-reads a document.

export type StatusKey = 'all' | 'running' | 'plain' | 'done' | 'review' | 'partial' | 'stale';
export type RangeKey = 'all' | 'week' | 'month' | 'year';
export type SortKey = 'manual' | 'recent' | 'created' | 'pages' | 'review' | 'title';

export interface LibraryFilter {
  query: string;
  status: StatusKey;
  tag: string;
  org: string;
  range: RangeKey;
  sort: SortKey;
}

export const EMPTY_FILTER: LibraryFilter = { query: '', status: 'all', tag: '', org: '', range: 'all', sort: 'manual' };

export const STATUS_OPTIONS: { key: StatusKey; label: string }[] = [
  { key: 'all', label: '全部状态' },
  { key: 'plain', label: '仅原文' },
  { key: 'done', label: '已译' },
  { key: 'review', label: '待核对' },
  { key: 'partial', label: '未译完' },
  { key: 'stale', label: '译文待同步' },
  { key: 'running', label: '处理中' },
];

export const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: 'manual', label: '手动顺序' },
  { key: 'recent', label: '最近阅读' },
  { key: 'created', label: '导入时间' },
  { key: 'pages', label: '页数' },
  { key: 'review', label: '待核对数量' },
  { key: 'title', label: '标题' },
];

export const RANGE_OPTIONS: { key: RangeKey; label: string }[] = [
  { key: 'all', label: '全部时间' },
  { key: 'week', label: '近 7 天' },
  { key: 'month', label: '近 30 天' },
  { key: 'year', label: '今年' },
];

export function stateOf(item: Summary, lockedId?: string): { key: string; text: string } {
  if (lockedId === item.id) return { key: 'running', text: '处理中' };
  if (item.review) return { key: 'review', text: `待核对 ${item.review}` };
  if (item.pending) return { key: 'partial', text: `未译完 ${item.pending}` };
  if (item.stale) return { key: 'stale', text: '译文待同步' };
  if (item.translated) return { key: 'done', text: '已译' };
  return { key: 'plain', text: '仅原文' };
}

function withinRange(item: Summary, range: RangeKey): boolean {
  if (range === 'all') return true;
  const at = new Date(item.updatedAt);
  if (Number.isNaN(at.getTime())) return false;
  const now = Date.now();
  if (range === 'week') return now - at.getTime() <= 7 * 86400000;
  if (range === 'month') return now - at.getTime() <= 30 * 86400000;
  return at.getFullYear() === new Date().getFullYear();
}

export function matchesFilter(item: Summary, filter: LibraryFilter, lockedId?: string): boolean {
  const query = filter.query.trim().toLowerCase();
  if (query) {
    // Title, organisation, author and tags are all searched: typing a bank name
    // is the most common way to find a report again.
    const haystack = [item.title, item.org, item.author, ...(item.tags || [])].join(' ').toLowerCase();
    if (!haystack.includes(query)) return false;
  }
  if (filter.status !== 'all' && stateOf(item, lockedId).key !== filter.status) return false;
  if (filter.tag && !(item.tags || []).includes(filter.tag)) return false;
  if (filter.org && item.org !== filter.org) return false;
  return withinRange(item, filter.range);
}

export function applyFilter(items: Summary[], filter: LibraryFilter, lockedId?: string): Summary[] {
  const kept = items.filter(item => matchesFilter(item, filter, lockedId));
  if (filter.sort === 'manual') return kept;
  const sorted = [...kept];
  if (filter.sort === 'recent') {
    sorted.sort((a, b) => String(b.lastOpenedAt || '').localeCompare(String(a.lastOpenedAt || '')) || b.updatedAt.localeCompare(a.updatedAt));
  } else if (filter.sort === 'created') {
    sorted.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } else if (filter.sort === 'pages') {
    sorted.sort((a, b) => (b.pages || 0) - (a.pages || 0));
  } else if (filter.sort === 'review') {
    sorted.sort((a, b) => (b.review || 0) + (b.pending || 0) - (a.review || 0) - (a.pending || 0));
  } else if (filter.sort === 'title') {
    sorted.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
  }
  return sorted;
}

export function collectValues(items: Summary[], pick: (item: Summary) => string[]): { value: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const value of pick(item)) {
      if (!value) continue;
      counts.set(value, (counts.get(value) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'zh-CN'));
}

export function filterActive(filter: LibraryFilter): boolean {
  return !!(filter.query.trim() || filter.status !== 'all' || filter.tag || filter.org || filter.range !== 'all');
}
