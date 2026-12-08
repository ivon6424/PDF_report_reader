import type { JSONContent } from '@tiptap/core';
export interface Note { id: string; body: string; quote: string; page: number; language: Language; createdAt: string; orphaned?: boolean }
export type Language = 'english' | 'chinese';
export interface QualityWarning { page: number; kind: string; message: string }
export type ReasoningEffort = 'default' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export interface AiSettings { enabled: boolean; provider: 'deepseek' | 'xai' | 'opencode' | 'custom'; baseUrl: string; model: string; reasoningEffort?: ReasoningEffort; maxTokens?: number; timeoutSeconds?: number; keyConfigured: boolean; formatInstructions?: string; translationInstructions?: string; glossary?: string; strictValidation?: boolean; structuredOutput?: 'json' | 'schema'; lineHeight?: number; paragraphSpacing?: number; translationThinking?: 'follow' | 'off' }
export interface AiSettings { visionMode?:'auto'|'off'; visionModel?:string; visionMaxPages?:number }
export interface AiSettingsInput extends Omit<AiSettings, 'keyConfigured'> { apiKey?: string; clearKey?: boolean }
export interface AiValidation { version: string; status: string; mode: 'strict' | 'warn'; structuredOutput: string; rulesHash: string; sourceHash?: string; glossaryEntries: number; checks: string[]; sourceUnits?: number; groups?: number; segments?: number; spans?: number; corrections?: number; warnings?: number; scope: string }
export interface UsageCost { currency: string; unit: string; input: number; output: number; total: number; priced: number; unpriced: number }
export interface UsageStat {
  prompt_tokens: number; completion_tokens: number;
  requests?: number; cache_hit_tokens?: number; cache_miss_tokens?: number; reasoning_tokens?: number;
  peak?: { hit: number; miss: number; out: number }; offPeak?: { hit: number; miss: number; out: number };
  models?: string[]; cost?: UsageCost;
}
export interface AiRecord { validation?: AiValidation; engine: string; at: string; model?: string; baseUrl?: string; batches?: number; layoutBatches?: number; requests?: number; cachedSegments?: number; recoveredSegments?: number; localRepairs?: number; timing?: { elapsedMs: number; cacheMs: number; requestMs: number }; parameters?: { reasoningEffort: ReasoningEffort; maxTokens: number; timeoutSeconds: number }; usage?: UsageStat }
export interface ReaderPreferences { ignoreFootnotes:boolean; ignoreContacts:boolean }
export type ChatScope = 'selection' | 'chapter' | 'document';
export interface ChatCitation { id:string; page:number; index:number; quote:string; nodeHash?:string }
// structure carries the block-type move ("段落 → 并入上一条列表项") so the preview
// can say what changes; the words stay the same for every structural kind.
export interface ChatEdit { id:string; index:number; path?:number[]; kind:'replace'|'unwrap'|'rewrite'|'mergeNext'|'mergePrev'|'toList'|'toParagraph'|'setRole'|'split'|'exclude'; role?:string|null; anchor?:string|null; before:string; after:string; structure?:string|null; reason:string; warnings?:{kind:string;message:string}[] }
export interface ChatMessage { id:string; role:'user'|'assistant'; text:string; language:Language; createdAt:string; model?:string; citations?:ChatCitation[]; edits?:ChatEdit[]; appliedIds?:string[]; undone?:boolean; mirrorSkipped?:string[]; coverage?:{scope:ChatScope;selectedBlocks:number;includedBlocks:number;truncated:boolean;hasImages:boolean;method:string;failed?:number;failedParts?:number[]} }
export interface CleanupPreview { sourceHash:string; candidates:{id:string;index:number;page:number;text:string;kind:string;reason:string;eligible:boolean}[] }
export interface LineMergePreview { sourceHash:string; paragraphsBefore:number; paragraphsAfter:number; paragraphs:{page:number;before:string;next:string;after:string}[] }
export interface SelectionContext { language:Language; indexes:number[]; quote:string }
export interface SelectionOrganizationRequest { language:Language; repair?:boolean; blocks:{path:number[];start:number;end:number;source:string}[] }
export interface ChatMessage { selectionFormat?:{changedBlocks:number;selectedBlocks:number;cleaned?:number;repairedBlocks?:number;refusedBlocks?:number} }
// One recorded AI proposal and what the independent checks did with it. Written
// by the validators themselves, so it describes the run that produced the text
// rather than a later reconstruction.
export interface AiDecision { scope:'region'|'group'|'page'; role?:string; code:string; verdict:'adopted'|'downgraded'|'refused'|'rejected'; reason:string; text?:string; ids?:string[]; region?:number }
// A person's decision on a proposal the independent checks refused. The audit
// record stays exactly as the run wrote it; this is the only place a human
// verdict lives, so a rebuild can never turn a refusal into an acceptance.
export interface DecisionAccept { key:string; page:number; source:'preflight'|'visual'; kind:'exclusion'|'page'; role?:string; text?:string; at:string; auxIds?:string[]; warnings?:string[] }
export interface PreflightPage { page:number; status:string; reason?:string; section?:string; cached?:boolean; excluded?:number; notes?:string[]; fingerprint?:string; decisions?:AiDecision[];
  regions?:{id?:string;role:string;level?:number;bbox?:number[];index?:number;text?:string}[] }
