import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Editor, JSONContent } from '@tiptap/core';
import { BookOpen, Plus, Search, FileText, Languages, Download, Highlighter, Bold, Italic, MessageSquare, ChevronLeft, ChevronRight, Settings, PanelRightClose, PanelRightOpen, Check, LoaderCircle, FolderOpen, Archive, RotateCcw, X, ArrowUpRight, FileCheck, Moon, Sun, Underline, Strikethrough, Undo2, Redo2, ScanText, NotebookPen, List, ZoomIn, Minus, AlertCircle, Pencil, CheckCheck, LibraryBig, Cloud, Save, Info, Upload, Maximize2, Minimize2, Sparkles, Link2, Copy } from 'lucide-react';
import { ReaderEditor, noteIds, parseRichContent, selectedOrganization } from './editor';
import { clipboardHtml, contentMarkdown, exportContent, initialHtml, markdownHtml } from './markdown';
import { contentHtml, pdfHtml } from './pdf';
import { formatTokens, formatMoney } from './format';
import { AiSettingsForm } from './ai-settings';
import { ChatPanel } from './chat-panel';
import { DocumentLibrary } from './library';
import { useBilingualHighlight } from './bilingual-hover';
import { mirrorMark, toggleMark } from './mark-sync';
import { AiDecisionPanel, acceptKey, decisionCount, type DecisionEntry } from './ai-decisions';
import { TranslationReviewBar } from './translation-review-bar';
import { progressSignature, progressVisible, readDismissed, reviewsSignature, reviewsVisible, writeDismissed, type DismissedMap } from './notice-dismiss';
import { NotionPublishDialog } from './notion-publish';
import type { Document, Summary, Language, Health, Note, Progress, AiSettings, ReaderPreferences, CleanupPreview, SelectionContext, ChatScope, ChatCitation, ChatMessage, TaskOptions, TranslationReview, UsageStat, LibraryFolders, LibraryFolderAction, ExternalOpen } from './types';

type Mode = 'english' | 'chinese' | 'both';
type Panel = 'chat' | 'notes' | 'source' | 'quality' | 'decisions';
const date = (value: string) => new Date(value).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
const api = window.reader;
// Reading scale. Ctrl+wheel zooms the whole sheet: the paper widens, and its
// padding, headings and body text grow by the same ratio, so a line keeps the
// same number of characters. The paper stops at the reading area edge, so no
// sideways scrolling appears, and the app chrome never changes size.
const ZOOM_MIN = 0.7, ZOOM_MAX = 2, ZOOM_STEP = 0.1;
const clampZoom = (value: number) => Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value)) * 100) / 100;
// Body size at the current scale; empty content still needs one value.
const readerFontSize = (base: number, scale: number) => Math.round(base * scale * 10) / 10;
// The paper carries no CSS `zoom`, so layout and visual pixels agree.
// Kept as the divisor for scroll math in case a scale is ever reintroduced.
function layoutRatio(element: HTMLElement) {
  const layoutWidth = element.offsetWidth;
  return layoutWidth ? element.getBoundingClientRect().width / layoutWidth : 1;
}
// A resized sidebar must never squeeze the reading area below a usable width.
const libraryLimit = () => Math.max(220, Math.min(460, window.innerWidth - 560));
function semanticContent(content: JSONContent | null): string {
  if (!content) return '';
  if (content.type === 'text') return content.text || '';
  if (content.type === 'image') return `image:${content.attrs?.src || ''}`;
  return `${content.type}(${content.content?.map(child => semanticContent(child)).join('') || ''})`;
}
// Token and price per finished task. Only the latest run of each kind is stored
// on the document, so the panel describes the most recent conversion/translation.
function usageRows(doc: Document): { label: string; usage: UsageStat }[] {
  const rows: { label: string; usage: UsageStat }[] = [];
  if (doc.preflightAudit?.usage) rows.push({ label: '结构预审', usage: doc.preflightAudit.usage });
  if (doc.visualAudit?.usage) rows.push({ label: '视觉核对', usage: doc.visualAudit.usage });
  if (doc.aiOrganization?.usage) rows.push({ label: 'AI 整理', usage: doc.aiOrganization.usage });
  if (doc.translation?.usage) rows.push({ label: '翻译', usage: doc.translation.usage });
  return rows.filter(row => (row.usage.prompt_tokens || 0) + (row.usage.completion_tokens || 0) > 0);
}
function costSentence(usage?: UsageStat): string {
  if (!usage?.cost?.priced) return '';
  return `本次约 ¥${formatMoney(usage.cost.total)}（输入 ${formatTokens(usage.prompt_tokens)} / 输出 ${formatTokens(usage.completion_tokens)} tokens）。`;
}

