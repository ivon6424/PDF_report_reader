import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowDown, ArrowUp, BarChart3, ChevronDown, ChevronFirst, ChevronRight, CopyCheck, FileText, Folder, FolderPlus, GripVertical, Info, LoaderCircle, MoreHorizontal, Pencil, RotateCcw, Tag, Trash2, X } from 'lucide-react';
import type { DuplicateGroup, LibraryFolder, LibraryFolderAction, LibraryStats, Summary } from './types';
import { applyFilter, collectValues, EMPTY_FILTER, filterActive, RANGE_OPTIONS, SORT_OPTIONS, stateOf, STATUS_OPTIONS, type LibraryFilter } from './library-query';
import { DocumentInfoDialog } from './info-panel';
import { formatBytes } from './format';

const api = window.reader;

interface Props {
  documents: Summary[]; query: string; activeId?: string; busy: boolean; lockedId?: string;
  folders: LibraryFolder[]; assignments: Record<string, string>;
  onFolder(action: LibraryFolderAction): Promise<boolean>;
  onOpen(id: string): void;
  onMove(id: string, beforeId: string | null): Promise<boolean>;
  onRename(id: string, title: string): Promise<boolean>;
  onDelete(id: string): Promise<boolean>;
  onDeleteMany(ids: string[]): Promise<boolean>;
  onRestore(id: string): Promise<boolean>;
  onTrash(): Promise<{ id: string; title: string }[] | null>;
  onTags(id: string, tags: string[]): Promise<boolean>;
}

type Dialog =
  | { kind: 'rename'; item: Summary }
  | { kind: 'delete'; item: Summary }
  | { kind: 'folder-create' }
  | { kind: 'folder-rename'; folder: LibraryFolder }
  | { kind: 'folder-delete'; folder: LibraryFolder }
  | { kind: 'tags'; item: Summary }
  | { kind: 'tags-batch' }
  | { kind: 'move-batch' }
  | { kind: 'delete-batch' };

function parseTags(value: string): string[] {
  return [...new Set(value.split(/[,，、]/).map(part => part.trim()).filter(Boolean))];
}