export interface VisualPage { page:number; status:string; reason?:string; cached?:boolean; model?:string; risks?:string[]; issues?:string[]; decisions?:AiDecision[];
  removed?:{id:string;role:string;text?:string;bbox?:number[]}[] }
export interface TranslationReview { id: string; page: number; reason: string; source: string[]; draft: string[] | null; at: string }
export interface NotionSettings { tokenConfigured: boolean; defaultPageUrl: string; version: number }
export interface NotionVerify { workspace: string; owner: string; fileLimitBytes: number; page: { id: string; title: string; url: string; archivable: boolean } | null }
export interface NotionSkippedImage { src: string; reason: string }
export interface NotionNote { index: number; page: number; language: Language; quote: string; body: string; orphaned?: boolean }
export interface NotionPublish {
  id: string; pageId: string; pageUrl: string; mode: 'append' | 'subpage'; language: Language | 'both'; languages?: Language[];
  hash: string; title: string; blocks: number; images: number; skippedImages: NotionSkippedImage[];
  blockIds: string[]; warnings: string[]; at: string; duplicate?: boolean;
  comments?: { total: number; posted: { index: number; id: string; blockId: string | null; anchored: boolean }[]; failed: { index: number; reason: string }[]; skipped: number };
}
export interface NotionProgress { runId: string; label: string; current: number; total: number }
export interface Document {
  id: string; title: string; createdAt: string; updatedAt: string;
  english: JSONContent | null; chinese: JSONContent | null; html?: string; markdown?: string;
  pages: { number: number; image: string; width: number; height: number }[];
  warnings: QualityWarning[]; comments: Note[]; notes: string; readingPage: number;
  stats: { pages: number; tables?: number; figures?: number; ocrPages?: number; characters?: number };
  engine: string; sourceType: string; assetBase: string; sourceUrl?: string;
  // 网页导入保留原地址：导出与信息面板要能回到抓取来源。
  webUrl?: string;
  auxiliary?: { id?:string; page: number; kind: string; text: string; bbox: number[]; reason?:string; restored?:boolean }[];
  chat?:ChatMessage[]; aiEdited?:boolean;
  readingVersion?:number;
  // 4 renders detected tables as editable grids; 3 kept them as page crops.
  tableVersion?:number;
  preflightAudit?:{status?:string;scope:string;requests:number;cachedPages:number;excludedPages?:number[];excludedRegions?:number;usage:UsageStat;selection?:{candidates:number;remembered:number;sent:number;accepted:number;skipped:number;cover:number;columns:number;contact:number};pages:PreflightPage[]};
  visualAudit?:{status?:string;scope:string;model?:string;requests?:number;cachedPages?:number;usage?:UsageStat;pages:VisualPage[]};
  readingAudit?:{bodyPages:number[];excludedPages:{page:number;reason:string}[];removed:Record<string,number>;retained:{textBlocks:number;tables:number;figures:number};joins?:number;preserved?:{page:number;text:string;reason:string}[];generatedAt?:string;status:string;scope:string};
  aiOrganization?: AiRecord;
  translation?: AiRecord & { segments: number; translatedSegments?: number; manualSegments?: number; unresolvedSegments?: { id: string; page: number; reason: string }[]; pendingSegments?: { id: string; page: number }[]; manualAccepts?: { id: string; page: number; source?: string[]; at: string }[]; stopReason?: string; diagnosticFile?: string }; chineseStale?: boolean;
  notionPublishes?: NotionPublish[];
  decisionAccepts?: DecisionAccept[];
}
export interface Summary {
  id: string; title: string; pages: number; updatedAt: string; createdAt: string;
  translated: boolean; sourceType: string; review?: number; pending?: number; stale?: boolean; notes?: number;
  tables?: number; figures?: number; characters?: number; ocrPages?: number; warnings?: number;
  org?: string; author?: string; docDate?: string; sourceSha256?: string;
  tags?: string[]; lastOpenedAt?: string | null;
}
export interface DuplicateEntry { id: string; title: string; pages: number; updatedAt: string; createdAt: string; sha256: string; tagged: boolean }
export interface DuplicateGroup { kind: 'file' | 'title'; key: string; reason: string; documents: DuplicateEntry[] }
export interface LibraryStats {
  documents: number; pages: number; translated: number; review: number; pending: number;
  characters: number; notes: number; bytes: number; trashCount: number; trashBytes: number;
}
export interface DocumentInfo {
  id: string; title: string; createdAt: string; updatedAt: string; sourceType: string; engine: string;
  webUrl?: string;
  pages: number; tables: number; figures: number; characters: number; ocrPages: number;
  comments: number; notesLength: number; warnings: number;
  bytes: number; pdfBytes: number; versions: number;
  tags: string[]; lastOpenedAt: string | null; sourceSha256: string;
  usage: { preflight: UsageStat | null; visual: UsageStat | null; organization: UsageStat | null; translation: UsageStat | null };
  organization: { engine: string; model?: string; at: string } | null;
  translation: { engine: string; model?: string; at: string; segments: number; translated: number | null; manual: number; review: number; pending: number; stale: boolean } | null;
  publishes: { id: string; at: string; mode: string; language: string; blocks: number; images: number; url: string }[];
}
export interface LibraryFolder { id: string; name: string; createdAt: string }
export interface LibraryFolders { version: number; folders: LibraryFolder[]; assignments: Record<string, string> }
export type LibraryFolderAction =
  | { action: 'create'; name: string }
  | { action: 'rename'; id: string; name: string }
  | { action: 'delete'; id: string }
  | { action: 'assign'; documentId: string; folderId: string | null };