export default function App() {
  const [documents, setDocuments] = useState<Summary[]>([]);
  const [doc, setDoc] = useState<Document | null>(null);
  const docRef = useRef<Document | null>(null);
  const [health, setHealth] = useState<Health>({ ready: false, modelReady: false });
  const [aiConfig, setAiConfig] = useState<AiSettings | null>(null);
  const [booting, setBooting] = useState(true);
  const [query, setQuery] = useState('');
  const [mode, setMode] = useState<Mode>('english');
  const [panel, setPanel] = useState<Panel>('chat');
  const [panelOpen, setPanelOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  // Formatting is mirrored between the two columns by default; text edits never
  // are. The preference lives in localStorage like the other view settings.
  const [markSync, setMarkSync] = useState(() => localStorage.getItem('reader-mark-sync') !== 'false');
  const [page, setPage] = useState(1);
  const [fontSize, setFontSize] = useState(Number(localStorage.getItem('reader-font-size')) || 18);
  const [readingWidth,setReadingWidth]=useState(Number(localStorage.getItem('reader-width'))||840);
  const [libraryTab,setLibraryTab]=useState<'library'|'outline'>('library');
  const [libraryOpen,setLibraryOpen]=useState(true);
  const [panelWidth,setPanelWidth]=useState(Number(localStorage.getItem('reader-panel-width'))||380);
  // null means "follow the stylesheet": the sidebar keeps the width the
  // responsive rules choose until the user drags the handle themselves.
  const [libraryWidth,setLibraryWidth]=useState<number|null>(()=>{const raw=localStorage.getItem('reader-library-width');const value=Number(raw);return raw&&Number.isFinite(value)&&value>=180?Math.round(value):null;});
  const [preferences,setPreferences]=useState<ReaderPreferences>({ignoreFootnotes:true,ignoreContacts:true});
  const [cleanup,setCleanup]=useState<CleanupPreview|null>(null);
  const [cleanupChosen,setCleanupChosen]=useState<string[]>([]);
  const [reviews,setReviews]=useState<TranslationReview[]>([]);
  const [selection,setSelection]=useState<SelectionContext>({language:'english',indexes:[],quote:''});
  const selectionRef=useRef<SelectionContext>(selection);
  const [tableZoom,setTableZoom]=useState<string|null>(null);
  const [dark, setDark] = useState(localStorage.getItem('reader-dark') === 'true');
  const [foreground, setBusy] = useState(false);
  const foregroundRef = useRef(false);
  const [background, setBackground] = useState<{taskId:string;documentId?:string;label:string;cancelled:boolean;startedAt:number;title?:string}|null>(null);
  const backgroundRef = useRef<typeof background>(null);
  const navigation = useRef(0);
  const busy = foreground || !!(background?.documentId && background.documentId === doc?.id);
  const processing = foreground || !!background;
  const processingRef = useRef(false);
  processingRef.current = processing;
  const [progress, setProgress] = useState<Progress | null>(null);
  // 进度条的两个来源：progressMax 是合成后的总进度（只增不减），lastFrameAt 用来
  // 判断“这一步还能不能细分”。clock 每秒走一格，让用时和空档提示自己刷新。
  const [clock, setClock] = useState(Date.now());
  const [outcome, setOutcome] = useState<{label:string;title?:string;ms:number}|null>(null);
  const progressMax = useRef(0);
  const lastFrameAt = useRef(0);
  const outcomeTimer = useRef<number | undefined>(undefined);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'dirty' | 'failed'>('saved');
  // Per-document acknowledgement for the "original and translation differ" note.
  const [staleHiddenFor, setStaleHiddenFor] = useState<string | null>(null);
  // Notices the reader closed. Kept per document and compared against the
  // numbers they reported, so a closed notice comes back once its facts change.
  const [dismissed, setDismissed] = useState<DismissedMap>(readDismissed);
  const dismissNotice = useCallback((key: string, signature: string) => {
    setDismissed(current => { const next = { ...current, [key]: signature }; writeDismissed(next); return next; });
  }, []);
  const [dropActive, setDropActive] = useState(false);
  const [folders, setFolders] = useState<LibraryFolders>({ version: 1, folders: [], assignments: {} });
  const [readingFull, setReadingFull] = useState(false);
  // Page scale for the reading area. The value is kept when the app chrome
  // comes back, so re-entering full screen resumes the same magnification.
  const [zoom, setZoom] = useState(1);
  const maximizedBefore = useRef(false);
  const [toast, setToast] = useState('');
  const [settings, setSettings] = useState(false);
  const [notionOpen, setNotionOpen] = useState(false);
  // Copying keeps images by default: the whole point of the rich-text flavour
  // is that a paste into Word or mail still shows the figures.
  const [copyWithImages, setCopyWithImages] = useState(true);
  const [dataPath, setDataPath] = useState('');
  const [appVersion, setAppVersion] = useState('');
  const [noteDraft, setNoteDraft] = useState<{ from: number; to: number; quote: string; language: Language; id?: string; page: number } | null>(null);
  const [noteBody, setNoteBody] = useState('');
  const [activeNote, setActiveNote] = useState<string | null>(null);
  const [sourceZoom, setSourceZoom] = useState(false);
  const [imageZoom, setImageZoom] = useState<{ index: number; page: number; list: { src: string; alt: string }[] } | null>(null);
  const [importQueue, setImportQueue] = useState<string[] | null>(null);
  // 网址导入：弹窗只收集地址与翻译选择，抓取结果由主进程建档后再打开。
  const [urlOpen, setUrlOpen] = useState(false);
  const [urlValue, setUrlValue] = useState('');
  const [urlTranslate, setUrlTranslate] = useState(false);
  const [sourceMarkdown, setSourceMarkdown] = useState<string | null>(null);
  const [versions, setVersions] = useState<string[] | null>(null);
  const [editorRevision, setEditorRevision] = useState(0);
  const [focusedLanguage, setFocusedLanguage] = useState<Language>('english');
  const editors = useRef<Partial<Record<Language, Editor>>>({});
  useBilingualHighlight(editors, mode === 'both', doc?.id, editorRevision);
  const modePositions = useRef<{ id: string; items: { language: Language; index: number; offset: number }[] } | null>(null);
  useLayoutEffect(() => {
    const pending = modePositions.current;
    modePositions.current = null;
    if (!pending || pending.id !== doc?.id) return;
    for (const item of pending.items) {
      const root = document.querySelector(`[data-language="${item.language}"] .reader-prose`);
      const target = root?.children[item.index];
      const container = mode === 'both' ? root?.closest<HTMLElement>('.reading-paper') : document.querySelector<HTMLElement>('.reading-scroll');
      if (target && container) {
        const bounds = target.getBoundingClientRect();
        // Reflow can shorten a partly visible paragraph. Keep its final line
        // in view instead of restoring a negative offset that hides it fully.
        const offset = Math.max(item.offset, 25 - bounds.height);
        const delta = bounds.top - container.getBoundingClientRect().top - offset;
        container.scrollTo({ top: container.scrollTop + delta / layoutRatio(container), behavior: 'instant' });
      }
    }
  }, [mode, doc?.id]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);
  const pendingChanges = useRef<Partial<Document>>({});
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const autoInitialize = useRef(new Set<string>());

  const inform = useCallback((message: string) => { setToast(message.replace(/^Error invoking remote method '[^']+': Error: /, '')); }, []);
  useEffect(()=>{localStorage.setItem('reader-font-size',String(fontSize));localStorage.setItem('reader-width',String(readingWidth));localStorage.setItem('reader-panel-width',String(panelWidth));},[fontSize,readingWidth,panelWidth]);
  useEffect(()=>{localStorage.setItem('reader-mark-sync',String(markSync));},[markSync]);
  useEffect(()=>{if(libraryWidth===null)localStorage.removeItem('reader-library-width');else localStorage.setItem('reader-library-width',String(libraryWidth));},[libraryWidth]);
  // A stored width can exceed the window after it shrinks; pull it back so the
  // reading area keeps its minimum instead of being covered.
  useEffect(()=>{const handle=()=>setLibraryWidth(current=>current===null?null:Math.min(current,libraryLimit()));window.addEventListener('resize',handle);return()=>window.removeEventListener('resize',handle);},[]);
  useEffect(() => { if (!toast) return; const handle = setTimeout(() => setToast(''), 5500); return () => clearTimeout(handle); }, [toast]);
  const refreshList = useCallback(async () => setDocuments(await api.list()), []);
  const assignDoc = useCallback((value: Document | null) => { docRef.current = value; setDoc(value); }, []);
  const flush = useCallback(async () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    if (!dirty.current || !docRef.current) { await saveChain.current; return; }
    const value = structuredClone(docRef.current);
    const changes = pendingChanges.current;
    pendingChanges.current = {};
    dirty.current = false;
    setSaveState('saving');
    const operation = saveChain.current.catch(() => {}).then(async () => {
      try {
        const saved = await api.save({ id: value.id, ...changes });
        if (docRef.current?.id === value.id) {
          const current = { ...docRef.current, updatedAt: saved.updatedAt };
          docRef.current = current; setDoc(current);
          setSaveState(dirty.current ? 'dirty' : 'saved');
        }
        await refreshList();
      } catch (error) {
        dirty.current = true;
        pendingChanges.current = { ...changes, ...pendingChanges.current };
        setSaveState('failed');
        inform(`保存失败：${(error as Error).message}。请点击保存状态重试。`);
        throw error;
      }
    });
    saveChain.current = operation;
    await operation;
  }, [inform, refreshList]);

  const update = useCallback((changes: Partial<Document>) => {
    if (!docRef.current) return;
    if(backgroundRef.current?.documentId===docRef.current.id && Object.keys(changes).some(key=>key!=='readingPage')) return;
    const value = { ...docRef.current, ...changes };
    docRef.current = value; setDoc(value);
    dirty.current = true; setSaveState('dirty');
    pendingChanges.current = { ...pendingChanges.current, ...changes };
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush().catch(() => {}); }, 650);
  }, [flush]);
  // Explicit save: the autosave timer still runs, but the header button and
  // Ctrl+S give a deterministic "it is on disk now" action.
  const saveNow = useCallback(async () => {
    if (!docRef.current) return;
    try { await flush(); inform('已保存到本地。'); }
    catch { /* flush()已提示失败并保留待保存内容 */ }
  }, [flush, inform]);
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      void saveNow();
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [saveNow]);
  useEffect(() => { window.readerFlush = flush; return () => { delete window.readerFlush; }; }, [flush]);
  // Library folders live next to the other app settings, not inside documents.
  useEffect(() => {
    if (!api.libraryFolders) return;
    void api.libraryFolders().then(setFolders).catch(() => {});
  }, []);
  const updateFolders = useCallback(async (action: LibraryFolderAction) => {
    try { setFolders(await api.libraryFolders(action)); return true; }
    catch (error) { inform((error as Error).message); return false; }
  }, [inform]);
  // Dropped files: the renderer only learns the path, the main process
  // validates it again before copying or parsing anything.
  const importRef = useRef<(source?: string, skipOrganize?: boolean) => void>(() => {});
  useEffect(() => { importRef.current = importDoc; });
  useEffect(() => {
    let depth = 0;
    const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types || []).includes('Files');
    const enter = (event: DragEvent) => { if (!hasFiles(event)) return; event.preventDefault(); depth += 1; setDropActive(true); };
    const over = (event: DragEvent) => { if (!hasFiles(event)) return; event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'; };
    const leave = (event: DragEvent) => { if (!hasFiles(event)) return; depth = Math.max(0, depth - 1); if (!depth) setDropActive(false); };
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0; setDropActive(false);
      const files = event.dataTransfer?.files;
      if (!files?.length) return;
      if (processingRef.current) { inform('当前有任务在处理，完成后再拖入文件。'); return; }
      const paths: string[] = [];
      for (const file of Array.from(files)) {
        let source = '';
        try { source = api.pathForFile(file); } catch { source = ''; }
        if (source && /\.(pdf|md|markdown)$/i.test(source)) paths.push(source);
      }
      if (!paths.length) { inform('只支持 PDF 与 Markdown 文件。'); return; }
      if (paths.length === 1) { void importRef.current(paths[0]); return; }
      setImportQueue(paths);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [inform]);
  useEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; localStorage.setItem('reader-dark', String(dark)); }, [dark]);
  useEffect(() => {
    let live = true;
    if (!api) { setBooting(false); inform('请通过桌面程序或启动脚本打开拾页。'); return; }
    void api.bootstrap().then(result => { if (live) { setDocuments(result.documents); setHealth(result.health); setAiConfig(result.ai); setDataPath(result.dataPath); setAppVersion(result.version); setPreferences(result.preferences); setBooting(false); } }).catch(error => { setBooting(false); inform(error.message); });
    const stop = api.onProgress(value => {
      const job = backgroundRef.current;
      if (!value.taskId || value.taskId !== job?.taskId) return;
      lastFrameAt.current = Date.now();
      if (value.title) job.title = value.title;
      // 阶段序号 + 阶段内比例 → 0..1 的总进度。分母在阶段之间会变（原页数 →
      // 预审批数 → 正文页数），所以必须按阶段序号合成，并且只取历史最大值：
      // 换阶段时宁可停在原地，也不能让数字往回跳。
      const ratio = value.total > 0 ? Math.min(1, Math.max(0, value.current / value.total)) : null;
      if (value.stage) progressMax.current = Math.max(progressMax.current, ((value.stage.index - 1) + (ratio ?? 0)) / value.stage.total);
      else if (ratio !== null) progressMax.current = Math.max(progressMax.current, ratio);
      setProgress(value);
    });
    return () => { live = false; stop(); };
  }, [inform]);
  // 只在有任务时走表：已用时间和“这一步多久没动静了”都由它驱动。
  useEffect(() => {
    if (!background) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [background?.taskId]);

  async function openDoc(value: Document) {
    document.querySelector('.document-more')?.removeAttribute('open');
    setNotionOpen(false);
    setSourceZoom(false);setTableZoom(null);setSourceMarkdown(null);setNoteDraft(null);setVersions(null);
    assignDoc(value); dirty.current = false; pendingChanges.current = {}; setSaveState('saved');
    setReviews([]);
    setPage(value.readingPage || 1); setMode('english'); setActiveNote(null); setEditorRevision(revision => revision+1);
    selectionRef.current={language:'english',indexes:[],quote:''};setSelection(selectionRef.current);setCleanup(null);
    void loadReviews(value.id);
  }
  // External launch: a dashboard link ("用拾页打开") or a PDF handed over on the
  // command line. The main process has already downloaded and de-duplicated it,
  // so this only routes the result into the existing open/import paths.
  const externalRef = useRef<(target: ExternalOpen) => void>(() => {});
  useEffect(() => {
    externalRef.current = target => {
      if ('error' in target) { inform(target.error); return; }
      if ('id' in target) {
        void (async () => {
          try { await flush(); await openDoc(await api.open(target.id)); inform(`该报告已在文档库中，直接打开：${target.title}`); }
          catch (error) { inform((error as Error).message); }
        })();
        return;
      }
      // No AI organisation on this path: the click means "show me the original
      // report", and a silent multi-minute pipeline reads as nothing happening.
      void importRef.current(target.path, true);
    };
  }, [flush, inform]);
  useEffect(() => {
    if (!api) return;
    let live = true;
    const pull = () => {
      void api.takeExternal().then(target => { if (live && target) externalRef.current(target); }).catch(() => {});
    };
    pull();
    const stop = api.onExternalOpen(pull);
    return () => { live = false; stop(); };
  }, []);
  async function acceptDocument(value:Document,rerender=false) { if(docRef.current?.id!==value.id){await refreshList();return;} await flush();if(docRef.current?.id!==value.id){await refreshList();return;}assignDoc({...value,readingPage:docRef.current.readingPage});dirty.current=false;pendingChanges.current={};setSaveState('saved');if(rerender){setEditorRevision(r=>r+1);selectionRef.current={language:focusedLanguage,indexes:[],quote:''};setSelection(selectionRef.current);}await refreshList();void loadReviews(value.id); }
  async function loadReviews(id:string){ if(!api?.translationReviews)return; try{ const items=await api.translationReviews(id); if(docRef.current?.id===id)setReviews(items); }catch{ if(docRef.current?.id===id)setReviews([]); } }
  async function acceptReview(segmentId:string){
    if(!doc)return;
    void task(async()=>{
      const value=await api.acceptTranslation(doc.id,segmentId);
      await acceptDocument(value,true);
      inform('已采纳该译文并标记为人工确认。自动校验并未通过该段，请继续核对数字与专业术语。');
    });
  }
  async function adoptDecision(entry: DecisionEntry){
    if(!doc || !entry.adopt) return;
    const choice=entry.adopt;
    void task(async()=>{
      // The key is the human decision's identity, not the list position: it has
      // to survive a rebuild, which regenerates the audit from the cache.
      const payload={key:acceptKey({source:entry.source,page:entry.page,kind:choice.kind,role:choice.role,text:entry.quote}),page:entry.page,source:entry.source,kind:choice.kind,role:choice.role,text:entry.quote,ids:choice.ids,region:choice.region};
      const value=await api.adoptDecision(doc.id,payload);
      await acceptDocument(value,true);
      inform(choice.kind==='page'
        ? '已按 AI 的方案重排这一页。原样应用，可能漏字或串行，请对照原页核对；不满意就在这条下面撤回。'
        : '已把这段移到附属信息，正文不再显示它，文字本身没删。在这条下面或核对面板里都能恢复。');
    });
  }
  async function undoDecision(entry: DecisionEntry){
    if(!doc) return;
    void task(async()=>{
      const value=await api.undoDecision(doc.id,entry.manual?.key||'');
      await acceptDocument(value,true);
      inform('已撤回，恢复到执行前的样子。');
    });
  }
  async function acceptAllReviews(){
    if(!doc)return;
    void task(async()=>{
      const result=await api.acceptAllTranslations(doc.id);
      await acceptDocument(result.doc,true);
      inform(result.failed.length
        ? `已采纳 ${result.accepted} 段${result.failed.length?`，${result.failed.length} 段仍无法采纳（${result.failed[0].reason}）`:'' }。请继续核对数字与专业术语。`
        : `已全部采纳 ${result.accepted} 段译文并标记为人工确认。自动校验并未通过这些段落，请继续核对数字与专业术语。`);
    });
  }
  async function retryReview(segmentId:string){    if(!doc)return;    void backgroundTask('重新翻译所选段落',doc.id,async(options)=>{
      const value=await api.retryTranslation(doc.id,segmentId,options);
      await acceptDocument(value,true);
      inform(value.translation?.unresolvedSegments?.some(item=>item.id===segmentId)?'本段已重新请求一次，仍需核对；未自动继续纠错。':'本段已更新，其他译文保持原样。');
    });
  }
  async function backgroundTask(label:string,documentId:string|undefined,action:(options:TaskOptions,check:()=>void,origin:number)=>Promise<void>) {
    if(backgroundRef.current || foregroundRef.current) return false;
    const job={taskId:crypto.randomUUID(),documentId,label,cancelled:false,startedAt:Date.now(),title:undefined as string|undefined};
    backgroundRef.current=job;setBackground({...job});setProgress(null);
    progressMax.current=0;lastFrameAt.current=Date.now();setClock(Date.now());setOutcome(null);
    if(outcomeTimer.current){window.clearTimeout(outcomeTimer.current);outcomeTimer.current=undefined;}
    document.querySelector('.document-more')?.removeAttribute('open');
    if(documentId===docRef.current?.id){setNoteDraft(null);setSourceMarkdown(null);}
    const origin=navigation.current;
    const check=()=>{if(job.cancelled)throw new Error('任务已取消，已有内容已保留。');};
    let completed=false;
    try { await flush();check();await action({taskId:job.taskId},check,origin);completed=true;return true; }
    catch(error){inform((error as Error).message);return false;}
    finally{
      if(backgroundRef.current===job){
        backgroundRef.current=null;setBackground(null);setProgress(null);
        // 成功后留一会儿“完成 · 用时”：条一消失，用户其实不知道到底成了没有。
        // 失败和取消仍走现有提示条，不再叠一条会跟它抢位置的横幅。
        if(completed){
          setOutcome({label:job.label,title:job.title,ms:Date.now()-job.startedAt});
          outcomeTimer.current=window.setTimeout(()=>{setOutcome(null);outcomeTimer.current=undefined;},1800);
        }
      }
      await refreshList();
    }
  }
  async function cancelTask() {
    const job=backgroundRef.current;if(!job||job.cancelled)return;
    try {
      // Only switch the banner to "正在停止" once main really accepted the
      // cancellation. A rejected token (or a job already saving) would otherwise
      // leave the banner spinning until the job finishes on its own.
      if (await api.cancelTask(job.taskId)) { job.cancelled=true; setBackground({...job}); }
      else inform('任务正在保存结果，无法中断；保存完成后会自动结束。');
    }
    catch(error){inform((error as Error).message);}
  }
  function askChat(message:string,scope:ChatScope,action:'ask'|'edit',language:Language) {
    if(!doc)return;const selected=selectionRef.current;
    const root=document.querySelector(`[data-language="${language}"] .reader-prose`);
    const scroll=mode==='both'?root?.closest('.reading-paper'):document.querySelector('.reading-scroll');
    const visible=scroll&&root?Array.from(root.children).findIndex(el=>el.getBoundingClientRect().bottom>scroll.getBoundingClientRect().top+24):-1;
    void backgroundTask('文档助手',doc.id,async(options,check)=>{
      const context=await api.chatContext(doc.id,language);
      const wanted=scope==='chapter'&&!selected.quote&&visible>=0?[visible]:selected.language===language?selected.indexes:[];
      const selectedIds=context.items.filter(i=>wanted.includes(i.index)).map(i=>i.id);
      if(scope==='selection'&&!selected.quote)throw new Error('请先选中文字。');
      check();await acceptDocument(await api.chat(doc.id,{message,scope,action,language,page,selectedIds},options));
    });
  }
  function askSelection() {setPanel('chat');setPanelOpen(true);}
  function organizeSelected() {
    if (!doc || processing) return;
    if (!aiConfig?.enabled || !aiConfig.keyConfigured) { setSettings(true); inform('请先配置 AI API，再整理所选文字。'); return; }
    const language = selectionRef.current.language, editor = editors.current[language];
    if (!editor || editor.state.selection.empty) { inform('请先在正文中选中要整理的区域或段落。'); return; }
    const payload = selectedOrganization(editor, language);
    void backgroundTask('AI 整理选区 · ' + doc.title, doc.id, async options => {
      const value = await api.organizeSelection(doc.id, payload, options);
      await acceptDocument(value, true);
      const record = value.chat?.slice().reverse().find(message => message.selectionFormat);
      const format = record?.selectionFormat;
      const staleNote = language === 'english' && format?.repairedBlocks ? '英文底本已改写，对应中文译文已标为过期。' : '';
      inform(format?.changedBlocks
        ? `已整理 ${format.changedBlocks} 处${format.repairedBlocks ? `（其中 ${format.repairedBlocks} 段修正了表述，数字与单位已核对）` : ''}${format.cleaned ? `，清掉 ${format.cleaned} 处乱码` : ''}${format.refusedBlocks ? `；另有 ${format.refusedBlocks} 段未通过事实核对，已保持原样` : ''}。${staleNote}修改前版本已保存，可撤销本次整理。`
        : format?.refusedBlocks
          ? `所选 ${format.refusedBlocks} 段的改动未通过事实核对，正文未修改。`
          : '所选内容未发现需要整理的排版、乱码或表述问题。');
    });
  }
  function undoSelectionFormat(message: ChatMessage) {
    if (!doc) return;
    void task(async () => { await acceptDocument(await api.undoChatEdits(doc.id, message.id), true); inform('本次选区整理已撤销。'); });
  }
  function previewClean() {if(!doc)return;void backgroundTask('正文净化预览',doc.id,async(options)=>{const result=await api.cleanupPreview(doc.id,options);if(docRef.current?.id===doc.id){setCleanup(result);setCleanupChosen(result.candidates.filter(c=>c.eligible).map(c=>c.id));}else inform('净化预览已完成，返回文档后可重新查看。');});}
  function archiveSelected() {if(!doc)return;const selected=selectionRef.current;void task(async()=>{if(!selected.quote)throw new Error('请先选中文字。');const context=await api.chatContext(doc.id,selected.language);await acceptDocument(await api.archiveSelection(doc.id,{language:selected.language,sourceHash:context.sourceHash,ids:context.items.filter(i=>selected.indexes.includes(i.index)).map(i=>i.id)}),true);setPanel('quality');setPanelOpen(true);inform('所选段落已移至附属信息，可随时恢复。');});}
  function locateCitation(citation:ChatCitation,language:Language) {
    if(!doc)return;setMode(language);onPage(citation.page);
    setTimeout(()=>{const root=document.querySelector(`[data-language="${language}"] .reader-prose`);const node=root?.children[citation.index];
      if(node?.textContent?.includes(citation.quote)){node.scrollIntoView({behavior:'smooth',block:'center'});node.classList.add('citation-focus');setTimeout(()=>node.classList.remove('citation-focus'),2400);}
      else if(doc.sourceType==='pdf'){setSourceZoom(true);inform('正文已调整，已打开引用所在 PDF 原页。');}
      else inform('正文已调整，引用位置可能变化，请重新提问。');
    },100);
  }
  function resizePanel(event:React.PointerEvent) {const start=event.clientX,width=panelWidth;function move(e:PointerEvent){setPanelWidth(Math.max(300,Math.min(560,width+start-e.clientX)));}function stop(){document.removeEventListener('pointermove',move);document.removeEventListener('pointerup',stop);}document.addEventListener('pointermove',move);document.addEventListener('pointerup',stop);}
  // Same drag model as the inspector. The first drag starts from the width the
  // stylesheet currently renders, so grabbing the handle never jumps.
  function resizeLibrary(event:React.PointerEvent) {
    event.preventDefault();
    const element=event.currentTarget.closest('.library') as HTMLElement|null;
    const start=event.clientX,width=element?element.getBoundingClientRect().width:libraryWidth||248;
    function move(e:PointerEvent){setLibraryWidth(Math.round(Math.max(180,Math.min(libraryLimit(),width+e.clientX-start))));}
    function stop(){document.removeEventListener('pointermove',move);document.removeEventListener('pointerup',stop);document.body.classList.remove('resizing');}
    document.body.classList.add('resizing');
    document.addEventListener('pointermove',move);document.addEventListener('pointerup',stop);
  }
  // 滚动过程中只更新状态栏页码，把阅读位置写进文档要等滚动停下：原先每滚一格
  // 都会改一次文档对象，整页重渲染并排一次写盘，滚动因此发涩，跟随的高亮也被顶掉。
  const pageWrite=useRef<number|undefined>(undefined);
  const onReadingScroll=useCallback((event:React.UIEvent<HTMLElement>)=>{
    const container=event.currentTarget,top=container.getBoundingClientRect().top;
    const visible=Array.from(container.querySelectorAll('.reader-prose > [data-page]')).find(el=>el.getBoundingClientRect().bottom>top+30);
    const value=Number(visible?.getAttribute('data-page'));
    if(!value||docRef.current?.readingPage===value)return;
    setPage(value);
    if(pageWrite.current)clearTimeout(pageWrite.current);
    pageWrite.current=window.setTimeout(()=>update({readingPage:value}),320);
  },[update]);
  useEffect(()=>()=>{if(pageWrite.current)clearTimeout(pageWrite.current);},[]);
  async function selectDoc(id: string) {
    if (foregroundRef.current) return;
    foregroundRef.current=true;navigation.current++;setBusy(true);
    try { await flush(); await openDoc(await api.open(id)); } catch (error) { inform((error as Error).message); }
    finally {
      // The visit time is written by the main process; mirror it locally so the
      // "最近阅读" sort is correct without re-reading every document.
      setDocuments(current => current.map(item => item.id === id && docRef.current?.id === id ? { ...item, lastOpenedAt: new Date().toISOString() } : item));
      foregroundRef.current=false;setBusy(false);
    }
  }
  async function task(action: () => Promise<void>) {
    if (foregroundRef.current) return false;
    foregroundRef.current=true;setBusy(true);
    try { await flush(); await action(); return true; } catch (error) { inform((error as Error).message); return false; }
    finally { foregroundRef.current=false;setBusy(false); }
  }
  function importDoc(source?: string, skipOrganize?: boolean) { return backgroundTask('导入文档',undefined,async (options,check,origin) => {
    let value: Document | null;
    try { check();value = await api.importFile(options, source || ''); }
    catch (error) {
      if ((error as Error).message.includes('API 密钥')) setSettings(true);
      throw error;
    }
    if (!value) return;
    const job=backgroundRef.current;if(job){job.documentId=value.id;setBackground({...job});}
    if(!value.english) value = await api.save({ id: value.id, english: parseRichContent(initialHtml(value)) });
    await refreshList();
    if(job?.cancelled){inform('导入已停止；已完成的本地文档保留在文档库中。');return;}
    const currentSettings = await api.aiSettings();
    if (value.sourceType === 'pdf' && currentSettings.enabled && !value.aiOrganization && !skipOrganize) {
      try { check();value = await api.organize(value.id,options); }
      catch (error) {
        if(!job?.cancelled&&navigation.current===origin){await flush();if(navigation.current===origin)await openDoc(value);} await refreshList();
        inform('PDF 已保存在本地；AI 整理未完成，可点击“AI 整理”重试：' + (error as Error).message);
        return;
      }
    }
    if(navigation.current===origin){await flush();await openDoc(value);} await refreshList();
    inform('阅读稿已保存。右侧「AI 判断」写明 AI 提了什么、采纳了什么；「核对」里是技术细节。');
  }); }
  // Files are imported one at a time through the same code path as a single
  // import, so per-document behaviour and cost are unchanged. The queue only
  // removes the repeated manual steps.
  async function importBatch(paths: string[]) {
    setImportQueue(null);
    let done = 0, failed = 0;
    for (const source of paths) {
      const ok = await importDoc(source);
      if (ok) done += 1; else failed += 1;
    }
    inform(`批量导入结束：成功 ${done} 篇${failed ? `，失败或跳过 ${failed} 篇` : ''}。`);
  }
  // 网址导入复用文件导入的下游：主进程建档后，这里只补 Tiptap 正文；勾了翻译就
  // 串现有的翻译管道。翻译失败不回滚已保存的网页文档——已完成的抓取不该被丢掉。
  function importFromUrl() {
    const url = urlValue.trim();
    if (!url) return;
    const translate = urlTranslate;
    setUrlOpen(false);
    void backgroundTask('从网址导入', undefined, async (options, check, origin) => {
      let value = await api.importUrl(options, { url });
      if (!value) return;
      const job = backgroundRef.current; if (job) { job.documentId = value.id; setBackground({ ...job }); }
      if (!value.english) value = await api.save({ id: value.id, english: parseRichContent(initialHtml(value)) });
      let translated = false, translatedIssue = '';
      if (translate) {
        check();
        try { value = await api.translate(value.id, options); translated = !!value.chinese; }
        catch (error) { translatedIssue = (error as Error).message; }
      }
      setUrlValue('');
      await refreshList();
      if (navigation.current !== origin) return;
      await openDoc(value);
      if (translated) setMode('both');
      inform(translated ? '网页已导入并翻译，请对照原文核对数字与术语。'
        : translatedIssue ? `网页已保存为 Markdown，翻译未完成：${translatedIssue}`
          : '网页已转换为 Markdown 阅读稿，图片已保存到本地。');
    });
  }
  function rebuildDoc() {
    if(!doc)return;
    void backgroundTask('重建阅读稿 · '+doc.title,doc.id,async(options)=>{await acceptDocument(await api.rebuildReading(doc.id,options),true);inform('已从原 PDF 重建纯净阅读稿，旧版本和已有编辑已保留。');});
  }
  function organizeDoc() {
    if (!doc) return;
    void backgroundTask('AI 整理 · '+doc.title,doc.id,async (options) => { const result=await api.organize(doc.id,options); await acceptDocument(result,true); const count=new Set([...(result.preflightAudit?.pages||[]),...(result.visualAudit?.pages||[])].filter(p=>['fallback','local'].includes(p.status)).map(p=>p.page)).size; inform(count?`阅读稿已保存，${count} 页需对照原文核对，已保留现有内容。请在转换核对中查看。`:'AI 整理完成，原文、标注与备注已保留。'); });
  }
  function translateDoc() {
    if (!doc) return;
    if (doc.chinese) { setSettings(false); setVersions(null); }
    void backgroundTask('翻译 · '+doc.title,doc.id,async (options) => {
      const value = await api.translate(doc.id,options);
      await acceptDocument(value,true); if(docRef.current?.id===value.id)setMode('both');
      const remaining = value.translation?.unresolvedSegments?.length || 0;
      const pending = value.translation?.pendingSegments?.length || 0;
      inform((pending ? `翻译已暂停：已通过 ${value.translation?.translatedSegments}/${value.translation?.segments} 段，${pending} 段尚未处理。进度已保存，可继续翻译。${value.translation?.stopReason || ''}` : remaining ? `全文已处理，已通过 ${value.translation?.translatedSegments}/${value.translation?.segments} 段，${remaining} 段保留英文待核对，请在核对面板决定是否采纳或重试。` : (aiConfig?.enabled ? 'AI' : '离线') + '翻译完成，已检查数字差异。请对照英文核对专业术语。') + costSentence(value.translation?.usage));
    });
  }
  const onReady = useCallback((editor: Editor | null, language: Language) => {
    if (!editor) { delete editors.current[language]; return; }
    editors.current[language] = editor;
    setFocusedLanguage(language);
    const {from,to}=editor.state.selection;const indexes:number[]=[];
    editor.state.doc.forEach((node,offset,index)=>{if((from===to&&from>=offset&&from<=offset+node.nodeSize)||(from<offset+node.nodeSize&&to>offset))indexes.push(index);});
    const selected={language,indexes,quote:editor.state.doc.textBetween(from,to,'\n')};selectionRef.current=selected;setSelection(selected);
    const current = docRef.current;
    if (language === 'english' && current && !current.english && !autoInitialize.current.has(current.id)) {
      autoInitialize.current.add(current.id);
      update({ english: editor.getJSON() });
    }
  }, [update]);
  const onChange = useCallback((content: JSONContent, language: Language) => {
    const current = docRef.current;
    if (!current) return;
    if (JSON.stringify(current[language]) === JSON.stringify(content)) return;
    const ids = noteIds(content);
    const comments = current.comments.map(note => note.language === language && note.quote ? { ...note, orphaned: !ids.has(note.id) } : note);
    const changedText = semanticContent(current[language]) !== semanticContent(content);
    // A fresh divergence re-opens the note the user may have acknowledged before.
    if (language === 'english' && current.chinese && changedText) setStaleHiddenFor(null);
    update({ [language]: content, comments, ...(language === 'english' && current.chinese && changedText ? { chineseStale: true } : {}) });
  }, [update]);
  const onPage = useCallback((value: number) => { setPage(value); if (docRef.current && docRef.current.readingPage !== value) update({ readingPage: value }); }, [update]);
  const onNoteClick = useCallback((id: string) => { setActiveNote(id); setPanel('notes'); setPanelOpen(true); }, []);
  const activeEditor = editors.current[focusedLanguage] || editors.current.english || editors.current.chinese;
  const usageList = doc ? usageRows(doc) : [];
  const usagePrompt = usageList.reduce((sum, row) => sum + (row.usage.prompt_tokens || 0), 0);
  const usageCompletion = usageList.reduce((sum, row) => sum + (row.usage.completion_tokens || 0), 0);
  const usageCost = usageList.reduce((sum, row) => sum + (row.usage.cost?.priced ? row.usage.cost.total : 0), 0);
  const usagePriced = usageList.some(row => row.usage.cost?.priced);
  // Derived once per render: the tab badge and the panel share the same list.
  const decisionTotal = doc ? decisionCount(doc) : 0;
  // Reading mode hides the app chrome but keeps the native title bar, so the
  // window is maximised rather than full-screened. The prior state is restored
  // on exit so a maximised window does not shrink.
  async function toggleReadingFull() {
    if (!readingFull) {
      maximizedBefore.current = await api.windowMaximized();
      setReadingFull(true); setLibraryOpen(false); setPanelOpen(false); setSettings(false);
      await api.windowMaximized(true);
    } else {
      setReadingFull(false);
      await api.windowMaximized(maximizedBefore.current);
    }
  }
  useEffect(() => {
    if (!readingFull) return;
    const handle = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setReadingFull(false);
      void api.windowMaximized(maximizedBefore.current);
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [readingFull]);
  // The window itself never zooms: page zoom lives inside the reading area, so
  // the sidebar, toolbar and panels keep their size. Running this on every
  // layout switch also clears any leftover window zoom from older builds.
  useEffect(() => { if (api?.setZoom) api.setZoom(1); }, [readingFull]);
  useEffect(() => {
    // Ctrl + wheel zooms the reading sheet; a trackpad pinch arrives the
    // same way. preventDefault is unconditional on purpose — it also stops
    // Chromium's own page zoom, which used to scale the whole window.
    const handle = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (!event.deltaY || !docRef.current) return;
      const scrollers = [
        document.querySelector<HTMLElement>('.reading-scroll'),
        ...Array.from(document.querySelectorAll<HTMLElement>('.reading-paper')),
      ].filter((element): element is HTMLElement => !!element && element.scrollHeight > element.clientHeight + 1);
      const bookmarks = scrollers.map(element => ({
        element,
        ratio: element.scrollTop / Math.max(1, element.scrollHeight - element.clientHeight),
      }));
      setZoom(current => clampZoom(current + (event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP)));
      // The paper reflows at the new scale; keep the reader at the same place.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        for (const mark of bookmarks) {
          if (mark.element.isConnected) mark.element.scrollTop = mark.ratio * Math.max(1, mark.element.scrollHeight - mark.element.clientHeight);
        }
      }));
    };
    window.addEventListener('wheel', handle, { passive: false });
    return () => window.removeEventListener('wheel', handle);
  }, []);
  function format(action: 'bold' | 'italic' | 'strike' | 'highlight' | 'undo' | 'redo') {
    if (!activeEditor || busy || !editing && action!=='highlight') return;
    if (action === 'undo' || action === 'redo') { const chain = activeEditor.chain().focus(); action === 'undo' ? chain.undo().run() : chain.redo().run(); return; }
    const marks: Record<string, [string, Record<string, unknown> | undefined]> = {
      bold: ['bold', undefined], italic: ['italic', undefined], strike: ['strike', undefined], highlight: ['highlight', { color: '#f6df8d' }],
    };
    const [name, attrs] = marks[action];
    const applied = toggleMark(activeEditor, name, attrs);
    if (!applied || !markSync || mode !== 'both') return;
    // The paired column is the other language of the editor that was actually
    // used, not simply the previously focused one.
    const language: Language = editors.current[focusedLanguage] ? focusedLanguage : editors.current.english ? 'english' : 'chinese';
    const other = editors.current[language === 'english' ? 'chinese' : 'english'];
    if (!other || other.isDestroyed) return;
    const result = mirrorMark(activeEditor, other, name, attrs, applied);
    if (result.attempted && !result.synced) inform('另一栏的段落结构不一致，这次格式只应用在当前栏。');
  }
  function addNote() {
    if (!doc || busy) return;
    const editor = activeEditor;
    const from = editor?.state.selection.from || 0, to = editor?.state.selection.to || 0;
    const quote = editor?.state.doc.textBetween(from, to, '\n') || '';
    setNoteDraft({ from, to, quote, language: focusedLanguage, page }); setNoteBody('');
  }
  function saveNote() {
    if (!noteDraft || !noteBody.trim() || !doc) return;
    const editor = editors.current[noteDraft.language];
    const id = noteDraft.id || crypto.randomUUID();
    const note: Note = { id, body: noteBody.trim(), quote: noteDraft.quote, page: noteDraft.page, language: noteDraft.language, createdAt: new Date().toISOString() };
    if (!noteDraft.id && noteDraft.quote && editor) editor.chain().focus().setTextSelection({ from: noteDraft.from, to: noteDraft.to }).setMark('annotation', { id }).run();
    const existing = docRef.current?.comments || [];
    update({ comments: noteDraft.id ? existing.map(n => n.id === id ? { ...n, body: note.body } : n) : [...existing, note] });
    setNoteDraft(null); setPanel('notes'); setPanelOpen(true); setActiveNote(id);
  }
  function deleteNote(note: Note) {
    const editor = editors.current[note.language];
    if (editor) {
      const transaction = editor.state.tr;
      editor.state.doc.descendants((node, pos) => { node.marks.forEach(mark => { if (mark.type.name === 'annotation' && mark.attrs.id === note.id) transaction.removeMark(pos, pos+node.nodeSize, mark); }); });
      editor.view.dispatch(transaction);
    }
    update({ comments: (docRef.current?.comments || []).filter(n => n.id !== note.id) });
  }
  function locateNote(note: Note) {
    setPage(note.page); setActiveNote(note.id);
    if (note.orphaned || !note.quote) return;
    setMode(note.language);
    setTimeout(() => {
      const root = document.querySelector(`[data-language="${note.language}"]`);
      const element = root?.querySelector(`[data-note-id="${note.id}"]`);
      element?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 150);
  }
  function reattachNote(note: Note) {
    const editor = editors.current[note.language];
    if (!editor || focusedLanguage !== note.language || editor.state.selection.empty) {
      inform(`请先在${note.language === 'english' ? '英文' : '中文'}正文中选中新的关联文字，再点击重新关联。`);
      return;
    }
    const { from, to } = editor.state.selection;
    const quote = editor.state.doc.textBetween(from, to, '\n');
    editor.chain().focus().setMark('annotation', { id: note.id }).run();
    update({ comments: (docRef.current?.comments || []).map(item => item.id === note.id ? { ...item, quote, page, orphaned: false } : item) });
    inform('备注已关联到新选中的文字。');
  }
  function goPage(value: number) {
    const selected = Math.max(1, Math.min(doc?.pages.length || 1, value)); onPage(selected);
    if(mode==='both') {
      document.querySelectorAll<HTMLElement>('.reading-paper').forEach(container=>{
        const target=container.querySelector<HTMLElement>('[data-page="'+selected+'"]');
        if(target){ const delta=target.getBoundingClientRect().top-container.getBoundingClientRect().top-24; container.scrollTo({top:container.scrollTop+delta/layoutRatio(container),behavior:'smooth'}); }
      });
    } else document.querySelector('.reading-scroll [data-page="'+selected+'"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  const openImage = useCallback((image: HTMLImageElement, language: Language) => {
    const root = document.querySelector(`[data-language="${language}"] .reader-prose`);
    const list = Array.from(root?.querySelectorAll('img') || [])
      .map(node => ({ src: node.getAttribute('src') || '', alt: node.getAttribute('alt') || '' }))
      .filter(item => item.src);
    if (!list.length) return;
    const src = image.getAttribute('src') || '';
    const index = Math.max(0, list.findIndex(item => item.src === src));
    const block = image.closest('[data-page]')?.getAttribute('data-page');
    setImageZoom({ index, page: Number(block) || 0, list });
  }, []);
  function changeMode(value: Mode) {
    if (!doc || value === mode) return;
    const items: { language: Language; index: number; offset: number }[] = [];
    for (const language of ['english', 'chinese'] as const) {
      if (value !== 'both' && value !== language) continue;
      const root = document.querySelector(`[data-language="${language}"] .reader-prose`);
      const container = mode === 'both' ? root?.closest('.reading-paper') : document.querySelector('.reading-scroll');
      if (!root || !container) continue;
      const top = container.getBoundingClientRect().top;
      const index = Array.from(root.children).findIndex(element => element.getBoundingClientRect().bottom > top + 24);
      if (index >= 0) items.push({ language, index, offset: root.children[index].getBoundingClientRect().top - top });
    }
    modePositions.current = { id: doc.id, items };
    setMode(value);
  }
  function exportDoc() {
    if (!doc) return;
    void task(async () => {
      const language = mode === 'chinese' ? 'chinese' : focusedLanguage;
      const editor = editors.current[language] || editors.current.english;
      if (!editor || !docRef.current) return;
      const dest = await api.exportMarkdown(doc.id, { markdown: exportContent(editor.getHTML(), docRef.current, language) });
      if (dest) inform('已导出 Markdown、图片和备注，文件夹已打开。');
    });
  }
  // PDF export reuses the exact Markdown export would write, so the paper is
  // never regenerated or retranslated. The only difference is the destination.
  async function exportPdfDoc(language: Language) {
    if (!docRef.current) return;
    const current = docRef.current;
    const content = language === 'chinese' ? current.chinese : current.english;
    if (!content) throw new Error(language === 'chinese' ? '中文译文尚未就绪，请先完成翻译。' : '英文原文尚未就绪。');
    // Prefer the live editor when it carries unsaved edits; otherwise render
    // the saved JSONContent so a column that is not mounted still exports.
    const editor = editors.current[language];
    const sourceHtml = editor ? editor.getHTML() : contentHtml(content);
    const html = pdfHtml(exportContent(sourceHtml, current, language));
    const result = await api.exportPdf(current.id, { html, title: current.title });
    if (!result) return;
    const label = language === 'chinese' ? '中文译文' : '英文原文';
    inform(`已导出${label} PDF：${result.path}${result.skipped ? `（${result.skipped} 张图片过大未包含）` : ''}。`);
  }
  function runExportPdf(language: Language) {
    document.querySelector('.document-more')?.removeAttribute('open');
    void task(async () => { await exportPdfDoc(language); });
  }
  // Copying reuses exportContent() unchanged, so the clipboard carries exactly
  // the text the export would write: no regeneration, no re-translation. In the
  // combined form the translation drops its repeated H1, keeping one document.
  async function copyDoc(target: Language | 'both') {
    if (!docRef.current) return;
    const current = docRef.current;
    const languages: Language[] = target === 'both' ? ['english', 'chinese'] : [target];
    const parts: string[] = [];
    for (const [index, language] of languages.entries()) {
      const editor = editors.current[language];
      if (!editor) throw new Error(language === 'chinese' ? '中文译文尚未就绪，请先完成翻译。' : '编辑器尚未就绪，请稍后再试。');
      let value = exportContent(editor.getHTML(), current, language, { includeCommentsList: false }).trim();
      if (target === 'both' && index > 0) value = value.replace(/^# [^\n]*\n+/, '');
      parts.push(value);
    }
    const markdown = `${parts.join('\n\n---\n\n')}\n`;
    const result = await api.copyContent(current.id, { markdown, html: clipboardHtml(markdown), withImages: copyWithImages });
    const label = target === 'both' ? '原文与译文' : target === 'chinese' ? '中文译文' : '英文原文';
    const size = result.characters.toLocaleString('zh-CN');
    if (copyWithImages && result.images) {
      inform(`已复制${label}：${size} 字、${result.images} 张图片${result.skipped ? `，${result.skipped} 张过大未内联` : ''}。可直接粘贴到 Word、邮件或 Notion。`);
    } else {
      inform(`已复制${label}：${size} 字${copyWithImages && result.skipped ? `，${result.skipped} 张图片未能内联` : '（纯文本）'}。`);
    }
  }
  function runCopy(target: Language | 'both') {
    document.querySelector('.copy-more')?.removeAttribute('open');
    void copyDoc(target).catch(error => inform((error as Error).message));
  }
  function resetDocumentState() {
    assignDoc(null); dirty.current=false; setSaveState('saved'); setNoteDraft(null); setVersions(null); setCleanup(null);
    setSourceZoom(false); setImageZoom(null); setSourceMarkdown(null); setTableZoom(null); setActiveNote(null); setEditing(false);
    selectionRef.current={language:'english',indexes:[],quote:''}; setSelection(selectionRef.current); editors.current={};
  }
  const notionLanguage: Language = mode === 'chinese' ? 'chinese' : focusedLanguage;
  const currentPage = doc?.pages.find(item => item.number === page) || doc?.pages[0];
  const orphanCount = doc?.comments.filter(note => note.orphaned).length || 0;
  // 与文档页「翻译为中文」按钮同一个判断：AI 已配置用 AI，否则看离线模型是否就绪。
  const canTranslate = !!(aiConfig?.enabled ? aiConfig.keyConfigured : health.modelReady);
  const lastSelectionFormat = doc?.chat?.slice().reverse().find(message => !!message.selectionFormat && !!message.appliedIds?.length && !message.undone);
  const outline=(doc?.[mode==='chinese'?'chinese':'english']?.content||[]).flatMap((node,index)=>node.type==='heading'?[{index,level:node.attrs?.level||2,text:semanticContent(node).replace(/^heading\(|\)$/g,''),page:node.attrs?.page||1}]:[]);
  const zoomImage = imageZoom ? imageZoom.list[imageZoom.index] : null;
  const toolbarButton = (label: string, icon: React.ReactNode, action: () => void, disabled = false, className = '') => <button className={`icon-button ${className}`} title={label} aria-label={label} disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={action}>{icon}</button>;

  return <div className={`app-shell ${!libraryOpen?'library-collapsed':''} ${panelOpen?'has-inspector':''} ${readingFull?'reading-full':''}`}>
    {libraryOpen&&<aside className="library" style={libraryWidth!==null?{width:libraryWidth}:undefined}>
      <div className="brand"><div className="brand-symbol"><BookOpen size={21}/></div><div><strong>拾页</strong><span>LOCAL READER</span></div></div>
      <button className="import-button" onClick={() => importDoc()} disabled={processing || booting}><Plus size={17}/> 导入文档 <span>PDF / MD</span></button>
      <button className="import-button" onClick={() => setUrlOpen(true)} disabled={processing || booting} title="粘贴网址，提取正文并转成 Markdown"><Link2 size={17}/> 从网址导入 <span>URL</span></button>
      <div className="library-search"><Search size={15}/><input placeholder="搜索标题、机构、标签" aria-label="搜索文档" value={query} onChange={event => setQuery(event.target.value)}/><kbd>⌕</kbd></div>
      <div className="library-switch"><button className={libraryTab==='library'?'active':''} onClick={()=>setLibraryTab('library')}><LibraryBig size={14}/> 文档库</button><button className={libraryTab==='outline'?'active':''} disabled={!doc} onClick={()=>setLibraryTab('outline')}><List size={14}/> 文章目录</button></div>
      {libraryTab==='library'?<DocumentLibrary documents={documents} query={query} activeId={doc?.id} busy={foreground || booting} lockedId={background?.documentId} folders={folders.folders} assignments={folders.assignments} onFolder={updateFolders} onOpen={id => void selectDoc(id)}
        onMove={(id,beforeId) => task(async () => { setDocuments(await api.moveDocument(id,beforeId)); inform('文档顺序已保存。'); })}
        onRename={(id,title) => task(async () => { const value=await api.renameDocument(id,title); if(docRef.current?.id===id) assignDoc(value); await refreshList(); inform('文档名称已更新。'); })}
        onDelete={id => task(async () => {
          const remaining=await api.deleteDocument(id);
          if(docRef.current?.id===id) resetDocumentState();
          setDocuments(remaining); inform('文档已移至回收站，可随时恢复。');
        })}
        onDeleteMany={ids => task(async () => {
          const result=await api.deleteDocuments(ids);
          if(docRef.current&&ids.includes(docRef.current.id)) resetDocumentState();
          setDocuments(result.documents);
          if(result.failed.length) inform(`已移入回收站 ${result.removed} 篇，${result.failed.length} 篇失败：${result.failed[0]}`);
          else inform(`已将 ${result.removed} 篇文档移入回收站，可随时恢复。`);
        })}
        onTags={(id,tags) => task(async () => { await api.libraryTags(id,tags); await refreshList(); inform(tags.length?`标签已保存：${tags.join(' · ')}`:'标签已清除。'); })}
        onRestore={id => task(async () => { await api.restoreDocument(id); await refreshList(); inform('文档已恢复。'); })}
        onTrash={async () => { try { return await api.listTrash(); } catch(error) { inform((error as Error).message); return null; } }}
      />:<nav className="document-list outline-list" aria-label="文章目录">{outline.length?outline.map(item=><button key={item.index} style={{paddingLeft:12+(item.level-1)*10}} onClick={()=>{setMode(mode==='chinese'?'chinese':'english');onPage(item.page);setTimeout(()=>document.querySelector(`[data-language="${mode==='chinese'?'chinese':'english'}"] .reader-prose`)?.children[item.index]?.scrollIntoView({behavior:'smooth',block:'start'}),50);}}>{item.text}<small>第 {item.page} 页</small></button>):<p className="library-empty">整理后的章节标题会显示在这里</p>}</nav>}
      <div className="local-card"><div><span className="status-dot"/> 本地保存</div><p>本地保存原文与批注</p><span className="model-status"><Languages size={13}/>{aiConfig?.enabled ? 'AI · ' + aiConfig.model : health.modelReady ? '免费离线翻译已就绪' : booting ? '正在检查翻译模型…' : '翻译模型尚未就绪'}</span></div>
      <div className="library-footer"><button onClick={() => setSettings(true)}><Settings size={16}/> 设置与备份</button><button title="切换主题" aria-label="切换主题" onClick={() => setDark(!dark)}>{dark ? <Sun size={16}/> : <Moon size={16}/>}</button></div>
      <div className="library-resizer" role="separator" aria-orientation="vertical" aria-label="拖动调整文档库宽度，双击恢复默认" title="拖动调整宽度 · 双击恢复默认" onPointerDown={resizeLibrary} onDoubleClick={() => setLibraryWidth(null)}/>
    </aside>}

    <main className="main-area">
      <header className="topbar"><button className="icon-button" aria-label="显示或隐藏文档导航" onClick={()=>setLibraryOpen(!libraryOpen)}><List size={18}/></button><div className="breadcrumb"><span>我的文档</span><ChevronRight size={13}/><strong>{doc?.title || '开始阅读'}</strong></div><div className="topbar-right"><button className="icon-button" title="全屏阅读" aria-label="全屏阅读" disabled={!doc} onClick={() => void toggleReadingFull()}><Maximize2 size={17}/></button><span className="offline-pill"><span className="status-dot"/> {aiConfig?.enabled ? 'AI 模式 · 本地保存' : '离线工作区'}</span><button className="avatar" onClick={() => setSettings(true)} title="工作区设置">页</button></div></header>
      {doc ? <>
        <div className="document-header"><div><div className="eyebrow">{doc.sourceType === 'pdf' ? 'PDF DOCUMENT' : doc.sourceType === 'web' ? 'WEB ARTICLE' : 'MARKDOWN DOCUMENT'}<span> · </span>{doc.pages.length ? `${doc.pages.length} PAGES` : doc.sourceType === 'web' ? `${doc.stats.characters || 0} CHARS` : 'LOCAL NOTE'}</div><h1>{doc.title}</h1><div className="document-meta"><FileText size={13}/><span>{doc.readingAudit ? `阅读稿 · ${doc.readingAudit.bodyPages.length} 页正文 / ${doc.pages.length} 页原件` : doc.pages.length ? `${doc.pages.length} 页` : doc.sourceType === 'web' ? '网页正文' : 'Markdown'}{doc.stats.tables ? ` · ${doc.stats.tables} 张表格` : ''}</span><span className="meta-dot">·</span><button className={`save-status ${saveState}`} onClick={() => void flush().catch(() => {})}>{saveState === 'saved' ? <Check size={13}/> : saveState === 'saving' ? <LoaderCircle size={13} className="spin"/> : <AlertCircle size={13}/>} {saveState === 'saved' ? '已保存到本地' : saveState === 'saving' ? '正在保存' : saveState === 'failed' ? '保存失败 · 点击重试' : '等待保存'}</button></div></div><div className="header-actions"><button className="button primary ai-chat-entry" onClick={()=>{setPanel("chat");setPanelOpen(true);}}><MessageSquare size={16}/> AI 对话</button><button className={`button secondary save-action ${saveState}`} disabled={busy || saveState === 'saving'} title="保存到本地（Ctrl+S）" onClick={() => void saveNow()}>{saveState === 'saved' ? <Check size={16}/> : saveState === 'saving' ? <LoaderCircle size={16} className="spin"/> : saveState === 'failed' ? <AlertCircle size={16}/> : <Save size={16}/>} {saveState === 'saved' ? '已保存' : saveState === 'saving' ? '保存中' : saveState === 'failed' ? '重试保存' : '保存修改'}</button><details className="document-more"><summary>更多</summary><div className="more-menu"><button className="button secondary" disabled={processing || doc.sourceType!=="pdf"} onClick={rebuildDoc}>重建阅读稿</button><button className="button secondary" disabled={processing || doc.sourceType!=="pdf"} onClick={previewClean}>重新净化</button><button className="button secondary" disabled={processing || !aiConfig?.enabled} onClick={organizeDoc}>AI 整理</button><button className="button secondary" disabled={processing || !(aiConfig?.enabled ? aiConfig.keyConfigured : health.modelReady)} onClick={translateDoc}><Languages size={16}/>{doc.chinese ? '重新翻译' : '翻译为中文'}</button><button className="button secondary" disabled={processing} onClick={()=>{document.querySelector('.document-more')?.removeAttribute('open');setNotionOpen(true);}}><Cloud size={16}/> 发布到 Notion</button></div></details><details className="document-more copy-more"><summary>复制</summary><div className="more-menu"><button className="button secondary" disabled={processing} onClick={() => runCopy('english')}><Copy size={15}/> 复制原文（英文）</button><button className="button secondary" disabled={processing || !doc.chinese} onClick={() => runCopy('chinese')}><Copy size={15}/> 复制中文译文</button><button className="button secondary" disabled={processing || !doc.chinese} onClick={() => runCopy('both')}><Copy size={15}/> 复制全文（原文 + 译文）</button><label className="copy-option"><input type="checkbox" aria-label="复制时包含图片" checked={copyWithImages} onChange={event => setCopyWithImages(event.target.checked)}/> 含图片（内嵌为富文本）</label></div></details><button className="button secondary" disabled={foreground} onClick={exportDoc}><Download size={16}/> 导出</button><button className="button secondary" title="导出中文译文为 PDF，文件名自动使用报告标题" disabled={foreground || !doc.chinese} onClick={() => runExportPdf('chinese')}><Download size={16}/> PDF · 译文</button><button className="button secondary" title="导出英文原文为 PDF，文件名自动使用报告标题" disabled={foreground} onClick={() => runExportPdf('english')}><Download size={16}/> PDF · 原文</button></div></div>
        <div className="workspace-toolbar"><div className="mode-tabs"><button className={mode === 'english' ? 'active' : ''} onClick={() => changeMode('english')}>英文原文</button><button className={mode === 'chinese' ? 'active' : ''} disabled={!doc.chinese} onClick={() => changeMode('chinese')}>中文译文</button><button className={mode === 'both' ? 'active' : ''} disabled={!doc.chinese} onClick={() => changeMode('both')}>中英对照</button></div><div className="view-actions"><button className="text-button" disabled={!currentPage} onClick={() => {setPanel("source");setPanelOpen(true);}}><ScanText size={14}/> 查看原页</button><div className="separator"/><button className={`text-button ${editing ? 'active' : ''}`} onClick={() => setEditing(!editing)}><Pencil size={14}/>{editing ? '编辑模式' : '阅读模式'}</button><div className="separator"/>{toolbarButton('减小字号', <Minus size={14}/>, () => setFontSize(size => Math.max(13, size-1)))}<span className="font-size">{fontSize}</span>{toolbarButton('增大字号', <Plus size={14}/>, () => setFontSize(size => Math.min(25, size+1)))}<div className="separator"/>{toolbarButton('显示或隐藏侧栏', panelOpen ? <PanelRightClose size={17}/> : <PanelRightOpen size={17}/>, () => setPanelOpen(!panelOpen))}</div></div>
        {editing&&<div className="format-toolbar"><div className="format-group">{toolbarButton('加粗 Ctrl+B', <Bold size={16}/>, () => format('bold'), !editing || busy)}{toolbarButton('斜体 Ctrl+I', <Italic size={16}/>, () => format('italic'), !editing || busy)}{toolbarButton('删除线', <Strikethrough size={16}/>, () => format('strike'), !editing || busy)}<div className="separator"/>{toolbarButton('高亮标注', <Highlighter size={16}/>, () => format('highlight'), !editing || busy, 'highlight-tool')}<button className="note-action" disabled={busy} onMouseDown={event => event.preventDefault()} onClick={addNote}><MessageSquare size={15}/> 添加备注</button><div className="separator"/>{toolbarButton('撤销', <Undo2 size={15}/>, () => format('undo'), !editing || busy)}{toolbarButton('重做', <Redo2 size={15}/>, () => format('redo'), !editing || busy)}</div><div className="format-right"><button className={`mark-sync-toggle ${markSync?'active':''}`} aria-pressed={markSync} title="中英格式同步：加粗、斜体、删除线、高亮在两栏同时生效；文字增删仍然各自独立" onClick={()=>setMarkSync(value=>!value)}><Link2 size={13}/> {markSync?'同步格式':'仅当前栏'}</button><button className="markdown-toggle" disabled={busy} onClick={() => { if (activeEditor) setSourceMarkdown(contentMarkdown(activeEditor.getHTML(), doc)); }}><span>MD</span> 源码</button></div></div>}
        {doc.chineseStale && mode !== 'english' && staleHiddenFor !== doc.id && <div className="stale-banner separate" role="status"><Info size={15}/><span>原文与译文已各自独立编辑，两栏都按你保存的内容保留，不会自动重译或覆盖。</span><button className="text-button" onClick={() => setStaleHiddenFor(doc.id)}>知道了</button></div>}
        {!!(doc.translation?.unresolvedSegments?.length || doc.translation?.pendingSegments?.length) && progressVisible(progressSignature(doc.translation), dismissed[`${doc.id}:partial`]) && <div className="stale-banner translation-partial" role="status"><AlertCircle size={15}/><span>{doc.translation?.pendingSegments?.length ? '翻译已暂停' : '全文已处理'} · 已通过 {doc.translation?.translatedSegments}/{doc.translation?.segments} 段 · {doc.translation?.unresolvedSegments?.length || 0} 段待核对{doc.translation?.pendingSegments?.length ? ` · ${doc.translation.pendingSegments.length} 段尚未处理。${doc.translation.stopReason || ''}` : '。'}</span><button className="text-button" onClick={()=>{setPanel('quality');setPanelOpen(true);}}>查看位置与原因</button>{!!doc.translation?.pendingSegments?.length && <button className="button secondary" disabled={processing || !aiConfig?.enabled || !aiConfig.keyConfigured} onClick={translateDoc}>继续未完成翻译</button>}<button className="banner-dismiss" aria-label="关闭翻译状态提示" title="关闭提示" onClick={() => dismissNotice(`${doc.id}:partial`, progressSignature(doc.translation))}><X size={14}/></button></div>}
        {reviewsVisible(reviews, dismissed[`${doc.id}:review`]) && <TranslationReviewBar key={doc.id} reviews={reviews} processing={processing} canRetry={!!aiConfig?.enabled && !!aiConfig.keyConfigured} onAccept={id => void acceptReview(id)} onRetry={id => void retryReview(id)} onAcceptAll={() => void acceptAllReviews()} onSource={value => { goPage(value); setSourceZoom(true); }} onDismiss={() => dismissNotice(`${doc.id}:review`, reviewsSignature(reviews))}/>}
        {!!lastSelectionFormat?.appliedIds?.length && !lastSelectionFormat.undone && <div className="selection-format-result" role="status"><span>已整理所选内容 · {lastSelectionFormat.selectionFormat?.changedBlocks} 处{lastSelectionFormat.selectionFormat?.cleaned ? ` · 清掉 ${lastSelectionFormat.selectionFormat.cleaned} 处乱码` : ''}{lastSelectionFormat.selectionFormat?.refusedBlocks ? ` · ${lastSelectionFormat.selectionFormat.refusedBlocks} 段保持原样` : ''}</span><button className="text-button" disabled={processing} onClick={() => undoSelectionFormat(lastSelectionFormat)}>撤销本次整理</button><button className="text-button" onClick={() => { setPanel('chat'); setPanelOpen(true); }}>查看整理记录</button></div>}
        <div className="workspace">{selection.quote&&<div className="selection-tools"><span>{selection.quote.length} 字已选中</span><button className="selection-organize" onMouseDown={e=>e.preventDefault()} disabled={processing} onClick={organizeSelected}>AI 整理</button><button onMouseDown={e=>e.preventDefault()} onClick={askSelection}><MessageSquare size={14}/> 询问 AI</button><button onMouseDown={e=>e.preventDefault()} disabled={busy} onClick={()=>format("highlight")}><Highlighter size={14}/> 高亮</button><button onMouseDown={e=>e.preventDefault()} disabled={busy} onClick={addNote}>添加备注</button>{selection.language==="english"&&<button onMouseDown={e=>e.preventDefault()} disabled={busy} onClick={archiveSelected}>移至附属信息</button>}</div>}
          <div onScroll={onReadingScroll} className={`reading-scroll ${mode === 'both' ? 'bilingual' : ''}`} style={{ '--reader-font-size': `${readerFontSize(fontSize, zoom)}px`, '--reader-width': `${readingWidth}px`, '--reader-scale': zoom, '--reader-line-height': aiConfig?.lineHeight ?? 1.8, '--reader-paragraph-spacing': `${aiConfig?.paragraphSpacing ?? 1}em` } as React.CSSProperties}>
            <div className="reading-label"><span><BookOpen size={14}/>{mode === 'both' ? '中英对照阅读' : mode === 'english' ? '英文原文' : '中文译文'}</span><span>{doc.aiEdited?"阅读稿含 AI 修改 · 原始 PDF 可核对":"选中文字可提问、高亮和备注"}</span></div>
            <div className="reading-columns" onDoubleClick={e=>{const table=(e.target as HTMLElement).closest("table");if(table)setTableZoom(table.outerHTML);}}>
              {(mode === 'english' || mode === 'both') && <section className="reading-paper" data-language="english" aria-label="英文独立阅读区" onScroll={mode === 'both' ? onReadingScroll : undefined}><div className="paper-heading"><span>ENGLISH</span><span>原文</span></div><ReaderEditor key={`${doc.id}-english-${editorRevision}`} language="english" content={doc.english || initialHtml(doc)} editable={editing && !busy} onReady={onReady} onChange={onChange} onPage={onPage} onNoteClick={onNoteClick} onImage={openImage} onError={inform}/><div className="paper-end">— 阅读至此 —</div></section>}
              {(mode === 'chinese' || mode === 'both') && doc.chinese && <section className="reading-paper" data-language="chinese" aria-label="中文独立阅读区" onScroll={mode === 'both' ? onReadingScroll : undefined}><div className="paper-heading"><span>中文译文</span><span>{doc.translation?.engine || '中文翻译'} · {doc.translation?.pendingSegments?.length ? '已暂停' : doc.translation?.unresolvedSegments?.length ? '含未译片段' : doc.translation?.validation?.warnings ? '已译，含核对提示' : doc.translation?.validation ? '已通过自动检查' : '请核对译文'}</span></div><ReaderEditor key={`${doc.id}-chinese-${editorRevision}`} language="chinese" content={doc.chinese} editable={editing && !busy} onReady={onReady} onChange={onChange} onPage={onPage} onNoteClick={onNoteClick} onImage={openImage} onError={inform}/><div className="paper-end">— 阅读至此 —</div></section>}
            </div>
          </div>
          {panelOpen && <aside className={`inspector panel-${panel}`} style={{width:panelWidth}}><div className="panel-resizer" onPointerDown={resizePanel}/><div className="inspector-tabs"><button className={panel === "chat" ? "active" : ""} onClick={()=>setPanel("chat")}><MessageSquare size={14}/> AI 对话</button><button className={panel === 'notes' ? 'active' : ''} onClick={() => setPanel('notes')}><MessageSquare size={14}/> 备注{doc.comments.length > 0 && <small>{doc.comments.length}</small>}</button><button className={panel === 'source' ? 'active' : ''} onClick={() => setPanel('source')}><ScanText size={14}/> 原页</button><button className={panel === 'quality' ? 'active' : ''} onClick={() => setPanel('quality')}><FileCheck size={14}/> 核对{reviews.length > 0 && <small>{reviews.length}</small>}</button><button className={panel === 'decisions' ? 'active' : ''} onClick={() => setPanel('decisions')}><Sparkles size={14}/> AI 判断{decisionTotal > 0 && <small>{decisionTotal}</small>}</button></div>
            {panel === 'chat' && <ChatPanel key={doc.id} messages={doc.chat||[]} selection={selection} language={mode==='chinese'?'chinese':focusedLanguage} busy={busy} processing={processing} configured={!!aiConfig?.enabled&&!!aiConfig?.keyConfigured} onAsk={askChat} onSettings={()=>setSettings(true)} onMergePreview={async language=>{await flush();return api.lineMergePreview(doc.id,language);}} onMergeApply={(language,sourceHash)=>{void task(async()=>{const value=await api.applyLineMerge(doc.id,language,sourceHash);await acceptDocument(value,true);inform('已合并断行，合并前版本已保存在历史版本中。');});}} onInform={inform} onLocate={locateCitation} onClear={()=>void task(async()=>{await acceptDocument(await api.clearChat(doc.id));})} onApply={(message,ids)=>void task(async()=>{await acceptDocument(await api.applyChatEdits(doc.id,message.id,ids),true);inform('修改已应用，应用前版本已保存。');})} onUndo={message=>void task(async()=>{await acceptDocument(await api.undoChatEdits(doc.id,message.id),true);inform('本次 AI 修改已撤销。');})} onSaveNote={message=>{const note:Note={id:crypto.randomUUID(),body:message.text,quote:'',page:message.citations?.[0]?.page||page,language:message.language,createdAt:new Date().toISOString()};update({comments:[...(docRef.current?.comments||[]),note]});inform('回答已保存为阅读备注。');}}/>}
            {panel === 'notes' && <div className="inspector-content"><div className="panel-heading"><h3>阅读备注</h3><button className="icon-button" title="添加备注" aria-label="添加页备注" onClick={addNote} disabled={busy}><Plus size={16}/></button></div>{orphanCount > 0 && <div className="inline-alert">{orphanCount} 条备注待重新关联，内容已保留。</div>}{!doc.comments.length && <div className="notes-empty"><div><MessageSquare size={25}/></div><strong>留下你的思考</strong><p>选中一段文字，点击「添加备注」。<br/>也可以添加整页阅读笔记。</p><button className="text-link" onClick={addNote}>添加第一条备注 <ArrowUpRight size={13}/></button></div>}
              {doc.comments.map(note => <article id={`note-${note.id}`} key={note.id} className={`note-card ${activeNote === note.id ? 'active' : ''}`}><div className="note-meta"><button onClick={() => locateNote(note)}>第 {note.page} 页 · {note.language === 'english' ? '英文' : '中文'}</button><span>{date(note.createdAt)}</span></div>{note.orphaned && <span className="orphan-tag">待重新关联</span>}{note.quote && <blockquote onClick={() => locateNote(note)}>{note.quote}</blockquote>}<p>{note.body}</p><div className="note-controls">{note.orphaned && <button disabled={busy || !editing} onMouseDown={event => event.preventDefault()} onClick={() => reattachNote(note)}>重新关联</button>}<button onClick={() => { setNoteDraft({ from: 0, to: 0, quote: note.quote, language: note.language, page: note.page, id: note.id }); setNoteBody(note.body); }} disabled={busy}>编辑</button><button disabled={busy} onClick={() => deleteNote(note)}>删除</button></div></article>)}
              <div className="notebook"><h3><NotebookPen size={15}/> 阅读笔记</h3><textarea aria-label="阅读笔记" placeholder="记录这份文档的要点、疑问或灵感…" value={doc.notes || ''} disabled={busy} onChange={event => update({ notes: event.target.value })}/><span>自动保存到本地</span></div>
            </div>}
            {panel === 'source' && <div className="inspector-content"><div className="panel-heading"><h3>PDF 原页影像</h3>{toolbarButton('放大原页', <ZoomIn size={16}/>, () => setSourceZoom(true), !currentPage)}</div>{currentPage ? <><div className="page-navigation"><button aria-label="上一页" disabled={page <= 1} onClick={() => goPage(page-1)}><ChevronLeft size={16}/></button><span>第 <input aria-label="原页页码" type="number" min={1} max={doc.pages.length} value={page} onChange={event => goPage(Number(event.target.value))}/> / {doc.pages.length} 页</span><button aria-label="下一页" disabled={page >= doc.pages.length} onClick={() => goPage(page+1)}><ChevronRight size={16}/></button></div><img className="page-preview" src={doc.assetBase+currentPage.image} alt={`PDF 第 ${page} 页原页影像`} onClick={() => setSourceZoom(true)}/><p className="source-caption">点击放大。原页影像保留完整版面与图表，用于核对转换结果。</p></> : <div className="notes-empty"><FileText size={27}/><p>Markdown 文档没有 PDF 原页。</p></div>}</div>}
            {panel === 'quality' && <div className="inspector-content"><div className="panel-heading"><h3>转换核对</h3><span className="review-badge">待核对</span></div><p className="quality-intro">自动检查帮助发现异常，最终准确性需要对照 PDF 原文确认。</p>{doc.sourceType==='pdf'&&(doc.tableVersion||0)<4&&<div className="reading-audit"><strong>表格仍是图片版式</strong><p>这份文档导入时表格按原版式保留为图片。重建阅读稿后，表格会变成可选中、可翻译、可导出的表格；无法确定列边界的区域会保留原文文字。</p><button className="button secondary" disabled={processing} onClick={rebuildDoc}>重建阅读稿并改为表格</button></div>}{usageList.length > 0 && <div className="reading-audit usage-audit"><strong>用量与费用</strong>{usageList.map(row => <div className="usage-row" key={row.label}><span>{row.label}</span><span title={`输入 ${row.usage.prompt_tokens} · 输出 ${row.usage.completion_tokens} tokens`}>{formatTokens(row.usage.prompt_tokens)} in / {formatTokens(row.usage.completion_tokens)} out</span><strong>{row.usage.cost?.priced ? `¥${formatMoney(row.usage.cost.total)}` : '未定价'}</strong></div>)}<div className="usage-row total"><span>合计</span><span>{formatTokens(usagePrompt)} in / {formatTokens(usageCompletion)} out</span><strong>{usagePriced ? `¥${formatMoney(usageCost)}` : '—'}</strong></div><p className="usage-note">按 DeepSeek 官方价目估算：输入区分缓存命中，高峰与空闲分别计价；法定节假日按高峰价计。经 OpenCode 线路调用同系列 DeepSeek 模型时同样按该价目折算；价目以外的模型只记录 token。</p></div>}{doc.translation && <div className="reading-audit"><strong>翻译进度</strong><p>自动通过 {doc.translation.translatedSegments ?? doc.translation.segments}/{doc.translation.segments} 段 · 人工采纳 {doc.translation.manualSegments || 0} 段 · 待核对 {doc.translation.unresolvedSegments?.length || 0} 段 · 尚未处理 {doc.translation.pendingSegments?.length || 0} 段</p>{doc.translation.requests !== undefined && <p>本次请求 {doc.translation.requests} 次 · 复用 {doc.translation.cachedSegments || 0} 段{doc.translation.recoveredSegments ? `（其中 ${doc.translation.recoveredSegments} 段来自重新核对的已生成译文）` : ""}</p>}{doc.translation.timing && <p>本次用时 {(doc.translation.timing.elapsedMs / 1000).toFixed(1)} 秒 · 等待服务响应 {(doc.translation.timing.requestMs / 1000).toFixed(1)} 秒</p>}<p>有歧义的已译内容会附核对提示；明确校验失败的片段保留英文，候选保存在下方；不会自动重译。</p></div>}{!!reviews.length&&<div className="reading-audit translation-reviews"><strong>翻译待核对 · {reviews.length} 段</strong><p>检查只做提示，不再自动请求纠错。可对照原文采纳候选，或只重新翻译所选段落一次；没有完整候选的段落继续保留英文。人工采纳不计入自动检查通过。</p>{reviews.map(item=><div className="translation-review" key={item.id}><div className="translation-review-head"><span>第 {item.page} 页 · 片段 {item.id}</span></div><p className="translation-review-reason">{item.reason}</p><div className="translation-review-draft"><p className="translation-review-chinese">{Array.isArray(item.draft)&&item.draft.length?item.draft.join(''):'未获得可用的完整候选译文。'}</p><p className="translation-review-source">{Array.isArray(item.source)?item.source.join(''):''}</p></div><div className="auxiliary-actions"><button className="text-link" onClick={()=>{goPage(item.page);setSourceZoom(true);}}>查看 PDF 原页</button>{!!item.draft?.length&&<button className="text-link" disabled={processing} onClick={()=>void acceptReview(item.id)}>采用此译文</button>}<button className="text-link" disabled={processing||!aiConfig?.enabled||!aiConfig.keyConfigured} onClick={()=>void retryReview(item.id)}>重新翻译此段</button></div></div>)}</div>}{doc.readingAudit&&<div className="reading-audit"><strong>纯净阅读稿</strong><p>保留 {doc.readingAudit.bodyPages.length} 页阅读内容、{doc.readingAudit.retained.figures} 幅图形、{doc.readingAudit.retained.tables} 张表格。</p><p>{doc.readingAudit.excludedPages.length} 页出版附录已分离；作者、机构标识和重复页眉页脚保存在下方附属信息。</p>{!!doc.readingAudit.joins&&<p>已连接 {doc.readingAudit.joins} 处跨栏／跨页段落。</p>}{!!doc.readingAudit.preserved?.length&&<details><summary>保留 {doc.readingAudit.preserved.length} 段已有编辑／批注</summary>{doc.readingAudit.preserved.map((item,i)=><p key={i}>第 {item.page} 页 · {item.text}</p>)}</details>}<button className="button secondary" disabled={processing} onClick={rebuildDoc}>从原 PDF 重建阅读稿</button></div>}{doc.preflightAudit&&<div className="reading-audit"><strong>全文结构预审</strong><p>通过 {doc.preflightAudit.pages.filter(p=>p.status==='accepted').length} 页 · 本地保留 {doc.preflightAudit.pages.filter(p=>p.status==='local').length} 页 · 保留编辑 {doc.preflightAudit.pages.filter(p=>p.status==='protected').length} 页</p><p>跳过后续处理：{doc.preflightAudit.excludedPages?.length||0} 个完整页面、{doc.preflightAudit.excludedRegions||0} 个非正文区域。方法与数据附录保留。</p>{!!doc.preflightAudit.selection&&<p>候选来源：首页 {doc.preflightAudit.selection.cover} · 两栏 {doc.preflightAudit.selection.columns} · 页顶联系方式 {doc.preflightAudit.selection.contact} · 模板已确认 {doc.preflightAudit.selection.remembered}；本轮未送审 {doc.preflightAudit.selection.skipped} 页。</p>}<p>本次预审 {doc.preflightAudit.requests} 次请求，复用 {doc.preflightAudit.cachedPages} 页；已返回用量：输入 {doc.preflightAudit.usage.prompt_tokens.toLocaleString()}、输出 {doc.preflightAudit.usage.completion_tokens.toLocaleString()} tokens。局部复核另计，未返回用量的失败请求可能仍计费。</p><p>{doc.preflightAudit.scope}</p>{doc.preflightAudit.pages.filter(p=>p.status!=='accepted').map(p=><button key={p.page} className="text-link" onClick={()=>{goPage(p.page);setSourceZoom(true);}}>第 {p.page} 页 · {p.reason}</button>)}</div>}{doc.visualAudit&&<div className="reading-audit"><strong>原页视觉核对</strong><p>{doc.visualAudit.status==='disabled'?'未启用视觉核对':`通过 ${doc.visualAudit.pages.filter(p=>['accepted','retained'].includes(p.status)).length} 页 · 待核对 ${doc.visualAudit.pages.filter(p=>['fallback','local'].includes(p.status)).length} 页 · 保留编辑 ${doc.visualAudit.pages.filter(p=>p.status==='protected').length} 页`}</p><p>{doc.visualAudit.scope}</p>{doc.visualAudit.pages.filter(p=>!['accepted','excluded'].includes(p.status)).map(p=><button key={p.page} className="text-link" onClick={()=>{goPage(p.page);setSourceZoom(true);}}>第 {p.page} 页 · {p.reason}</button>)}<button className="button secondary" disabled={busy||!aiConfig?.enabled} onClick={organizeDoc}>重新核对复杂版面</button></div>}<div className="quality-stats"><div><strong>{doc.stats.pages}</strong><span>原页保留</span></div><div><strong>{doc.stats.ocrPages || 0}</strong><span>OCR 扫描页</span></div><div><strong>{doc.warnings.length}</strong><span>核对提示</span></div></div><div className="engine-info"><span>转换引擎</span><strong>{doc.engine}</strong>{doc.translation && <><span>翻译引擎</span><strong>{doc.translation.engine}</strong></>}</div>{(doc.translation?.validation || doc.aiOrganization?.validation) && <div className="quality-card format-audit"><FileCheck size={17}/><div><strong>格式校验 · {doc.translation?.validation?.status === 'paused' ? '已暂停，可继续' : doc.translation?.validation?.status === 'partial' ? '部分完成，含未译片段' : doc.translation?.validation?.warnings ? '通过，含待核对提示' : '通过自动检查'}</strong><p>{(doc.translation?.validation || doc.aiOrganization?.validation)?.mode === 'strict' ? '严格检查' : '数字异常仅提示'} · 术语 {(doc.translation?.validation || doc.aiOrganization?.validation)?.glossaryEntries} 条{doc.translation ? ' · 翻译自动纠错已关闭' : ''}</p><p>{(doc.translation?.validation || doc.aiOrganization?.validation)?.scope}</p></div></div>}{!doc.warnings.length && <div className="quality-card"><CheckCheck size={17}/><p>未发现自动检查覆盖的异常。仍建议核对关键文字、数字和图表。</p></div>}<button className="button secondary" disabled={processing||doc.sourceType!=='pdf'} onClick={previewClean}>重新净化与标题修复</button><h4 className="auxiliary-heading">附属信息 · {(doc.auxiliary||[]).filter(a=>!a.restored).length} 条</h4>{doc.auxiliary?.map((item,index)=><details className="auxiliary-info" key={item.id||index}><summary>第 {item.page} 页 · {({'preflight-legal':'预审：披露与免责','preflight-author':'预审：作者信息','preflight-publication':'预审：出版信息','preflight-decoration':'预审：装饰信息',contact:'联系方式',footnote:'页底附注',legal:'版权与披露','margin-art':'页边装饰标识','toc-sidebar':'目录与作者信息','legal-section':'披露附录','staff-directory':'机构人员目录','publisher-logo':'机构标识','publisher-label':'机构署名','publication-header':'出版抬头','publication-sidebar':'出版侧栏','author-block':'作者资料','running-furniture':'页眉页脚','delivery-mark':'投递标识','nonprinting-text':'隐藏辅助文字','publisher-decoration':'出版装饰'} as Record<string,string>)[item.kind]||'附属信息'}{item.restored?' · 已恢复':''}</summary><p>{item.reason||'已从正文分离，原始内容保留如下。'}</p><pre>{item.text}</pre><div className="auxiliary-actions"><button className="text-link" onClick={()=>{goPage(item.page);setSourceZoom(true);}}>查看 PDF 原页</button><button className="text-link" disabled={busy||!!item.restored} onClick={()=>void task(async()=>{await acceptDocument(await api.restoreAuxiliary(doc.id,item.id||'legacy-'+index),true);inform('附属信息已恢复到正文。');})}>{item.restored?'已恢复':'恢复到正文'}</button></div></details>)}{doc.warnings.map((item, index) => <button className="warning-card" key={index} onClick={() => { goPage(item.page); setSourceZoom(true); }}><div><AlertCircle size={14}/><strong>第 {item.page} 页</strong><ChevronRight size={13}/></div><p>{item.message}</p></button>)}</div>}
            {panel === 'decisions' && <AiDecisionPanel doc={doc} busy={busy} onSource={value => { goPage(value); setSourceZoom(true); }} onAdopt={entry => void adoptDecision(entry)} onUndo={entry => void undoDecision(entry)}/>}
          </aside>}
        </div>
        <footer className="statusbar"><span><span className="status-dot"/> 本地工作区 <span className="meta-dot">·</span> {doc.sourceType === 'pdf' ? '原始 PDF 已保留' : doc.sourceType === 'web' ? '网页正文与本地图片' : 'Markdown 文档'}</span><div>{doc.pages.length > 0 && <button onClick={() => { setSourceZoom(true); }}>第 {page} / {doc.pages.length} 页</button>}<span>{focusedLanguage === 'english' ? '英文' : '中文'} · {editing ? '可编辑' : '阅读'}</span></div></footer>
      </> : <div className="welcome"><div className="welcome-illustration"><div className="illustration-page"><div className="illustration-tag">PDF → MARKDOWN</div><div className="illustration-title"/><div className="illustration-line"/><div className="illustration-line short"/><div className="illustration-highlight"/><div className="illustration-line"/><div className="illustration-chart"><span/><span/><span/><span/><span/></div></div><div className="illustration-note"><MessageSquare size={17}/><span>读懂，也记住。</span></div></div><span className="welcome-eyebrow">你的本地阅读工作台</span><h1>让每一页，成为你的知识。</h1><p>将 PDF 转成清晰的 Markdown，接入 AI 整理与翻译，<br/>在文字之间留下思考。</p><button className="button primary welcome-import" disabled={processing || booting} onClick={() => importDoc()}>{booting ? <LoaderCircle size={17} className="spin"/> : <Plus size={18}/>} {booting ? '正在准备工作区' : '导入第一份文档'}</button><span className="welcome-hint">支持 PDF 与 Markdown · 原始文件会保留</span><div className="welcome-features"><div><FileText size={20}/><strong>清晰转换</strong><span>连续正文、清晰表格与图表</span></div><div><Languages size={20}/><strong>AI / 离线翻译</strong><span>在设置中选择处理方式</span></div><div><Highlighter size={20}/><strong>边读边记</strong><span>加粗、高亮与关联备注</span></div></div>{!health.ready && !booting && <div className="inline-alert">{health.error || '处理环境未就绪，请查看设置。'}</div>}</div>}
    </main>
    {background && (() => {
      const stage = progress?.stage;
      const ratio = progress && progress.total > 0 ? Math.min(1, progress.current / progress.total) : null;
      const percent = Math.round(progressMax.current * 100);
      const elapsed = Math.max(0, Math.round((clock - background.startedAt) / 1000));
      const uncertain = ratio === null;
      const quiet = clock - lastFrameAt.current;
      // 文件名随每帧到达；background 是开始那一刻的快照，不含标题，所以先看帧。
      const fileTitle = progress?.title || background.title;
      const heading = fileTitle && !background.label.includes(fileTitle) ? `${background.label} · ${fileTitle}` : background.label;
      const step = stage ? `${stage.index}/${stage.total} · ${stage.label}` : '准备中';
      const quietSeconds = Math.floor(quiet / 1000);
      const detail = background.cancelled ? '正在停止，已生成的内容会保留'
        : quiet > 8000 ? (uncertain ? `已等待 ${quietSeconds} 秒，此步无法再细分` : `${progress?.label || '正在处理'} · 已等待 ${quietSeconds} 秒`)
          : progress?.label && progress.label !== stage?.label ? progress.label
            : '可继续阅读和切换文档';
      return <div className={`progress-banner${background.cancelled ? ' stopping' : ''}`} role="status" aria-live="polite">
        <LoaderCircle className="spin" size={18}/>
        <div className="job-body">
          <div className="job-head"><strong title={heading}>{heading}</strong><small>{percent}%</small></div>
          <div className="job-stage"><span>{step}</span><span>{elapsed >= 60 ? `${Math.floor(elapsed / 60)} 分 ${elapsed % 60} 秒` : `${elapsed} 秒`}{progress?.remote ? ' · AI 处理' : ' · 本地处理'}</span></div>
          <div className={`job-track${uncertain ? ' uncertain' : ''}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={uncertain ? undefined : percent}>
            <span className="job-fill" style={{ width: `${percent}%` }}/>
            {uncertain && <span className="job-sweep"/>}
          </div>
          <div className="job-foot"><span title={detail}>{detail}</span><button className="button secondary" disabled={background.cancelled} onClick={() => void cancelTask()}>{background.cancelled ? '正在停止' : '取消任务'}</button></div>
        </div>
      </div>;
    })()}
    {!background && outcome && (() => {
      const heading = outcome.title && !outcome.label.includes(outcome.title) ? `${outcome.label} · ${outcome.title}` : outcome.label;
      const seconds = Math.max(1, Math.round(outcome.ms / 1000));
      return <div className="progress-banner done" role="status">
        <CheckCheck size={18}/>
        <div className="job-body">
          <div className="job-head"><strong title={heading}>{heading}</strong><small>已完成</small></div>
          <div className="job-stage"><span>{seconds >= 60 ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒` : `${seconds} 秒`}</span><span>结果已保存到本地</span></div>
          <div className="job-track"><span className="job-fill" style={{ width: '100%' }}/></div>
        </div>
      </div>;
    })()}
    {toast && <div className="toast" role="status"><AlertCircle size={17}/><span>{toast}</span><button aria-label="关闭提示" onClick={() => setToast('')}><X size={15}/></button></div>}
    {noteDraft && <div className="modal-backdrop"><form className="modal note-modal" onSubmit={event => { event.preventDefault(); saveNote(); }}><div className="modal-header"><h2>{noteDraft.id ? '编辑备注' : '添加备注'}</h2><button type="button" aria-label="关闭备注窗口" onClick={() => setNoteDraft(null)}><X size={19}/></button></div><span className="modal-subtitle">第 {noteDraft.page} 页 · {noteDraft.language === 'english' ? '英文原文' : '中文译文'}</span>{noteDraft.quote && <blockquote>{noteDraft.quote}</blockquote>}<textarea autoFocus aria-label="备注内容" placeholder="写下你的理解、疑问或下一步想法…" value={noteBody} onChange={event => setNoteBody(event.target.value)}/><div className="modal-footer"><span>保存在本地文档中</span><button className="button primary" type="submit" disabled={!noteBody.trim()}><Check size={15}/> 保存备注</button></div></form></div>}
    {notionOpen && doc && <NotionPublishDialog docId={doc.id} title={doc.title} language={notionLanguage}
      hasChinese={!!doc.chinese}
      chineseStale={!!doc.chineseStale}
      comments={doc.comments || []}
      buildMarkdown={(target, options) => { const editor = editors.current[target]; if (!editor || !docRef.current) throw new Error(target === 'chinese' ? '中文译文尚未就绪，请先完成翻译。' : '编辑器尚未就绪，请稍后再试。'); return exportContent(editor.getHTML(), docRef.current, target, options); }}
      publishes={doc.notionPublishes || []}
      onClose={() => setNotionOpen(false)}
      onPublished={record => assignDoc({ ...(docRef.current || doc), notionPublishes: [record, ...(docRef.current?.notionPublishes || [])].slice(0, 20) })}
      onRemoved={id => assignDoc({ ...(docRef.current || doc), notionPublishes: (docRef.current?.notionPublishes || []).filter(item => item.id !== id) })}
      inform={inform}/>}
    {settings && <div className="modal-backdrop"><div className="modal settings-modal"><div className="modal-header"><h2>设置与备份</h2><button aria-label="关闭设置" onClick={() => setSettings(false)}><X size={19}/></button></div><div className="settings-section"><h3>PDF 正文净化</h3><label className="preference-check"><input type="checkbox" aria-label="忽略页底附注" checked={preferences.ignoreFootnotes} onChange={e=>{const value={...preferences,ignoreFootnotes:e.target.checked};setPreferences(value);void api.savePreferences(value).then(setPreferences).catch(error=>inform(error.message));}}/> 忽略页底附注、版权与免责声明</label><label className="preference-check"><input type="checkbox" aria-label="忽略联系方式" checked={preferences.ignoreContacts} onChange={e=>{const value={...preferences,ignoreContacts:e.target.checked};setPreferences(value);void api.savePreferences(value).then(setPreferences).catch(error=>inform(error.message));}}/> 剔除作者姓名、职位与联系方式</label><p className="settings-help">默认生成仅含正文与必要图表的阅读稿，作者栏、机构标识、出版信息与披露附录会分离。保留图表来源、单位、口径和方法附录。改变偏好后，已有文档可使用“重建阅读稿”，原文件及历史版本保留。</p></div><div className="settings-section"><h3>阅读显示</h3><label className="ai-field">阅读宽度<input aria-label="阅读宽度" type="range" min="640" max="1040" step="20" value={readingWidth} onChange={e=>setReadingWidth(Number(e.target.value))}/><span>{readingWidth} px</span></label><button className="button secondary" onClick={()=>{setLibraryOpen(false);setPanelOpen(false);setSettings(false);}}>进入专注阅读</button></div><AiSettingsForm config={aiConfig} onSaved={setAiConfig}/><div className="settings-section"><h3>免费本地翻译</h3><div className="settings-row"><Languages size={21}/><div><strong>Argos 英译中 · CPU 本地运行</strong><p>{health.modelReady ? '模型已就绪，无需 API 密钥，使用时无需联网。' : '模型未安装，请运行 scripts/setup.ps1 准备模型。'}</p></div><span className={`badge ${health.modelReady ? 'ready' : ''}`}>{health.modelReady ? '已就绪' : '未就绪'}</span></div><p className="settings-help">译文适合辅助阅读。术语、数字及复杂句请结合原文核对。选择本地模式时无需联网或 API 费用。</p></div><div className="settings-section"><h3>文档数据</h3><code className="data-path">{dataPath}</code><button className="button secondary" onClick={() => void api.revealData()}><FolderOpen size={15}/> 打开数据文件夹</button></div><div className="settings-section"><h3>备份与恢复</h3><div className="settings-buttons"><button className="button secondary" disabled={!doc || busy} onClick={() => void task(async () => { const result = await api.backup(doc!.id); if (result) inform('完整文档备份已保存。'); })}><Archive size={15}/> 备份当前文档</button><button className="button secondary" disabled={busy} onClick={() => void task(async () => { const value = await api.restoreBackup(); if (value) { await openDoc(value); await refreshList(); setSettings(false); inform('备份已恢复为新的文档。'); } })}><RotateCcw size={15}/> 恢复备份包</button><button className="button secondary" disabled={!doc || busy} onClick={() => void task(async () => { setVersions(await api.versions(doc!.id)); setSettings(false); })}><Undo2 size={15}/> 历史版本</button></div><p className="settings-help">备份包包含原 PDF、图像、原文、译文及全部备注。每五分钟编辑及重新翻译前保留历史，最多 30 个版本。</p></div><div className="settings-version">拾页{appVersion ? ` v${appVersion}` : ''} · 本地桌面阅读器</div></div></div>}
    {cleanup&&doc&&<div className="modal-backdrop"><div className="modal cleanup-modal"><div className="modal-header"><h2>正文净化与标题修复预览</h2><button aria-label="关闭净化预览" onClick={()=>setCleanup(null)}><X size={19}/></button></div><p className="settings-help">已确认标题恢复为标题；附属信息移出正文并单独保存。含正文、已有编辑或批注的候选保持原样。</p>{!cleanup.candidates.length&&<p>没有发现可净化或修复的候选内容。</p>}{cleanup.candidates.map(candidate=><label key={candidate.id} className="cleanup-candidate"><input type="checkbox" disabled={!candidate.eligible||busy} checked={cleanupChosen.includes(candidate.id)} onChange={e=>setCleanupChosen(e.target.checked?[...cleanupChosen,candidate.id]:cleanupChosen.filter(id=>id!==candidate.id))}/><div><strong>第 {candidate.page} 页 · {candidate.kind==='heading'?'恢复小标题':'移至附属信息'}</strong><p>{candidate.text}</p><small>{candidate.reason}</small></div></label>)}<div className="modal-footer"><button className="button secondary" onClick={()=>setCleanup(null)}>取消</button><button className="button primary" disabled={busy||!cleanupChosen.length} onClick={()=>void task(async()=>{await acceptDocument(await api.applyCleanup(doc.id,cleanupChosen),true);setCleanup(null);inform('净化与修复已完成，原版本已保留。');})}>应用所选修改</button></div></div></div>}
    {tableZoom&&<div className="modal-backdrop"><div className="modal table-modal"><div className="modal-header"><h2>展开表格</h2><button aria-label="关闭表格" onClick={()=>setTableZoom(null)}><X size={19}/></button></div><div className="reader-prose table-expanded" dangerouslySetInnerHTML={{__html:tableZoom}}/></div></div>}
    {sourceZoom && doc && currentPage && <div className="modal-backdrop source-lightbox" onClick={() => setSourceZoom(false)}><button className="lightbox-close" aria-label="关闭原页放大" onClick={() => setSourceZoom(false)}><X size={22}/></button><div className="lightbox-content" onClick={event => event.stopPropagation()}><div className="lightbox-navigation"><button aria-label="原页上一页" disabled={page <= 1} onClick={() => onPage(page-1)}><ChevronLeft size={18}/></button><span>PDF 原页 · 第 {page} / {doc.pages.length} 页</span><button aria-label="原页下一页" disabled={page >= doc.pages.length} onClick={() => onPage(page+1)}><ChevronRight size={18}/></button></div><img src={doc.assetBase+currentPage.image} alt={`放大的 PDF 第 ${page} 页`}/></div></div>}
    {imageZoom && zoomImage && <div className="modal-backdrop source-lightbox" onClick={() => setImageZoom(null)}>
      <button className="lightbox-close" aria-label="关闭插图放大" onClick={() => setImageZoom(null)}><X size={22}/></button>
      <div className="lightbox-content" onClick={event => event.stopPropagation()}>
        <div className="lightbox-navigation">
          <button aria-label="上一张插图" disabled={imageZoom.index <= 0} onClick={() => setImageZoom(current => current && { ...current, index: current.index - 1 })}><ChevronLeft size={18}/></button>
          <span>文档插图 · {imageZoom.index + 1} / {imageZoom.list.length}{zoomImage.alt ? ` · ${zoomImage.alt}` : ''}</span>
          <button aria-label="下一张插图" disabled={imageZoom.index >= imageZoom.list.length - 1} onClick={() => setImageZoom(current => current && { ...current, index: current.index + 1 })}><ChevronRight size={18}/></button>
        </div>
        <img src={zoomImage.src} alt={zoomImage.alt || '放大的文档插图'}/>
        {imageZoom.page > 0 && <div className="lightbox-footer"><button className="text-button" onClick={() => { const target = imageZoom.page; setImageZoom(null); goPage(target); setPanel('source'); setPanelOpen(true); }}>查看第 {imageZoom.page} 页原页</button></div>}
      </div>
    </div>}
    {sourceMarkdown !== null &&  <div className="modal-backdrop"><div className="modal markdown-modal"><div className="modal-header"><h2>Markdown 源码</h2><button aria-label="关闭源码" onClick={() => setSourceMarkdown(null)}><X size={19}/></button></div><p className="settings-help">切换回编辑器时会重建正文。所选版本的文字备注会保留，但需重新关联；备注和阅读笔记请在侧栏编辑。</p><textarea spellCheck={false} aria-label="Markdown 源码" value={sourceMarkdown} onChange={event => setSourceMarkdown(event.target.value)}/><div className="modal-footer"><button className="button secondary" onClick={() => setSourceMarkdown(null)}>取消</button><button className="button primary" disabled={!editing || busy} onClick={() => { if (activeEditor) { activeEditor.commands.setContent(markdownHtml(sourceMarkdown), { errorOnInvalidContent: false }); onChange(activeEditor.getJSON(), focusedLanguage); } setSourceMarkdown(null); }}>应用修改</button></div></div></div>}
    {versions && <div className="modal-backdrop"><div className="modal"><div className="modal-header"><h2>历史版本</h2><button aria-label="关闭历史版本" onClick={() => setVersions(null)}><X size={19}/></button></div>{!versions.length ? <p className="settings-help">尚无历史版本。编辑后会自动生成快照。</p> : versions.map(version => <button className="version-row" key={version} disabled={busy} onClick={() => void task(async () => { await openDoc(await api.restoreVersion(doc!.id, version)); setVersions(null); inform('已恢复历史版本，恢复前的状态也已保留。'); })}><span>{new Date(Number(version.split('-')[0])).toLocaleString('zh-CN')}</span><span>恢复 <RotateCcw size={14}/></span></button>)}</div></div>}
    {readingFull && <button className="exit-reading-full" onClick={() => void toggleReadingFull()} title="退出全屏阅读（Esc）"><Minimize2 size={15}/> 退出全屏阅读</button>}
    {(readingFull || zoom !== 1) && doc && <div className="reading-zoom" role="group" aria-label="页面缩放">
      <button aria-label="缩小页面" title="缩小页面（Ctrl + 滚轮）" disabled={zoom <= ZOOM_MIN} onClick={() => setZoom(value => clampZoom(value - ZOOM_STEP))}><Minus size={14}/></button>
      <button className="zoom-value" aria-label={`当前页面缩放 ${Math.round(zoom * 100)}%，正文字号 ${readerFontSize(fontSize, zoom)} 像素，点击恢复 100%`} title={`正文字号 ${readerFontSize(fontSize, zoom)} px · 恢复 100%`} onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
      <button aria-label="放大页面" title="放大页面（Ctrl + 滚轮）" disabled={zoom >= ZOOM_MAX} onClick={() => setZoom(value => clampZoom(value + ZOOM_STEP))}><Plus size={14}/></button>
    </div>}
    {urlOpen && <div className="modal-backdrop" onClick={event => { if (event.target === event.currentTarget && !processing) setUrlOpen(false); }}>
      <form className="modal url-modal" role="dialog" aria-modal="true" aria-labelledby="url-import-title" onSubmit={event => { event.preventDefault(); importFromUrl(); }}>
        <div className="modal-header"><h2 id="url-import-title">从网址导入</h2><button type="button" aria-label="关闭网址导入" disabled={processing} onClick={() => setUrlOpen(false)}><X size={19}/></button></div>
        <label className="ai-field">文章网址<input autoFocus aria-label="文章网址" value={urlValue} disabled={processing} onChange={event => setUrlValue(event.target.value)} placeholder="https://example.com/article" spellCheck={false} autoComplete="off"/></label>
        <p className="settings-help">在本地打开页面、只保留正文，导航与广告不会进入文档；图片会下载到文档目录。需要登录、或要点击后才加载正文的页面无法导入，会明确报错且不建立文档。</p>
        <label className="url-option"><input type="checkbox" checked={urlTranslate} disabled={processing || !canTranslate} onChange={event => setUrlTranslate(event.target.checked)}/><span>导入后立即翻译为中文</span></label>
        {!canTranslate && <p className="settings-help">当前没有可用的翻译引擎，可先导入，稍后在「设置与备份」里配置。</p>}
        <div className="library-dialog-actions"><button type="button" className="button secondary" disabled={processing} onClick={() => setUrlOpen(false)}>取消</button><button type="submit" className="button primary" disabled={processing || !urlValue.trim()}><Link2 size={16}/> 导入</button></div>
      </form>
    </div>}
    {importQueue && <div className="modal-backdrop"><div className="modal">
      <div className="modal-header"><h2>批量导入 {importQueue.length} 个文件</h2><button aria-label="取消批量导入" disabled={foreground} onClick={() => setImportQueue(null)}><X size={19}/></button></div>
      <p className="settings-help">将按顺序逐篇导入。每篇都走与单篇导入完全相同的流程{aiConfig?.enabled ? '（含 AI 结构预审与 AI 整理，费用与逐篇导入相同，不会额外增加）' : '（当前为离线模式，不调用 AI）'}。单篇失败不会中断其余文件。</p>
      <ul className="batch-list">{importQueue.slice(0, 10).map(path => <li key={path}>{path.split(/[\\/]/).pop()}</li>)}{importQueue.length > 10 && <li>…另有 {importQueue.length - 10} 个文件</li>}</ul>
      <div className="library-dialog-actions"><button className="button secondary" disabled={foreground} onClick={() => setImportQueue(null)}>取消</button><button className="button primary" disabled={foreground} onClick={() => void importBatch(importQueue)}>开始导入</button></div>
    </div></div>}
    {dropActive && <div className="drop-overlay" role="status"><div className="drop-card"><Upload size={26}/><strong>松开以导入</strong><span>PDF 或 Markdown · 可一次拖入多个文件</span></div></div>}
  </div>;
}
