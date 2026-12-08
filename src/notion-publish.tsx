import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowUpRight, Check, Cloud, LoaderCircle, Link2, Trash2, X } from 'lucide-react';
import type { Language, Note, NotionProgress, NotionPublish, NotionSettings, NotionVerify } from './types';

const api = window.reader;

function languageLabel(value: Language | 'both'): string {
  return value === 'both' ? '原文与译文' : value === 'chinese' ? '中文译文' : '英文原文';
}

function shortLanguage(value: Language | 'both'): string {
  return value === 'both' ? '原文+译文' : value === 'chinese' ? '译文' : '原文';
}

// Publishing is a pure transport step: the Markdown passed in is produced by the
// same contentMarkdown()/exportContent() path as the local export. No model is
// contacted here, and the document itself is never modified.
export function NotionPublishDialog({ docId, title, language, hasChinese, chineseStale, comments, buildMarkdown, publishes, onClose, onPublished, onRemoved, inform }: {
  docId: string;
  title: string;
  language: Language;
  hasChinese: boolean;
  chineseStale?: boolean;
  comments: Note[];
  buildMarkdown: (language: Language, options?: { includeCommentsList?: boolean }) => string;
  publishes: NotionPublish[];
  onClose: () => void;
  onPublished: (record: NotionPublish) => void;
  onRemoved: (publishId: string) => void;
  inform: (message: string) => void;
}) {
  const [settings, setSettings] = useState<NotionSettings | null>(null);
  const [token, setToken] = useState('');
  const [pageUrl, setPageUrl] = useState('');
  const [mode, setMode] = useState<'append' | 'subpage'>('append');
  // Which document(s) go out: original, translation, or both in one publish.
  const [target, setTarget] = useState<Language | 'both'>(language);
  const [withComments, setWithComments] = useState(false);
  const [busy, setBusy] = useState<'publish' | 'test' | 'save' | null>(null);
  const [progress, setProgress] = useState<NotionProgress | null>(null);
  const [result, setResult] = useState<NotionPublish | null>(null);
  const [verified, setVerified] = useState<NotionVerify | null>(null);
  const [error, setError] = useState('');
  const busyRef = useRef(false);
  busyRef.current = !!busy;

  useEffect(() => {
    void api.notionSettings().then(value => {
      setSettings(value);
      setPageUrl(value.defaultPageUrl || '');
    }).catch((reason: Error) => setError(reason.message));
  }, []);

  useEffect(() => {
    if (!hasChinese) setTarget(current => current === 'english' ? current : 'english');
  }, [hasChinese]);

  useEffect(() => api.onNotionProgress(value => { if (busyRef.current) setProgress(value); }), []);
  useEffect(() => {
    const handle = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busyRef.current) onClose(); };
    document.addEventListener('keydown', handle);
    return () => document.removeEventListener('keydown', handle);
  }, [onClose]);

  async function saveToken() {
    if (!token.trim()) { setError('请填写 Notion 集成密钥。'); return; }
    setBusy('save'); setError('');
    try {
      const value = await api.saveNotionSettings({ token, clearToken: false });
      setSettings(value); setToken(''); inform('Notion 密钥已加密保存。');
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(null); }
  }

  async function test() {
    setBusy('test'); setError(''); setVerified(null);
    try {
      await api.saveNotionSettings({ defaultPageUrl: pageUrl });
      const value = await api.testNotion({ pageUrl });
      setVerified(value);
      setSettings(current => current ? { ...current, defaultPageUrl: pageUrl } : current);
      if (!value.page) inform('密钥有效。填入页面链接后可校验写入目标。');
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(null); }
  }

  async function publish() {
    if (busy) return;
    if (!pageUrl.trim()) { setError('请先粘贴 Notion 页面链接。'); return; }
    if (target !== 'english' && !hasChinese) { setError('当前文档还没有中文译文，只能发布原文。'); return; }
    setBusy('publish'); setError(''); setResult(null); setProgress({ runId: '', label: '准备发布', current: 0, total: 1 });
    try {
      // Original first, translation second: a fixed order keeps the published
      // layout predictable no matter which editor was in focus when opening.
      const languages: Language[] = target === 'both' ? ['english', 'chinese'] : [target];
      // Turning annotations into comments is what removes the closing summary;
      // the in-text markers stay so every comment keeps its anchor.
      const documents = languages.map(item => ({ language: item, markdown: buildMarkdown(item, { includeCommentsList: !useComments }) }));
      const record = await api.publishNotion(docId, {
        documents,
        ...(useComments ? { comments: publishableNotes.map(({ note, index }) => ({ index, page: note.page, language: note.language, quote: note.quote, body: note.body })) } : {}),
        language: languages[0],
        pageUrl: pageUrl.trim(),
        mode,
        title,
        // A sub-page already carries the document title; an appended section
        // keeps its own H1 so several documents can share one page.
        stripTitle: mode === 'subpage',
      });
      setResult(record);
      setSettings(current => current ? { ...current, defaultPageUrl: pageUrl.trim() } : current);
      if (record.duplicate) inform('该页面已有同样内容，本次未重复写入。');
      else { onPublished(record); inform(`已发布${languageLabel(record.language)}：${record.blocks} 个块、${record.images} 张图片。`); }
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(null); setProgress(null); }
  }

  async function undo(record: NotionPublish) {
    setBusy('publish'); setError('');
    try {
      await api.deleteNotionPublish(docId, record.id);
      inform(record.mode === 'subpage' ? '已归档本次创建的子页面。' : '已删除本次写入的块。');
      onRemoved(record.id);
      setResult(null);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(null); }
  }

  const connected = settings?.tokenConfigured;
  // Note indexes are global: the in-text marker is [备注 N]. Keep that numbering
  // and only narrow to the language(s) actually being published.
  const noteList = comments.map((note, index) => ({ note, index: index + 1 }))
    .filter(item => target === 'both' || item.note.language === target);
  const publishableNotes = noteList.filter(item => !item.note.orphaned);
  const orphanNotes = noteList.length - publishableNotes.length;
  const useComments = withComments && publishableNotes.length > 0;
  const percent = progress && progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : 0;

  return <div className="modal-backdrop"><div className="modal notion-modal">
    <div className="modal-header"><h2><Cloud size={18}/> 发布到 Notion</h2><button aria-label="关闭发布窗口" disabled={!!busy} onClick={onClose}><X size={19}/></button></div>

    <div className="notion-body">
      {!connected && <div className="notion-connect">
        <h3>连接 Notion</h3>
        <p className="settings-help">在 Notion 的集成页面创建 Internal Integration，复制密钥粘贴到这里。密钥用系统加密存储，只保存在本机。发布过程不调用任何 AI 接口。</p>
        <label className="ai-field">集成密钥<input aria-label="Notion 集成密钥" type="password" spellCheck={false} value={token} disabled={!!busy} onChange={event => setToken(event.target.value)} placeholder="ntn_..." /></label>
        <button className="button secondary" disabled={!!busy || !token.trim()} onClick={() => void saveToken()}>{busy === 'save' ? <LoaderCircle size={15} className="spin"/> : <Check size={15}/>} 保存密钥</button>
      </div>}

      {connected && <>
        <label className="ai-field">目标页面链接
          <input aria-label="目标页面链接" spellCheck={false} value={pageUrl} disabled={!!busy} onChange={event => setPageUrl(event.target.value)} placeholder="https://www.notion.so/页面标题-1f2e3d..." />
        </label>
        <p className="settings-help">打开目标页面，点右上角 … → 连接 → 添加你创建的集成，否则 Notion 会返回“找不到页面”。</p>

        <div className="notion-mode" role="radiogroup" aria-label="发布内容">
          <label><input type="radio" name="notion-target" checked={target === 'english'} disabled={!!busy} onChange={() => setTarget('english')}/> 只发布原文（英文）</label>
          <label><input type="radio" name="notion-target" checked={target === 'chinese'} disabled={!!busy || !hasChinese} onChange={() => setTarget('chinese')}/> 只发布中文译文</label>
          <label><input type="radio" name="notion-target" checked={target === 'both'} disabled={!!busy || !hasChinese} onChange={() => setTarget('both')}/> 原文与译文都发布（同一页面，原文在前，中间分隔线）</label>
        </div>
        {!hasChinese && <p className="settings-help">当前文档还没有中文译文，只能发布原文。</p>}
        {hasChinese && chineseStale && target !== 'english' && <p className="settings-help">译文对应较早的原文版本，将按当前译文内容原样发布，不会重新翻译。</p>}

        {noteList.length > 0 && <div className="notion-mode">
          <label><input type="checkbox" aria-label="把批注发布为 Notion 评论" checked={useComments} disabled={!!busy || !publishableNotes.length} onChange={event => setWithComments(event.target.checked)}/> 把批注发布为 Notion 评论（{publishableNotes.length} 条，挂在对应段落）</label>
        </div>}
        {useComments && <p className="settings-help">开启后正文不再附文末备注汇总。正文里的「备注 N」标记已指明所在句子，因此每条评论只写你的批注内容，不再复述原句。{orphanNotes > 0 ? `另有 ${orphanNotes} 条批注已失去原文位置，不会发布。` : ''}</p>}
        {!publishableNotes.length && orphanNotes > 0 && <p className="settings-help">当前语言的批注都已失去原文位置，无法发布为评论。</p>}

        <div className="notion-mode">
          <label><input type="radio" name="notion-mode" checked={mode === 'append'} disabled={!!busy} onChange={() => setMode('append')}/> 追加到该页面末尾</label>
          <label><input type="radio" name="notion-mode" checked={mode === 'subpage'} disabled={!!busy} onChange={() => setMode('subpage')}/> 在该页面下新建子页（以自己的标题命名）</label>
        </div>

        <div className="notion-summary">
          <span>内容：{languageLabel(target)}</span>
          {useComments && <span>批注作为评论：{publishableNotes.length} 条</span>}
          <span>{mode === 'subpage' ? '标题用作子页名称' : '保留文章标题作一级标题'}</span>
          <span>图片自动上传</span>
        </div>

        {verified?.page && <p className="notion-ok"><Check size={14}/> 已连接「{verified.page.title}」{verified.workspace ? ` · ${verified.workspace}` : ''} · 单文件上限 {(verified.fileLimitBytes / 1024 / 1024).toFixed(1)}MB</p>}

        {busy === 'publish' && <div className="notion-progress">
          <div className="notion-progress-label"><LoaderCircle size={14} className="spin"/> {progress?.label || '正在发布'}{progress && progress.total > 1 ? ` · ${progress.current}/${progress.total}` : ''}</div>
          <div className="notion-progress-track"><span style={{ width: `${percent}%` }}/></div>
        </div>}

        <div className="notion-actions">
          <button className="button secondary" disabled={!!busy} onClick={() => void test()}><Link2 size={15}/> 测试连接</button>
          <button className="button primary" disabled={!!busy || !pageUrl.trim()} onClick={() => void publish()}>{busy === 'publish' ? <LoaderCircle size={16} className="spin"/> : <ArrowUpRight size={16}/>} {busy === 'publish' ? '正在发布' : '开始发布'}</button>
        </div>
      </>}

      {error && <p className="notion-error"><AlertCircle size={15}/> {error}</p>}

      {result && <div className={`notion-result ${result.duplicate ? 'muted' : ''}`}>
        <p><Check size={15}/> {result.duplicate ? '内容未变化，已跳过（页面中已有同样内容）。' : `已写入${shortLanguage(result.language)}：${result.blocks} 个块、${result.images} 张图片。`}</p>
        <a href={result.pageUrl} onClick={event => { event.preventDefault(); void api.openNotionPage(result.pageUrl); }}>{result.pageUrl}</a>
        {result.comments && <p className="settings-help">批注：{result.comments.posted.length} 条已发布为评论{result.comments.failed.length > 0 ? `，${result.comments.failed.length} 条失败` : ''}{result.comments.skipped > 0 ? `，${result.comments.skipped} 条因原文位置丢失被跳过` : ''}。</p>}
        {result.warnings.length > 0 && <ul className="notion-warnings">{result.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
      </div>}

      {publishes.length > 0 && <div className="notion-history">
        <h3>最近的发布</h3>
        {publishes.slice(0, 5).map(record => <div className="notion-history-row" key={record.id}>
          <div><strong>{new Date(record.at).toLocaleString('zh-CN')}</strong><span>{record.mode === 'subpage' ? '子页' : '追加'} · {shortLanguage(record.language)} · {record.blocks} 块{record.comments ? ` · ${record.comments.posted.length} 评论` : ''}</span></div>
          <button className="text-button" disabled={!!busy} onClick={() => void undo(record)}><Trash2 size={13}/> 撤销</button>
        </div>)}
      </div>}
    </div>
  </div></div>;
}