// 任务在开始时就固定了要走的阶段，帧里带的是“第几步 / 共几步”。
// 阶段内的 current/total 分母各不相同（原页数、预审批数、正文页数），
// 所以总进度必须由阶段序号合成，不能直接拿单帧的比例当进度。
export interface ProgressStage { key: string; label: string; index: number; total: number }
export interface Progress { label: string; current: number; total: number; remote?: boolean; taskId?: string; stage?: ProgressStage; title?: string }
export interface TaskOptions { taskId: string }
export interface Health { ready: boolean; modelReady: boolean; error?: string; engine?: string }
// Resolved by the main process before the renderer sees it: an id means the PDF
// is already in the library, a path means it still has to be imported.
export type ExternalOpen = { id: string; title: string } | { path: string } | { error: string };
export interface AdoptPayload { key:string; page:number; source:'preflight'|'visual'; kind:'exclusion'|'page'; role?:string; text?:string; ids?:string[]; region?:number }
export interface ReaderAPI {
  bootstrap(): Promise<{ documents: Summary[]; health: Health; dataPath: string; version: string; ai: AiSettings; preferences:ReaderPreferences }>;
  savePreferences(value:ReaderPreferences):Promise<ReaderPreferences>;
  cleanupPreview(id:string,task?:TaskOptions):Promise<CleanupPreview>;
  rebuildReading(id:string,task?:TaskOptions):Promise<Document>;
  applyCleanup(id:string,chosen:string[]):Promise<Document>;
  restoreAuxiliary(id:string,identifier:string):Promise<Document>;
  adoptDecision(id:string,payload:AdoptPayload):Promise<Document>;
  undoDecision(id:string,key:string):Promise<Document>;
  archiveSelection(id:string,payload:{language:Language;sourceHash:string;ids:string[]}):Promise<Document>;
  chatContext(id:string,language:Language):Promise<{sourceHash:string;items:{id:string;index:number;page:number}[]}>;
  lineMergePreview(id:string,language:Language):Promise<LineMergePreview>;
  applyLineMerge(id:string,language:Language,sourceHash:string):Promise<Document>;
  organizeSelection(id:string,payload:SelectionOrganizationRequest,task?:TaskOptions):Promise<Document>;
  chat(id:string,payload:{language:Language;scope:ChatScope;action:'ask'|'edit';message:string;page:number;selectedIds:string[]},task?:TaskOptions):Promise<Document>;
  applyChatEdits(id:string,messageId:string,chosen:string[]):Promise<Document>;
  undoChatEdits(id:string,messageId:string):Promise<Document>;
  clearChat(id:string):Promise<Document>;
  translationReviews(id:string):Promise<TranslationReview[]>;
  acceptTranslation(id:string,segmentId:string):Promise<Document>;
  acceptAllTranslations(id:string):Promise<{doc:Document;accepted:number;failed:{id:string;page:number;reason:string}[]}>;
  retryTranslation(id:string,segmentId:string,task?:TaskOptions):Promise<Document>;
  aiSettings(): Promise<AiSettings>;
  saveAiSettings(value: AiSettingsInput): Promise<AiSettings>;
  testAi(): Promise<{ ok: boolean; model: string; message: string }>;
  testVision(): Promise<{ok:boolean;model:string;message:string}>;
  cancelAi(): Promise<boolean>;
  cancelTask(taskId: string): Promise<boolean>;
  organize(id: string,task?:TaskOptions): Promise<Document>;
  list(): Promise<Summary[]>;
  moveDocument(id: string, beforeId: string | null): Promise<Summary[]>;
  renameDocument(id: string, title: string): Promise<Document>;
  deleteDocument(id: string): Promise<Summary[]>;
  listTrash(): Promise<{ id: string; title: string }[]>;
  restoreDocument(id: string): Promise<Document>;
  open(id: string): Promise<Document>;
  importFile(task?:TaskOptions, source?: string): Promise<Document | null>;
  // 粘贴网址导入：抓取、提正文、图片落地都在主进程完成，只提交网址。
  importUrl(task?:TaskOptions, payload?: { url: string }): Promise<Document | null>;
  pathForFile(file: File): string;
  // A dashboard link or command-line path handed to the running reader.
  // Either an already-imported document, a file to import, or a failure note.
  takeExternal(): Promise<ExternalOpen | null>;
  onExternalOpen(fn: () => void): () => void;
  save(doc: Partial<Document> & { id: string }): Promise<Document>;
  translate(id: string,task?:TaskOptions): Promise<Document>;
  exportMarkdown(id: string, payload: { markdown: string }): Promise<string | null>;
  exportPdf(id: string, payload: { html: string; title: string }): Promise<{ path: string; images: number; skipped: number; bytes: number } | null>;
  // Puts the same Markdown on the clipboard as text, plus an HTML flavour whose
  // images are inlined so rich-text pastes keep the pictures.
  copyContent(id: string, payload: { markdown: string; html?: string; withImages?: boolean }): Promise<{ characters: number; images: number; skipped: number; bytes: number }>;
  backup(id: string): Promise<{ path: string } | null>;
  restoreBackup(): Promise<Document | null>;
  versions(id: string): Promise<string[]>;
  restoreVersion(id: string, version: string): Promise<Document>;
  revealData(): Promise<string>;
  windowMaximized(value?: boolean): Promise<boolean>;
  // Renderer-local page zoom (no IPC); returns the factor actually applied.
  setZoom(factor: number): number;
  libraryFolders(): Promise<LibraryFolders>;
  libraryFolders(action: LibraryFolderAction): Promise<LibraryFolders>;
  // Replaces the document's tags; an empty array clears them.
  libraryTags(id: string, tags: string[]): Promise<string[]>;
  purgeTrash(id?: string | null): Promise<{ removed: number; trash: { id: string; title: string }[] }>;
  documentInfo(id: string): Promise<DocumentInfo>;
  scanDuplicates(): Promise<DuplicateGroup[]>;
  libraryStats(): Promise<LibraryStats>;
  deleteDocuments(ids: string[]): Promise<{ documents: Summary[]; removed: number; failed: string[] }>;
  notionSettings(): Promise<NotionSettings>;
  saveNotionSettings(value: { token?: string; clearToken?: boolean; defaultPageUrl?: string }): Promise<NotionSettings>;
  testNotion(value: { pageUrl?: string }): Promise<NotionVerify>;
  openNotionPage(url: string): Promise<boolean>;
  publishNotion(id: string, payload: { markdown?: string; documents?: { language: Language; markdown: string }[]; comments?: NotionNote[]; language: Language; pageUrl: string; mode: 'append' | 'subpage'; title?: string; stripTitle?: boolean }): Promise<NotionPublish>;
  deleteNotionPublish(id: string, publishId: string): Promise<boolean>;
  onNotionProgress(fn: (progress: NotionProgress) => void): () => void;
  onProgress(fn: (progress: Progress) => void): () => void;
}
declare global {
  interface Window { reader: ReaderAPI; readerFlush?: () => Promise<void> }
}