export function DocumentLibrary(props: Props) {
  const { documents, activeId, busy, folders, assignments } = props;
  const [filter, setFilter] = useState<LibraryFilter>({ ...EMPTY_FILTER, query: props.query });
  const [menu, setMenu] = useState<string | null>(null);
  const [folderMenu, setFolderMenu] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [name, setName] = useState('');
  const [tagDraft, setTagDraft] = useState('');
  const [batchFolder, setBatchFolder] = useState('');
  const [trash, setTrash] = useState<{ id: string; title: string }[] | null>(null);
  const [purgeTarget, setPurgeTarget] = useState<{ id: string | null; title: string } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  const [folderDrop, setFolderDrop] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [statsOpen, setStatsOpen] = useState(false);
  const [stats, setStats] = useState<LibraryStats | null>(null);
  const [statsBusy, setStatsBusy] = useState(false);
  const [duplicatesOpen, setDuplicatesOpen] = useState(false);
  const [duplicates, setDuplicates] = useState<DuplicateGroup[] | null>(null);
  const [duplicateBusy, setDuplicateBusy] = useState(false);
  const [infoId, setInfoId] = useState<string | null>(null);
  const [error, setError] = useState('');
  // The sidebar is narrow: status and sort stay visible, the rest is folded
  // away until needed so the document list keeps its height.
  const [moreFilters, setMoreFilters] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const modal = useRef<HTMLDivElement>(null);
  const dragId = useRef<string | null>(null);

  useEffect(() => { setFilter(current => current.query === props.query ? current : { ...current, query: props.query }); }, [props.query]);
  // Selection must not survive a deletion or a document that disappeared.
  useEffect(() => {
    setSelected(current => {
      const next = new Set([...current].filter(id => documents.some(doc => doc.id === id)));
      return next.size === current.size ? current : next;
    });
  }, [documents]);
  useEffect(() => { if (menu) container.current?.querySelector('.document-menu')?.scrollIntoView({ block: 'nearest' }); }, [menu]);

  const closeAll = () => { setDialog(null); setTrash(null); setStatsOpen(false); setDuplicatesOpen(false); setPurgeTarget(null); setError(''); };
  useEffect(() => {
    function close(event: PointerEvent) { if (!(event.target as Element).closest('.document-row, .doc-group-head, .folder-menu')) { setMenu(null); setFolderMenu(null); } }
    function keys(event: KeyboardEvent) {
      if (event.key === 'Escape' && !busy) closeAll();
    }
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', keys);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', keys); };
  }, [busy]);
  useEffect(() => {
    if (!dialog && trash === null && !statsOpen && !duplicatesOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    modal.current?.querySelector<HTMLElement>('input, button:not(:disabled), select')?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [dialog, trash !== null, statsOpen, duplicatesOpen]);

  const filtered = useMemo(() => applyFilter(documents, filter, props.lockedId), [documents, filter, props.lockedId]);
  const tagValues = useMemo(() => collectValues(documents, item => item.tags || []), [documents]);
  const orgValues = useMemo(() => collectValues(documents, item => item.org ? [item.org] : []), [documents]);
  // Manual ordering only makes sense when neither a filter nor a sort hides
  // rows: moving a document relative to an invisible neighbour would be wrong.
  const canReorder = filter.sort === 'manual' && !filterActive(filter);
  const hasFilter = filterActive(filter);
  const extraActive = !!(filter.tag || filter.org || filter.range !== 'all');

  // Folders only change how documents are grouped; the order inside each group
  // stays the same global order the drag handles already manage.
  const groups = useMemo(() => {
    const buckets = new Map<string, Summary[]>();
    for (const folder of folders) buckets.set(folder.id, []);
    const loose: Summary[] = [];
    for (const item of filtered) {
      const folderId = assignments[item.id];
      if (folderId && buckets.has(folderId)) buckets.get(folderId)!.push(item);
      else loose.push(item);
    }
    return { buckets, loose };
  }, [filtered, folders, assignments]);

  const selectedDocuments = documents.filter(item => selected.has(item.id));
  const selectedCount = selectedDocuments.length;

  function toggleSelected(id: string, value: boolean) {
    setSelected(current => {
      const next = new Set(current);
      if (value) next.add(id); else next.delete(id);
      return next;
    });
  }
  function toggleAll(value: boolean) {
    setSelected(value ? new Set(filtered.map(item => item.id)) : new Set());
  }

  async function move(id: string, beforeId: string | null) { setMenu(null); await props.onMove(id, beforeId); }
  async function assign(id: string, folderId: string | null) { setMenu(null); await props.onFolder({ action: 'assign', documentId: id, folderId }); }

  async function submit() {
    if (!dialog || busy) return;
    const trimmed = name.trim();
    let ok = false;
    if (dialog.kind === 'rename') ok = await props.onRename(dialog.item.id, trimmed);
    else if (dialog.kind === 'delete') ok = await props.onDelete(dialog.item.id);
    else if (dialog.kind === 'folder-create') ok = await props.onFolder({ action: 'create', name: trimmed });
    else if (dialog.kind === 'folder-rename') ok = await props.onFolder({ action: 'rename', id: dialog.folder.id, name: trimmed });
    else if (dialog.kind === 'folder-delete') ok = await props.onFolder({ action: 'delete', id: dialog.folder.id });
    else if (dialog.kind === 'tags') ok = await props.onTags(dialog.item.id, parseTags(tagDraft));
    else if (dialog.kind === 'tags-batch') {
      const tags = parseTags(tagDraft);
      ok = true;
      for (const item of selectedDocuments) if (!(await props.onTags(item.id, tags))) { ok = false; break; }
      if (ok) setSelected(new Set());
    } else if (dialog.kind === 'move-batch') {
      ok = true;
      for (const item of selectedDocuments) {
        if (await props.onFolder({ action: 'assign', documentId: item.id, folderId: batchFolder || null })) continue;
        ok = false; break;
      }
      if (ok) setSelected(new Set());
    } else if (dialog.kind === 'delete-batch') {
      ok = await props.onDeleteMany(selectedDocuments.map(item => item.id));
      if (ok) setSelected(new Set());
    }
    if (ok) { setDialog(null); setName(''); setTagDraft(''); }
  }

  async function purge(id: string | null) {
    setError('');
    try {
      const result = await api.purgeTrash(id);
      setTrash(result.trash);
      setPurgeTarget(null);
    } catch (reason) { setError((reason as Error).message); }
  }
  async function openStats() {
    setStatsOpen(true); setStats(null); setStatsBusy(true); setError('');
    try { setStats(await api.libraryStats()); }
    catch (reason) { setError((reason as Error).message); }
    finally { setStatsBusy(false); }
  }
  async function openDuplicates() {
    setDuplicatesOpen(true); setDuplicates(null); setDuplicateBusy(true); setError('');
    try { setDuplicates(await api.scanDuplicates()); }
    catch (reason) { setError((reason as Error).message); }
    finally { setDuplicateBusy(false); }
  }

  function renderRow(item: Summary) {
    const index = documents.findIndex(doc => doc.id === item.id);
    const state = stateOf(item, props.lockedId);
    const checked = selected.has(item.id);
    const tags = item.tags || [];
    return <div key={item.id} data-document-id={item.id} className={`document-row ${dragging === item.id ? 'dragging' : ''} ${checked ? 'checked' : ''} ${drop?.id === item.id ? drop.after ? 'drop-after' : 'drop-before' : ''}`}
      draggable={!busy && (canReorder || folders.length > 0)} onDragStart={event => {
        if (busy || (event.target as HTMLElement).closest('.document-actions, .document-menu, .row-check')) { event.preventDefault(); return; }
        dragId.current = item.id; setDragging(item.id); setMenu(null);
        event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', item.id);
      }} onDragOver={event => {
        if (busy || !canReorder || !dragId.current || dragId.current === item.id) return;
        event.preventDefault(); event.dataTransfer.dropEffect = 'move';
        const bounds = event.currentTarget.getBoundingClientRect();
        setDrop({ id: item.id, after: event.clientY > bounds.top + bounds.height / 2 });
      }} onDrop={event => {
        if (!canReorder) return;
        event.preventDefault(); const id = dragId.current;
        const bounds = event.currentTarget.getBoundingClientRect();
        const after = event.clientY > bounds.top + bounds.height / 2;
        dragId.current = null; setDragging(null); setDrop(null);
        if (!busy && id && id !== item.id) void move(id, after ? documents[index + 1]?.id || null : item.id);
      }} onDragEnd={() => { dragId.current = null; setDragging(null); setDrop(null); }}>
      <div className="document-row-main">
        <input type="checkbox" className="row-check" aria-label={`选择：${item.title}`} checked={checked} disabled={busy} onChange={event => toggleSelected(item.id, event.target.checked)} onClick={event => event.stopPropagation()}/>
        {canReorder && <span className="document-grip" title="拖动调整文档顺序"><GripVertical size={13}/></span>}
        <button disabled={busy} className={`document-item ${activeId === item.id ? 'selected' : ''}`} onClick={() => { setMenu(null); props.onOpen(item.id); }} title={`${item.title}${item.org ? ` · ${item.org}` : ''}`}>
          <div className="document-icon"><FileText size={16}/></div>
          <div className="document-body">
            <strong>{item.title}</strong>
            <div className="doc-meta">
              <span className="meta-pages">{item.pages ? `${item.pages} 页` : item.sourceType === 'web' ? '网页' : 'Markdown'}</span>
              <span className="meta-date">{new Date(item.updatedAt).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' })}</span>
              <span className={`doc-state ${state.key}`} title={`文档状态：${state.text}`}>{state.text}</span>
            </div>
            {item.org && <span className="document-org" title={item.org}>{item.org}</span>}
            {tags.length > 0 && <span className="doc-tags">{tags.slice(0, 3).map(tag => <em key={tag}>{tag}</em>)}{tags.length > 3 && <em>+{tags.length - 3}</em>}</span>}
          </div>
        </button>
        <button className="document-actions" aria-label={`文档操作：${item.title}`} aria-expanded={menu === item.id} disabled={busy} onClick={() => { setFolderMenu(null); setMenu(menu === item.id ? null : item.id); }} title="文档操作"><MoreHorizontal size={17}/></button>
      </div>
      {menu === item.id && <div className="document-menu" aria-label={`${item.title}的操作`}>
        <button disabled={busy || props.lockedId === item.id} onClick={() => { setDialog({ kind: 'rename', item }); setName(item.title); setMenu(null); }}><Pencil size={14}/> 重命名</button>
        <button disabled={busy} onClick={() => { setTagDraft((item.tags || []).join(', ')); setDialog({ kind: 'tags', item }); setMenu(null); }}><Tag size={14}/> 标签</button>
        <button disabled={busy} onClick={() => { setMenu(null); setInfoId(item.id); }}><Info size={14}/> 文档信息</button>
        {canReorder && <>
          <button disabled={busy || index === 0} onClick={() => void move(item.id, documents[index - 1].id)}><ArrowUp size={14}/> 上移</button>
          <button disabled={busy || index === documents.length - 1} onClick={() => void move(item.id, documents[index + 2]?.id || null)}><ArrowDown size={14}/> 下移</button>
          <button disabled={busy || index === 0} onClick={() => void move(item.id, documents[0].id)}><ChevronFirst size={14}/> 移到顶部</button>
          <button disabled={busy || index === documents.length - 1} onClick={() => void move(item.id, null)}><ArrowDown size={14}/> 移到底部</button>
        </>}
        {folders.length > 0 && <>
          <span className="document-menu-label">移动到文件夹</span>
          <button disabled={busy || !assignments[item.id]} onClick={() => void assign(item.id, null)}>未分组</button>
          {folders.map(folder => <button key={folder.id} disabled={busy || assignments[item.id] === folder.id} onClick={() => void assign(item.id, folder.id)}>{folder.name}</button>)}
        </>}
        <button className="danger-text" disabled={busy || props.lockedId === item.id} onClick={() => { setDialog({ kind: 'delete', item }); setMenu(null); }}><Trash2 size={14}/> 删除文档</button>
      </div>}
    </div>;
  }

  function renderGroup(folder: LibraryFolder | null, items: Summary[]) {
    if (!folder) return <div className="doc-group" key="loose">
      <div className="doc-group-head"><span className="doc-group-title static">未分组</span><small>{items.length}</small></div>
      {items.map(renderRow)}
    </div>;
    const open = !collapsed[folder.id];
    return <div className="doc-group" key={folder.id}>
      <div className={`doc-group-head ${folderDrop === folder.id ? 'folder-drop' : ''}`}
        onDragOver={event => { if (!dragId.current || busy) return; event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setFolderDrop(folder.id); }}
        onDragLeave={() => setFolderDrop(current => current === folder.id ? null : current)}
        onDrop={event => {
          if (!dragId.current) return;
          event.preventDefault(); const id = dragId.current;
          dragId.current = null; setDragging(null); setDrop(null); setFolderDrop(null);
          if (!busy) void assign(id, folder.id);
        }}>
        <button className="doc-group-title" aria-expanded={open} disabled={busy} onClick={() => setCollapsed(current => ({ ...current, [folder.id]: open }))}>{open ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}<Folder size={13}/> {folder.name}</button>
        <small>{items.length}</small>
        <button className="doc-group-more" aria-label={`文件夹操作：${folder.name}`} aria-expanded={folderMenu === folder.id} disabled={busy} onClick={() => { setMenu(null); setFolderMenu(folderMenu === folder.id ? null : folder.id); }}><MoreHorizontal size={14}/></button>
      </div>
      {folderMenu === folder.id && <div className="document-menu folder-menu">
        <button disabled={busy} onClick={() => { setDialog({ kind: 'folder-rename', folder }); setName(folder.name); setFolderMenu(null); }}><Pencil size={14}/> 重命名</button>
        <button className="danger-text" disabled={busy} onClick={() => { setDialog({ kind: 'folder-delete', folder }); setFolderMenu(null); }}><Trash2 size={14}/> 删除文件夹</button>
      </div>}
      {open && items.map(renderRow)}
    </div>;
  }

  const title = statsOpen ? '文档库统计'
    : duplicatesOpen ? '重复检查'
      : dialog?.kind === 'folder-create' ? '新建文件夹'
        : dialog?.kind === 'folder-rename' ? '重命名文件夹'
          : dialog?.kind === 'folder-delete' ? '删除文件夹'
            : dialog?.kind === 'rename' ? '重命名文档'
              : dialog?.kind === 'tags' ? '编辑标签'
                : dialog?.kind === 'tags-batch' ? `为 ${selectedCount} 篇文档设置标签`
                  : dialog?.kind === 'move-batch' ? `移动 ${selectedCount} 篇文档`
                    : dialog?.kind === 'delete-batch' ? `删除 ${selectedCount} 篇文档`
                      : dialog ? '删除文档' : '回收站';
  const isFolderDialog = dialog?.kind === 'folder-create' || dialog?.kind === 'folder-rename';
  const isTagDialog = dialog?.kind === 'tags' || dialog?.kind === 'tags-batch';
  const folderCount = dialog?.kind === 'folder-rename' || dialog?.kind === 'folder-delete'
    ? (groups.buckets.get(dialog.folder.id) || []).length : 0;
  const modalOpen = !!dialog || trash !== null || statsOpen || duplicatesOpen;

  return <div ref={container} className="library-content">
    <div className="library-heading"><span>我的文档</span><small>{hasFilter ? `${filtered.length} / ${documents.length}` : documents.length}</small></div>

    {documents.length > 0 && <div className="library-filters">
      <select aria-label="按状态筛选" value={filter.status} disabled={busy} onChange={event => setFilter({ ...filter, status: event.target.value as LibraryFilter['status'] })}>
        {STATUS_OPTIONS.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
      </select>
      <select aria-label="排序方式" value={filter.sort} disabled={busy} onChange={event => setFilter({ ...filter, sort: event.target.value as LibraryFilter['sort'] })}>
        {SORT_OPTIONS.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
      </select>
      {tagValues.length > 0 && (moreFilters || extraActive) && <select aria-label="按标签筛选" value={filter.tag} disabled={busy} onChange={event => setFilter({ ...filter, tag: event.target.value })}>
        <option value="">全部标签</option>
        {tagValues.map(item => <option key={item.value} value={item.value}>{item.value}（{item.count}）</option>)}
      </select>}
      {orgValues.length > 0 && (moreFilters || extraActive) && <select aria-label="按机构筛选" value={filter.org} disabled={busy} onChange={event => setFilter({ ...filter, org: event.target.value })}>
        <option value="">全部机构</option>
        {orgValues.map(item => <option key={item.value} value={item.value}>{item.value}（{item.count}）</option>)}
      </select>}
      {(moreFilters || extraActive) && <select aria-label="按更新时间筛选" value={filter.range} disabled={busy} onChange={event => setFilter({ ...filter, range: event.target.value as LibraryFilter['range'] })}>
        {RANGE_OPTIONS.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
      </select>}
      <button className="text-button filter-more" disabled={busy} aria-expanded={moreFilters || extraActive} onClick={() => setMoreFilters(value => !value)}>{moreFilters ? '收起' : '更多筛选'}</button>
      {hasFilter && <button className="text-button filter-clear" disabled={busy} onClick={() => setFilter({ ...EMPTY_FILTER, sort: filter.sort })}>清除筛选</button>}
    </div>}

    {selectedCount > 0 && <div className="batch-bar">
      <span>已选 {selectedCount}</span>
      <button disabled={busy} onClick={() => { setBatchFolder(''); setDialog({ kind: 'move-batch' }); }}>移入</button>
      <button disabled={busy} onClick={() => { setTagDraft(''); setDialog({ kind: 'tags-batch' }); }}>标签</button>
      <button className="danger-text" disabled={busy} onClick={() => setDialog({ kind: 'delete-batch' })}>删除</button>
      <button disabled={busy} onClick={() => setSelected(new Set())}>取消</button>
    </div>}

    {filtered.length > 1 && <label className="select-all"><input type="checkbox" checked={selectedCount > 0 && filtered.every(item => selected.has(item.id))} ref={element => { if (element) element.indeterminate = selectedCount > 0 && !filtered.every(item => selected.has(item.id)); }} disabled={busy} onChange={event => toggleAll(event.target.checked)}/> 全选当前列表</label>}

    <nav className="document-list" aria-label="文档库">
      {folders.length === 0 ? filtered.map(renderRow) : <>
        {folders.map(folder => renderGroup(folder, groups.buckets.get(folder.id) || []))}
        {groups.loose.length > 0 && renderGroup(null, groups.loose)}
      </>}
      {!filtered.length && <div className="library-empty">{documents.length ? (hasFilter ? '没有匹配的文档' : '没有文档') : '导入后，文档会保存在这里'}</div>}
    </nav>

    <div className="library-manage">
      <button disabled={busy} onClick={() => { setName(''); setDialog({ kind: 'folder-create' }); }}><FolderPlus size={13}/> 新建文件夹</button>
      <button disabled={busy} onClick={async () => { const result = await props.onTrash(); if (result) setTrash(result); }}><Trash2 size={13}/> 回收站</button>
      <button disabled={busy} onClick={() => void openDuplicates()}><CopyCheck size={13}/> 重复检查</button>
      <button disabled={busy} onClick={() => void openStats()}><BarChart3 size={13}/> 统计</button>
    </div>

    {modalOpen && <div className="modal-backdrop" onClick={event => { if (event.target === event.currentTarget && !busy) closeAll(); }}>
      <div ref={modal} role="dialog" aria-modal="true" aria-labelledby="library-dialog-title" className="modal library-modal" onKeyDown={event => {
        if (event.key !== 'Tab') return;
        const elements = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input, button:not(:disabled), select'));
        const first = elements[0], last = elements[elements.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }}>
        <div className="modal-header"><h2 id="library-dialog-title">{title}</h2><button aria-label="关闭文档管理" disabled={busy} onClick={closeAll}><X size={19}/></button></div>

        {statsOpen ? <div className="stats-panel">
          {statsBusy || !stats ? <p className="settings-help"><LoaderCircle size={15} className="spin"/> 正在统计本地占用…</p> : <>
            <div className="info-grid">
              <div><span>文档</span><strong>{stats.documents}</strong></div>
              <div><span>总页数</span><strong>{stats.pages}</strong></div>
              <div><span>已译</span><strong>{stats.translated}</strong></div>
              <div><span>待核对</span><strong>{stats.review}</strong></div>
              <div><span>未译段</span><strong>{stats.pending}</strong></div>
              <div><span>批注</span><strong>{stats.notes}</strong></div>
            </div>
            <p className="settings-help">文档目录占用 {formatBytes(stats.bytes)}；回收站 {stats.trashCount} 篇、{formatBytes(stats.trashBytes)}。</p>
            {stats.trashBytes > 0 && <p className="settings-help">回收站内容可以恢复到文档库，也可以彻底删除以释放空间。</p>}
          </>}
        </div> : duplicatesOpen ? <div className="duplicate-panel">
          {duplicateBusy || !duplicates ? <p className="settings-help"><LoaderCircle size={15} className="spin"/> 正在比对文件指纹与标题…</p>
            : duplicates.length === 0 ? <p className="settings-help">没有发现重复文档。比对依据是 PDF 文件指纹与标题，只提示、不自动处理。</p>
              : <>
                <p className="settings-help">发现 {duplicates.length} 组可能重复。请自行确认后删除不需要的副本，应用不会自动合并。</p>
                {duplicates.map((group, groupIndex) => <div className="duplicate-group" key={`${group.kind}-${group.key}-${groupIndex}`}>
                  <strong>{group.reason}</strong>
                  {group.documents.map(item => <button key={item.id} className="duplicate-row" disabled={busy} onClick={() => { closeAll(); props.onOpen(item.id); }}>
                    <span>{item.title}</span><small>{item.pages} 页 · {new Date(item.updatedAt).toLocaleDateString('zh-CN')}</small>
                  </button>)}
                </div>)}
              </>}
        </div> : dialog ? <form onSubmit={event => { event.preventDefault(); void submit(); }}>
          {dialog.kind === 'rename' ? <label className="ai-field">文档名称<input autoFocus aria-label="文档名称" maxLength={300} value={name} disabled={busy} onChange={event => setName(event.target.value)}/></label>
            : dialog.kind === 'delete' ? <><p>将“{dialog.item.title}”移至回收站？</p><p className="settings-help">原始文件、译文、备注、对话及历史版本会一起保留，可从回收站恢复。电脑上导入前的原文件不受影响。</p></>
              : dialog.kind === 'delete-batch' ? <><p>将选中的 {selectedCount} 篇文档移至回收站？</p><p className="settings-help">这些文档可以随时从回收站恢复；不会删除电脑上的原始文件。</p><ul className="batch-list">{selectedDocuments.slice(0, 8).map(item => <li key={item.id}>{item.title}</li>)}{selectedCount > 8 && <li>…另有 {selectedCount - 8} 篇</li>}</ul></>
                : dialog.kind === 'folder-delete' ? <><p>删除文件夹“{dialog.folder.name}”？</p><p className="settings-help">其中的 {folderCount} 篇文档会回到「未分组」，文档本身不会被删除。</p></>
                  : isTagDialog ? <>
                    <label className="ai-field">标签<input autoFocus aria-label="标签" maxLength={200} value={tagDraft} disabled={busy} onChange={event => setTagDraft(event.target.value)} placeholder="用逗号分隔，例如：宏观, 利率, 待读"/></label>
                    <p className="settings-help">每篇最多 8 个标签，每个不超过 20 个字符。留空保存即清除全部标签。标签保存在本地，不会写入文档内容。</p>
                    {dialog.kind === 'tags-batch' && <p className="settings-help">将替换这 {selectedCount} 篇文档的现有标签。</p>}
                  </>
                    : dialog.kind === 'move-batch' ? <>
                      <label className="ai-field">目标文件夹<select aria-label="目标文件夹" value={batchFolder} disabled={busy} onChange={event => setBatchFolder(event.target.value)}>
                        <option value="">未分组</option>
                        {folders.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
                      </select></label>
                      <p className="settings-help">只改变分组，不改变文档顺序，也不会修改文档内容。</p>
                    </>
                      : <label className="ai-field">文件夹名称<input autoFocus aria-label="文件夹名称" maxLength={60} value={name} disabled={busy} onChange={event => setName(event.target.value)} placeholder="例如：投行研报"/></label>}
          {error && <p className="notion-error"><AlertCircle size={15}/> {error}</p>}
          <div className="library-dialog-actions">
            <button className="button secondary" type="button" disabled={busy} onClick={() => { setDialog(null); setError(''); }}>取消</button>
            <button className="button primary" type="submit" disabled={busy || (isFolderDialog && !name.trim())}>
              {dialog.kind === 'rename' ? '保存名称'
                : dialog.kind === 'delete' ? '移至回收站'
                  : dialog.kind === 'delete-batch' ? `删除 ${selectedCount} 篇`
                    : isTagDialog ? '保存标签'
                      : dialog.kind === 'move-batch' ? '移动'
                        : dialog.kind === 'folder-create' || dialog.kind === 'folder-rename' ? '保存' : '删除文件夹'}
            </button>
          </div>
        </form> : <>
          <p className="settings-help">已删除的文档保留在本机，恢复后可继续阅读和编辑。彻底删除不可撤销。</p>
          {error && <p className="notion-error"><AlertCircle size={15}/> {error}</p>}
          {purgeTarget && <div className="purge-confirm">
            <p><strong>{purgeTarget.id ? `彻底删除“${purgeTarget.title}”？` : '清空回收站？'}</strong></p>
            <p className="settings-help">原始 PDF、译文、备注与历史版本将从此电脑移除，无法撤销。</p>
            <div className="library-dialog-actions"><button className="button secondary" disabled={busy} onClick={() => setPurgeTarget(null)}>取消</button><button className="button danger" disabled={busy} onClick={() => void purge(purgeTarget.id)}>确认彻底删除</button></div>
          </div>}
          <div className="trash-list">{trash?.length ? trash.map(item => <div className="trash-item" key={item.id}><span title={item.title}>{item.title}</span><div className="trash-actions"><button className="button secondary" disabled={busy} onClick={async () => { if (await props.onRestore(item.id)) setTrash(current => current?.filter(doc => doc.id !== item.id) || []); }}><RotateCcw size={14}/> 恢复</button><button className="text-button danger-text" disabled={busy} onClick={() => setPurgeTarget({ id: item.id, title: item.title })}>彻底删除</button></div></div>) : <p className="library-empty">回收站为空</p>}</div>
          {!!trash?.length && !purgeTarget && <button className="text-button danger-text trash-clear" disabled={busy} onClick={() => setPurgeTarget({ id: null, title: '回收站' })}>清空回收站（{trash.length} 篇）</button>}
        </>}
      </div>
    </div>}
    {infoId && <DocumentInfoDialog id={infoId} onClose={() => setInfoId(null)}/>}
  </div>;
}
