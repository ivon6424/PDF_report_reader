const { app, BrowserWindow, ipcMain, dialog, protocol, net, shell, safeStorage, nativeImage, clipboard } = require('electron');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn, spawnSync } = require('node:child_process');
const http = require('node:http');
const https = require('node:https');
const { pipeline } = require('node:stream/promises');
const crypto = require('node:crypto');
const readline = require('node:readline');
const { Store, safeId, resolveInside } = require('./store.cjs');
const { migrateDocument, separateAuxiliary } = require('./layout.cjs');
const { repairTables } = require('./tables.cjs');
const { AiService, translationItems } = require('./ai.cjs');
const { NotionService } = require('./notion.cjs');
const { applyLocatedReview, applyAllReviews, locateSegment, reviewLocations, manualEntries } = require('./translation-review.cjs');
const { nodesAt } = require('./translation-locations.cjs');
const { renameWithRetry } = require('./atomic-file.cjs');
const { previewCleanup, applyCleanup, archiveNodes, restoreAuxiliary, hash } = require('./cleanup.cjs');
const decisionApply = require('./decision-apply.cjs');
const { catalog, applyEdits } = require('./assistant.cjs');
const lineMerge = require('./line-merge.cjs');
const { VERSION: READING_VERSION, rebuildDocument } = require('./reading.cjs');
const { Tasks } = require('./tasks.cjs');
const { JobWorker } = require('./job-worker.cjs');
const { takeTaskId } = require('./task-token.cjs');
const { resolveSource } = require('./import-source.cjs');
const { LibraryFolders } = require('./library-folders.cjs');
const { LibraryMeta } = require('./library-meta.cjs');
const { groupDuplicates } = require('./duplicates.cjs');
const { folderSize } = require('./folder-size.cjs');
const { HeaderTemplates } = require('./header-templates.cjs');
const tasks = new Tasks();
const backgroundMethods = new Set(['importFile', 'importUrl', 'rebuildReading', 'organize', 'organizeSelection', 'translate', 'retryTranslation', 'acceptTranslation', 'chat', 'cleanupPreview', 'testAi','testVision']);
const mutationMethods = new Set(['renameDocument','deleteDocument','restoreVersion','applyCleanup','restoreAuxiliary','adoptDecision','undoDecision','archiveSelection','applyChatEdits','undoChatEdits','clearChat','acceptTranslation','acceptAllTranslations']);
let cleanupPreviews = new Map();
let preferenceWrites=Promise.resolve();
async function preferences() {
  try { return {ignoreFootnotes:true,ignoreContacts:true,...JSON.parse(await fs.readFile(path.join(store.root,'application','reader-preferences.json'),'utf8'))}; }
  catch(e) { if(e.code==='ENOENT') return {ignoreFootnotes:true,ignoreContacts:true}; throw new Error('阅读偏好无法读取。'); }
}
// Tags and visit times live outside document.json. A damaged metadata file must
// not make the library unreadable, so listing degrades to "no tags" while an
// explicit tag edit still surfaces the real error.
async function readLibraryMeta() {
  try { return await libraryMeta.read(); }
  catch { return { version: 1, tags: {}, visits: {}, hashes: {} }; }
}
async function summaries() {
  const [documents, meta] = await Promise.all([store.list(), readLibraryMeta()]);
  return documents.map(doc => ({ ...doc, tags: meta.tags[doc.id] || [], lastOpenedAt: meta.visits[doc.id] || null }));
}
function fileSha256(file) {
  return new Promise((resolve, reject) => {
    const digest = crypto.createHash('sha256');
    const stream = fsSync.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', chunk => digest.update(chunk));
    stream.on('end', () => resolve(digest.digest('hex')));
  });
}

// External launch. A dashboard link arrives as shiyue://open?url=... and a
// hand-picked file arrives as a bare path; both collapse into one pending
// target that the renderer pulls, so a click that lands before the window is
// ready is still delivered exactly once.
const EXTERNAL_SCHEME = 'shiyue';
function parseLaunchTarget(list) {
  for (const entry of list || []) {
    const value = String(entry || '').trim().replace(/^"|"$/g, '');
    if (!value) continue;
    if (value.toLowerCase().startsWith(`${EXTERNAL_SCHEME}://`)) {
      try {
        const url = new URL(value);
        // The dashboard packs the report link as base64url. Nothing in it can be
        // mistaken for a cmd escape or an environment expansion on the way here.
        const packed = url.searchParams.get('u');
        if (packed) {
          const decoded = Buffer.from(packed.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
          if (/^https?:\/\//i.test(decoded)) return { url: decoded };
        }
        const target = url.searchParams.get('url') || url.searchParams.get('file');
        if (target) return { url: target };
      } catch { /* a malformed link must not stop the window from opening */ }
      continue;
    }
    // A second launch may also carry a plain path when picking a PDF by hand.
    if (/\.(pdf|md|markdown)$/i.test(value) && fsSync.existsSync(value)) return { file: path.resolve(value) };
  }
  return null;
}

protocol.registerSchemesAsPrivileged([{ scheme: 'reader', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
let window, store, child, ai, notion, folders, libraryMeta, headerTemplates;
let pendingExternal = null;
let sequence = 0;
let allowClose = false;
const pending = new Map();
const ROOT = path.resolve(__dirname, '..');
const resourceRoot = app.isPackaged ? process.resourcesPath : ROOT;
const modelRoot = path.join(resourceRoot, 'models');

function worker() {
  if (child && !child.killed) return child;
  const exe = app.isPackaged ? path.join(resourceRoot, 'worker', 'reader-worker.exe') : path.join(ROOT, '.venv', 'Scripts', 'python.exe');
  const args = app.isPackaged ? [] : ['-u', path.join(ROOT, 'backend', 'worker.py')];
  child = spawn(exe, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
  readline.createInterface({ input: child.stdout }).on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.event === 'progress') {
      window?.webContents.send('reader:progress', message);
      return;
    }
    const waiting = pending.get(message.id);
    if (!waiting) return;
    pending.delete(message.id);
    message.error ? waiting.reject(new Error(message.error)) : waiting.resolve(message.result);
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-5000); });
  const failed = error => {
    for (const p of pending.values()) p.reject(new Error(error?.message || `文档处理进程退出。${stderr.slice(-600)}`));
    pending.clear();
    child = undefined;
  };
  child.on('error', failed);
  child.on('exit', () => failed());
  return child;
}
function call(method, args) {
  const job = tasks.current();
  if (job) {
    tasks.check();
    if (!job.worker) {
      const exe = app.isPackaged ? path.join(resourceRoot, 'worker', 'reader-worker.exe') : path.join(ROOT, '.venv', 'Scripts', 'python.exe');
      job.worker = new JobWorker(exe, app.isPackaged ? [] : ['-u', path.join(ROOT, 'backend', 'worker.py')], job.controller.signal,
        // worker 的帧同样是按当前阶段归属：job 是捕获的引用，enterStage 改的是它。
        value => window?.webContents.send('reader:progress', { ...value, taskId: job.token, ...(job.stage ? { stage: job.stage } : {}), ...(job.title ? { title: job.title } : {}) }));
    }
    return job.worker.call(method, args);
  }
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    try { worker().stdin.write(JSON.stringify({ id, method, args }) + '\n'); }
    catch (error) { pending.delete(id); reject(error); }
  });
}
async function exclusive(action) {
  return action();
}
// 一次任务要走的步骤在开始时就固定下来（只取决于入口和设置），运行中不再变化。
// 渲染层因此能把「第几步 + 这一步的比例」合成一条只增不减的总进度；旧实现直接
// 对每帧的 current/total 求百分比，而分母在阶段之间来回换（原页数 → 预审批数 →
// 正文页数），数字就会往回跳。阶段只在本层维护，Python worker 不需要改：它的帧
// 自动归入当时所处的阶段。
function beginStages(stages) {
  const job = tasks.current();
  if (!job || !Array.isArray(stages) || !stages.length) return;
  job.stages = stages;
  job.stage = null;
}
function enterStage(key) {
  const job = tasks.current();
  if (!job?.stages?.length) return;
  const index = job.stages.findIndex(item => item[0] === key);
  if (index < 0) return;
  job.stage = { key, label: job.stages[index][1], index: index + 1, total: job.stages.length };
  // 新阶段还没有可细分的工作量：明确发 0/0，渲染层据此显示不确定态，而不是把
  // 上一阶段的 100% 冒充成这一阶段的进度。
  reportProgress({ label: job.stage.label, current: 0, total: 0 });
}
function reportProgress(value) {
  tasks.check();
  const job = tasks.current();
  window?.webContents.send('reader:progress', {
    ...value,
    taskId: job?.token,
    ...(job?.stage ? { stage: job.stage } : {}),
    ...(job?.title ? { title: job.title } : {}),
  });
}
// pipelineOptions 里的 progress 就是这个函数，extract/finish 可以直接推进阶段。
reportProgress.enter = enterStage;
function writeDocument(doc, options) { return tasks.commit(() => store.write(doc, options)); }
function assetUrl(id, asset) { return `reader://document/${safeId(id)}/${asset}`; }
// Rejected drafts wait here for a human decision. They are never part of the
// document itself, never cached as successful, and never exported as validated.
function reviewsPath(id) { return path.join(store.folder(id), 'translation-reviews.json'); }
async function writeTranslationReviews(id, reviews) {
  const file = reviewsPath(id), temp = file + '.tmp';
  if (!reviews.length) { await fs.rm(temp, { force: true }).catch(() => {}); await fs.rm(file, { force: true }).catch(() => {}); return; }
  await fs.writeFile(temp, JSON.stringify({ version: 1, at: new Date().toISOString(), reviews }), 'utf8');
  await renameWithRetry(temp, file);
}
async function readTranslationReviews(id) {
  try { const value = JSON.parse(await fs.readFile(reviewsPath(id), 'utf8')); return Array.isArray(value?.reviews) ? value.reviews : []; }
  catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return []; throw error; }
}
// Rejected plans sit next to the accepted cache, one file per attempt. The
// newest one is what the panel described, so it is what a manual adoption reads.
async function newestFile(dir, match) {
  let names;
  try { names = await fs.readdir(dir); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const found = [];
  for (const name of names.filter(match)) {
    try { const info = await fs.stat(path.join(dir, name)); found.push({ name, at: info.mtimeMs }); } catch {}
  }
  found.sort((a, b) => b.at - a.at);
  return found.length ? path.join(dir, found[0].name) : null;
}
function hydrate(doc) {
  return { ...doc, assetBase: `reader://document/${safeId(doc.id)}/`, sourceUrl: doc.sourceFile ? assetUrl(doc.id, doc.sourceFile) : null };
}
function rewriteImages(node, id) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'image' && node.attrs?.src?.startsWith('reader://')) {
    const url = new URL(node.attrs.src);
    node.attrs.src = `reader://document/${id}/${url.pathname.split('/').slice(2).join('/')}`;
  }
  for (const c of node.content || []) rewriteImages(c, id);
}
function handle(name, fn) {
  ipcMain.handle(`reader:${name}`, async (event, ...args) => {
    if (event.sender !== window.webContents) throw new Error('Invalid caller');
    if (backgroundMethods.has(name)) {
      // importFile and importUrl carry their TaskOptions first, so the slot depends
      // on the method. Neither has a document yet: the job owns a new one.
      const token = takeTaskId(name, args);
      return tasks.run(token || crypto.randomUUID(), ['importFile','importUrl','testAi','testVision'].includes(name) ? null : args[0], () => fn(...args));
    }
    if (mutationMethods.has(name)) tasks.assertWritable(args[0]);
    return fn(...args);
  });
}
async function saveSourceEvidence(id,value){
  if(!value.sourceLedger)return value;
  const digest=hash(value.sourceLedger),name=`source-evidence-${digest}.json`,file=path.join(store.folder(id),name);
  await fs.writeFile(file+'.tmp',JSON.stringify(value.sourceLedger),'utf8');await fs.rename(file+'.tmp',file);
  const result={...value,sourceEvidence:name,sourceEvidenceHash:digest};delete result.sourceLedger;return result;
}
async function loadSourceEvidence(doc){
  if(doc.sourceLedger)return doc;
  if(!/^source-evidence-[a-f0-9]{64}\.json$/.test(doc.sourceEvidence||''))throw new Error('原始内容清单缺失，请先重建阅读稿。');
  const sourceLedger=JSON.parse(await fs.readFile(path.join(store.folder(doc.id),doc.sourceEvidence),'utf8'));
  if(hash(sourceLedger)!==doc.sourceEvidenceHash)throw new Error('原始内容清单校验失败，请先重建阅读稿。');
  return {...doc,sourceLedger};
}
function pipelineOptions(doc){
  const folder=store.folder(doc.id);
  return {doc,folder,call,ai,progress:reportProgress,templates:headerTemplates,loadImages:async (page,options)=>{
    if(!/^assets\/page-\d+(?:-body)?\.png$/.test(page.image))throw new Error('原页图片路径无效');
    const root=await fs.realpath(folder),file=await fs.realpath(resolveInside(root,page.image));
    resolveInside(root,path.relative(root,file));
    const bytes=await fs.readFile(file);if(bytes.length>24*1024*1024)throw new Error('原页图片过大');
    return require('./page-images.cjs').pageImages(bytes,nativeImage,options);
  }};
}
async function rebuildReading(id) {
  const doc=await store.read(id);
  if(doc.sourceType!=='pdf') throw new Error('仅 PDF 需要重建阅读稿。');
  // 打开旧文档时也会走到这里，那时没有任务上下文：beginStages/enterStage 都是
  // 空操作，不会凭空发帧。
  const job=tasks.current();
  if(job){job.title=doc.title;beginStages([['inspect','检查原页'],['extract','提取正文与图表'],['save','保存阅读稿']]);}
  const extraction=await require('./preflight-flow.cjs').extract({...pipelineOptions(doc),preferences:await preferences(),remote:false});
  const latest=await store.read(id);
  if (hash(latest.english) !== hash(doc.english)) throw new Error('正文在重建期间发生变化，未覆盖当前内容。');
  const visual=require('./visual.cjs'),recover=visual.needsRecovery(latest);
  let rebuilt=require('./preflight-flow.cjs').rebuild(recover?visual.prepareRecovery(latest):latest,extraction);
  if(recover)rebuilt=visual.recoveryAudit(rebuilt,latest.visualAudit);
  rebuilt.readingPage=latest.readingPage;
  enterStage('save');
  return writeDocument(await saveSourceEvidence(id,rebuilt),{snapshot:true});
}
async function configure() {
  handle('rebuildReading',id=>exclusive(async()=>hydrate(await rebuildReading(id))));
  handle('bootstrap', async () => {
    let health;
    try { health = await call('health', { modelRoot }); } catch (error) { health = { ready: false, modelReady: false, error: error.message }; }
    return { documents: await summaries(), health, dataPath: store.root, version: app.getVersion(), ai: await ai.settings(), preferences:await preferences() };
  });
  // Pulled rather than pushed: the renderer calls this once it can act on it,
  // and the slot is cleared so a target can never be imported twice.
  handle('takeExternal', async () => { const value = pendingExternal; pendingExternal = null; return value; });
  handle('aiSettings', () => ai.settings());
  handle('saveAiSettings', value => ai.save(value));
  handle('testAi', () => exclusive(() => ai.test()));
  handle('testVision', () => exclusive(() => ai.testVision()));
  handle('cancelAi', () => { ai.cancel(); return true; });
  handle('cancelTask', token => tasks.cancel(token));
  handle('savePreferences', async value => {
    if(typeof value?.ignoreFootnotes!=='boolean' || typeof value?.ignoreContacts!=='boolean') throw new Error('转换偏好无效。');
    const prefs={ignoreFootnotes:value.ignoreFootnotes,ignoreContacts:value.ignoreContacts};
    const file=path.join(store.root,'application','reader-preferences.json');
    const operation=preferenceWrites.catch(()=>{}).then(async()=>{await fs.writeFile(file+'.tmp',JSON.stringify(prefs),'utf8');await fs.rename(file+'.tmp',file);return prefs;});
    preferenceWrites=operation;return operation;
  });
  handle('cleanupPreview', id => exclusive(async () => {
    const doc=await store.read(id);
    if(doc.sourceType!=='pdf' || !doc.english) throw new Error('净化预览需要已打开的 PDF 文档。');
    const plan=await call('cleanup',{source:path.join(store.folder(id),doc.sourceFile||'original.pdf'),preferences:await preferences(),blocks:doc.blocks||[]});
    // OCR pages have source-coordinate blocks even without a PDF text layer.
    const prefs=await preferences();
    for(const block of doc.blocks||[]) if(block.kind==='ocr' && block.bbox && (block.confidence||0)>=.9 && /^\s*(?:[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:phone|tel|email)\s*:)/i.test(block.text||'') && prefs.ignoreContacts) plan.regions.push({kind:'contact',page:block.page,bbox:block.bbox,reason:'OCR 联系方式候选'});
    const preview=previewCleanup(await store.read(id),plan);
    tasks.check();
    cleanupPreviews.set(id,preview); return preview;
  }));
  handle('applyCleanup', async (id,chosen) => {
    const doc=await store.read(id),preview=cleanupPreviews.get(id);
    if(!preview) throw new Error('请先生成净化预览。');
    const cleaned=applyCleanup(doc,preview,chosen); cleanupPreviews.delete(id);
    return hydrate(await writeDocument(cleaned,{snapshot:true}));
  });
  handle('restoreAuxiliary', async(id,identifier)=>hydrate(await writeDocument(restoreAuxiliary(await store.read(id),identifier),{snapshot:true})));
  // A person may take a proposal the checks refused. Both plans stay on disk
  // after a refusal, so this never spends a request: it re-reads what the model
  // already answered and applies it as written, with the cost reported.
  handle('adoptDecision', (id,payload)=>exclusive(async()=>{
    if(!payload||typeof payload!=='object')throw new Error('采纳请求无效。');
    const page=Number(payload.page);
    if(!Number.isInteger(page)||page<1||page>100000)throw new Error('采纳请求的页码无效。');
    if(!['preflight','visual'].includes(payload.source)||!['exclusion','page'].includes(payload.kind))throw new Error('采纳请求的类型无效。');
    if(typeof payload.key!=='string'||!payload.key.trim()||payload.key.length>400)throw new Error('采纳请求缺少稳定标识，无法撤回。');
    const doc=await store.read(id);
    const choice={...payload,page};
    if(choice.kind==='exclusion'){
      const result=decisionApply.adoptExclusion(doc,choice);
      return hydrate(await writeDocument(result.doc,{snapshot:true}));
    }
    const folder=store.folder(id);
    let groups=[];
    if(choice.source==='preflight'){
      const file=await newestFile(path.join(folder,'preflight-cache'),name=>/^rejected-.*-p\d+\.json$/.test(name)&&name.endsWith(`-p${page}.json`));
      if(!file)throw new Error('这一页没有留下可采纳的 AI 方案，可能当时没有完成请求。可以点「重新核对复杂版面」再问一次。');
      const stored=JSON.parse(await fs.readFile(file,'utf8'));
      const plan=(stored?.value?.pages||[]).find(item=>item?.page===page);
      if(!plan||!Array.isArray(plan.regions))throw new Error('留下的方案里没有这一页的内容，无法应用。');
      groups=plan.regions.map(region=>({ids:region.ids,role:region.role,level:region.level}));
      const inspection=await call('inspect',{source:path.join(folder,doc.sourceFile||'original.pdf'),output:folder,preferences:await preferences()});
      const info=(inspection.pages||[]).find(item=>item.page===page);
      if(!info||!Array.isArray(info.units))throw new Error('这一页的原始文字坐标读不出来，请先重建阅读稿。');
      const result=decisionApply.adoptPagePlan(doc,choice,groups,info.units,plan.issues||[]);
      return hydrate(await writeDocument(result.doc,{snapshot:true}));
    }
    const file=await newestFile(path.join(folder,'visual-cache'),name=>name.startsWith(`rejected-p${page}-`)&&name.endsWith('.json'));
    if(!file)throw new Error('这一页没有留下可采纳的视觉方案，可能当时没有完成请求。');
    const stored=JSON.parse(await fs.readFile(file,'utf8'));
    const plan=stored?.value;
    if(!plan||!Array.isArray(plan.groups))throw new Error('留下的视觉方案里没有这一页的内容，无法应用。');
    const withLedger=await loadSourceEvidence(doc);
    const ledger=(withLedger.sourceLedger||[]).find(item=>item.page===page);
    if(!ledger||!Array.isArray(ledger.units))throw new Error('这一页的原始内容清单缺失，请先重建阅读稿。');
    const result=decisionApply.adoptPagePlan(doc,choice,plan.groups,ledger.units,plan.issues||[]);
    return hydrate(await writeDocument(result.doc,{snapshot:true}));
  }));
  handle('undoDecision', (id,key)=>exclusive(async()=>{
    if(typeof key!=='string'||!key.trim()||key.length>400)throw new Error('撤回请求无效。');
    const doc=await store.read(id);
    return hydrate(await writeDocument(decisionApply.undoAccept(doc,key),{snapshot:true}));
  }));
  handle('archiveSelection', async(id,payload)=>{
    const doc=await store.read(id),items=catalog(doc,'english');
    if(payload?.language!=='english' || payload.sourceHash!==hash(doc.english) || !Array.isArray(payload.ids) || !payload.ids.length || payload.ids.some(id=>!items.some(i=>i.id===id&&i.editable))) throw new Error('请在英文原文中重新选中要移出的段落。');
    return hydrate(await writeDocument(archiveNodes(doc,items.filter(i=>payload.ids.includes(i.id)).map(i=>i.index)),{snapshot:true}));
  });
  handle('chat', (id,payload)=>exclusive(async()=>{
    const doc=await store.read(id),result=await ai.converse(doc,payload,reportProgress);
    const latest=await store.read(id);
    if(hash(latest[payload.language])!==hash(doc[payload.language])) throw new Error('正文在回答期间发生变化，请重新提问。');
    const at=new Date().toISOString(),message={id:crypto.randomUUID(),role:'assistant',text:result.answer,...result,language:payload.language,documentHash:hash(doc[payload.language]),createdAt:at};
    delete message.answer;
    latest.chat=[...(latest.chat||[]),{id:crypto.randomUUID(),role:'user',text:payload.message,scope:payload.scope,language:payload.language,createdAt:at},message].slice(-100);
    return hydrate(await writeDocument(latest));
  }));
  handle('chatContext',async(id,language)=>{const doc=await store.read(id);if(!['english','chinese'].includes(language)) throw new Error('语言版本无效。');return {sourceHash:hash(doc[language]),items:catalog(doc,language)};});
  handle('lineMergePreview',async(id,language)=>{
    const doc=await store.read(id);
    if(!['english','chinese'].includes(language)||!doc[language]) throw new Error('请选择要合并的语言版本。');
    return lineMerge.preview(doc,language);
  });
  handle('applyLineMerge',async(id,language,sourceHash)=>{
    const doc=await store.read(id);
    if(!['english','chinese'].includes(language)||!doc[language]) throw new Error('请选择要合并的语言版本。');
    const result=lineMerge.apply(doc,language,sourceHash);
    // One snapshot per run: the whole column returns in one step, and the
    // reader can restore the pre-merge version from history.
    return hydrate(await writeDocument(result.doc,{snapshot:result.merged>0}));
  });
  handle('organizeSelection', (id, payload) => exclusive(async () => {
    const formatter = require('./selection-format.cjs'), original = await store.read(id);
    const result = await ai.organizeSelection(original, payload, reportProgress);
    tasks.check();
    const applied = formatter.applyPlan(await store.read(id), result.context, result.plans), at = new Date().toISOString();
    const cleaned = applied.cleaned || 0, refusedBlocks = applied.refused || 0, repairedBlocks = applied.repaired || 0;
    const message = { id: crypto.randomUUID(), role: 'assistant', language: payload.language, createdAt: at, model: result.model, usage: result.usage,
      text: applied.changed
        ? `已整理所选内容${repairedBlocks ? `，修正 ${repairedBlocks} 段表述（数字、单位与名称已核对）` : ''}${cleaned ? `，清掉 ${cleaned} 处乱码` : ''}${refusedBlocks ? `；另有 ${refusedBlocks} 段未通过事实核对，已保持原样` : ''}。`
        : refusedBlocks ? `所选 ${refusedBlocks} 段的改动未通过事实核对，正文未修改。` : '所选内容未发现需要整理的排版、乱码或表述问题。',
      edits: applied.edits,
      appliedIds: applied.edits.map(edit => edit.id), selectionFormat: { changedBlocks: applied.edits.length, selectedBlocks: result.context.units.length, cleaned, repairedBlocks, refusedBlocks } };
    applied.doc.chat = [...(applied.doc.chat || []), message].slice(-100);
    // Publish the content and its undo record in one task commit. A cancellation
    // before this point leaves both the document and its history untouched.
    return tasks.commit(async () => {
      const saved = await store.write(applied.doc, { snapshot: applied.changed });
      if (applied.changed) {
        const current = saved.chat.find(item => item.id === message.id);
        current.undoVersion = (await store.versions(id))[0];
        current.appliedHash = hash(saved[payload.language]);
        return hydrate(await store.write(saved));
      }
      return hydrate(saved);
    });
  }));
  handle('applyChatEdits',async(id,messageId,chosen)=>{
    const doc=await store.read(id),message=(doc.chat||[]).find(m=>m.id===messageId);
    const changed=applyEdits(doc,message,chosen);
    const saved=await writeDocument(changed,{snapshot:true});
    const current=saved.chat.find(m=>m.id===messageId);
    current.undoVersion=(await store.versions(id))[0];current.appliedHash=hash(saved[current.language]);
    return hydrate(await writeDocument(saved));
  });
  handle('undoChatEdits',async(id,messageId)=>{
    const doc=await store.read(id),message=(doc.chat||[]).find(m=>m.id===messageId);
    if(!message?.undoVersion || !message.appliedIds?.length || message.undone || message.appliedHash!==hash(doc[message.language])) throw new Error('正文已继续变化，请使用历史版本核对恢复。');
    const old=JSON.parse(await fs.readFile(path.join(store.folder(id),'history',message.undoVersion),'utf8'));
    doc[message.language]=old[message.language];doc.auxiliary=old.auxiliary;
    doc.chineseStale=message.language==='chinese'&&hash(doc.english)!==hash(old.english)?true:old.chineseStale;
    const anchors=new Set();function collect(n){for(const mark of n?.marks||[])if(mark.type==='annotation')anchors.add(mark.attrs.id);(n?.content||[]).forEach(collect);}collect(doc[message.language]);
    doc.comments=(doc.comments||[]).map(note=>note.language===message.language&&note.quote?{...note,orphaned:!anchors.has(note.id)}:note);message.appliedIds=[];message.undone=true;
    doc.aiEdited=!!old.aiEdited || (doc.chat||[]).some(m=>m.id!==messageId&&m.appliedIds?.length&&!m.undone);
    return hydrate(await writeDocument(doc,{snapshot:true}));
  });
  handle('clearChat',async id=>{const doc=await store.read(id);doc.chat=[];return hydrate(await writeDocument(doc));});
  handle('organize', id => exclusive(async () => {
    const doc = await store.read(id);
    if (!doc.english) throw new Error('请先打开文档完成初始化。');
    const progress=reportProgress;
    tasks.check();
    const job=tasks.current();
    job.title=doc.title;
    const pdf=doc.sourceType==='pdf';
    let settings={enabled:false};
    // 阶段表决定这条进度条总共几步；读不到设置时按本地路径算，宁少不多：
    // 少算的阶段只是不显示，多算的阶段会在条上留一段永远不走的空档。
    try{settings=await ai.settings();}catch{}
    const visualModel=pdf&&settings.enabled&&require('./visual.cjs').modelFor(settings);
    beginStages(pdf
      ? (visualModel
        ? [['inspect','检查原页'],['preflight','结构预审'],['extract','提取正文与图表'],['review','核对版面'],['save','保存阅读稿']]
        : [['inspect','检查原页'],['extract','提取正文与图表'],['save','保存阅读稿']])
      : [['organize','整理段落'],['save','保存阅读稿']]);
    let curated=doc;
    if(pdf){
      const flow=require('./preflight-flow.cjs'),visual=require('./visual.cjs');
      const base=visual.needsRecovery(doc)?visual.prepareRecovery(doc):doc;
      const options={...pipelineOptions(base),preferences:await preferences()};
      const extraction=await flow.extract(options);
      curated=flow.rebuild(base,extraction);
      curated=await flow.finish(curated,options);
      curated=await saveSourceEvidence(id,curated);
    }
    tasks.check();
    let arranged;
    if(!pdf)enterStage('organize');
    try{arranged=doc.sourceType==='pdf'?{...curated.aiOrganization,content:curated.english}:await ai.organize(curated.english, curated.blocks, progress);}
    catch(error){
      tasks.check();
      if(!curated.visualAudit)throw error;
      curated.warnings.push({page:1,kind:'visual-format',message:'版面处理已保留，后续格式整理未通过：'+error.message});
      arranged={content:curated.english,engine:'PDF 版面处理 / 格式整理待重试',at:new Date().toISOString()};
    }
    const latest = await store.read(id);
    if (JSON.stringify(latest.english) !== JSON.stringify(doc.english)) throw new Error('原文在整理期间发生变化，未覆盖当前内容，请重试。');
    const currentUserState={readingPage:latest.readingPage,notes:latest.notes,comments:latest.comments,title:latest.title,chinese:latest.chinese};
    Object.assign(latest,curated,currentUserState,{english:arranged.content});
    if(curated.visualAudit){const {sourceIds,semanticHash}=require('./reading.cjs');latest.readingBaseline=latest.english.content.map(n=>({key:sourceIds(n).join('|'),hash:hash(n),semanticHash:semanticHash(n)}));latest.readingSourceHash=hash(latest.english);}
    if (latest.chinese) latest.chineseStale = true;
    const { content, ...record } = arranged;
    latest.aiOrganization = record;
    latest.engine = arranged.engine + ' / PDF 文字层与图表提取';
    enterStage('save');
    return hydrate(await writeDocument(latest, { snapshot: true }));
  }));
  handle('list', () => summaries());
  handle('moveDocument', (id, beforeId) => exclusive(async () => { await store.move(id, beforeId); return summaries(); }));
  handle('renameDocument', (id, title) => exclusive(async () => {
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 300) throw new Error('文档名称须为 1–300 个字符');
    const doc = await store.read(id);
    return hydrate(await writeDocument({ ...doc, title: title.trim() }));
  }));
  handle('deleteDocument', id => exclusive(async () => { await store.remove(id); cleanupPreviews.delete(id); await libraryMeta.forget(id); return summaries(); }));
  handle('deleteDocuments', ids => exclusive(async () => {
    if (!Array.isArray(ids) || !ids.length) throw new Error('没有选中文档。');
    if (ids.length > 200) throw new Error('一次最多删除 200 篇文档。');
    const failed = [];
    const removedIds = [];
    for (const id of ids) {
      try { await store.remove(id); cleanupPreviews.delete(id); removedIds.push(id); }
      catch (error) { failed.push(`${id}: ${error.message}`); }
    }
    if (removedIds.length) await libraryMeta.forget(removedIds);
    return { documents: await summaries(), removed: removedIds.length, failed };
  }));
  handle('listTrash', () => store.trashed());
  handle('restoreDocument', id => exclusive(async () => hydrate(await store.restoreDeleted(id))));
  // Deleting from the trash is the only irreversible operation in the library.
  // Passing no id empties the whole trash; the caller must confirm first.
  handle('purgeTrash', id => exclusive(async () => {
    if (id == null) {
      const removed = await store.purgeAll();
      await libraryMeta.prune((await store.list()).map(doc => doc.id));
      return { removed, trash: await store.trashed() };
    }
    await store.purge(id);
    await libraryMeta.forget(id);
    return { removed: 1, trash: await store.trashed() };
  }));
  handle('libraryTags', (id, tags) => exclusive(async () => {
    if (!Array.isArray(tags)) throw new Error('标签必须是数组。');
    await store.read(id);
    const next = await libraryMeta.setTags(id, tags);
    return next.tags[id] || [];
  }));
  handle('documentInfo', async id => {
    const doc = await store.read(id);
    const folder = store.folder(id);
    const meta = await readLibraryMeta();
    const [bytes, versions] = await Promise.all([
      folderSize(folder),
      fs.readdir(path.join(folder, 'history')).catch(() => []),
    ]);
    let pdfBytes = 0;
    if (doc.sourceFile) {
      try { pdfBytes = (await fs.stat(path.join(folder, doc.sourceFile))).size; } catch { /* missing source is reported as zero */ }
    }
    return {
      id: doc.id, title: doc.title, createdAt: doc.createdAt, updatedAt: doc.updatedAt,
      sourceType: doc.sourceType, engine: doc.engine, webUrl: doc.webUrl || '',
      pages: doc.pages?.length || 0, tables: doc.stats?.tables || 0, figures: doc.stats?.figures || 0,
      characters: doc.stats?.characters || 0, ocrPages: doc.stats?.ocrPages || 0,
      comments: doc.comments?.length || 0, notesLength: (doc.notes || '').length,
      warnings: doc.warnings?.length || 0,
      bytes, pdfBytes, versions: versions.filter(name => name.endsWith('.json')).length,
      tags: meta.tags[id] || [], lastOpenedAt: meta.visits[id] || null,
      sourceSha256: doc.sourceSha256 || '',
      usage: {
        preflight: doc.preflightAudit?.usage || null,
        visual: doc.visualAudit?.usage || null,
        organization: doc.aiOrganization?.usage || null,
        translation: doc.translation?.usage || null,
      },
      organization: doc.aiOrganization ? { engine: doc.aiOrganization.engine, model: doc.aiOrganization.model, at: doc.aiOrganization.at } : null,
      translation: doc.translation ? {
        engine: doc.translation.engine, model: doc.translation.model, at: doc.translation.at,
        segments: doc.translation.segments,
        translated: doc.translation.translatedSegments ?? null,
        manual: doc.translation.manualSegments || 0,
        review: doc.translation.unresolvedSegments?.length || 0,
        pending: doc.translation.pendingSegments?.length || 0,
        stale: !!doc.chineseStale,
      } : null,
      publishes: (doc.notionPublishes || []).map(item => ({
        id: item.id, at: item.at, mode: item.mode, language: item.language,
        blocks: item.blocks, images: item.images, url: item.pageUrl,
      })),
    };
  });
  // Only documents that were already imported are compared. Hashing a PDF is
  // local and free, but it is cached so a second scan is immediate.
  handle('scanDuplicates', async () => {
    const documents = await store.list();
    const meta = await readLibraryMeta();
    const pendingHashes = {};
    const items = [];
    for (const doc of documents) {
      let sha256 = doc.sourceSha256 || '';
      if (!sha256 && doc.sourceType === 'pdf') {
        const file = path.join(store.folder(doc.id), 'original.pdf');
        let stat;
        try { stat = await fs.stat(file); } catch { stat = null; }
        if (stat) {
          const cached = meta.hashes[doc.id];
          const stamp = stat.mtime.toISOString();
          if (cached && cached.size === stat.size && cached.mtime === stamp) sha256 = cached.sha256;
          if (!sha256) {
            sha256 = await fileSha256(file);
            pendingHashes[doc.id] = { sha256, size: stat.size, mtime: stamp };
          }
        }
      }
      items.push({ ...doc, sha256, tagged: (meta.tags[doc.id] || []).length > 0 });
    }
    if (Object.keys(pendingHashes).length) {
      await libraryMeta.update(state => { Object.assign(state.hashes, pendingHashes); return state; });
    }
    return groupDuplicates(items);
  });
  handle('libraryStats', async () => {
    const documents = await store.list();
    let bytes = 0;
    for (const doc of documents) bytes += await folderSize(store.folder(doc.id));
    let trashBytes = 0, trashCount = 0;
    const entries = await fs.readdir(path.join(store.root, 'trash'), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      trashCount += 1;
      trashBytes += await folderSize(path.join(store.root, 'trash', entry.name));
    }
    return {
      documents: documents.length,
      pages: documents.reduce((sum, doc) => sum + (doc.pages || 0), 0),
      translated: documents.filter(doc => doc.translated).length,
      review: documents.reduce((sum, doc) => sum + (doc.review || 0), 0),
      pending: documents.reduce((sum, doc) => sum + (doc.pending || 0), 0),
      characters: documents.reduce((sum, doc) => sum + (doc.characters || 0), 0),
      notes: documents.reduce((sum, doc) => sum + (doc.notes || 0), 0),
      bytes, trashCount, trashBytes,
    };
  });
  handle('open', async id => {
    let doc = await store.read(id);
    if (tasks.active?.documentId === id) return hydrate(doc);
    if (doc.sourceType === 'pdf' && (doc.layoutVersion || 0) < 2) {
      const source = path.join(store.folder(id), doc.sourceFile || 'original.pdf');
      if (doc.english) {
        const plan = await call('layout', { source, output: store.folder(id), blocks: doc.blocks || [] });
        // Read again after extraction to keep notes saved during the operation.
        doc = separateAuxiliary(migrateDocument(await store.read(id), plan), plan.auxiliaryPlan || { version: 3 });
      } else {
        const result = await call('import', { source, output: store.folder(id) });
        doc = { ...await store.read(id), ...result };
      }
      doc = await writeDocument(doc, { snapshot: true });
    }
    if (doc.sourceType === 'pdf' && (doc.layoutVersion || 0) === 2) {
      const plan = await call('auxiliary', { source: path.join(store.folder(id), doc.sourceFile || 'original.pdf'), blocks: doc.blocks || [] });
      const latest = await store.read(id);
      if ((latest.layoutVersion || 0) === 2) {
        if (latest.english) doc = separateAuxiliary(latest, plan);
        else doc = { ...latest, ...await call('import', { source: path.join(store.folder(id), latest.sourceFile || 'original.pdf'), output: store.folder(id) }) };
        doc = await writeDocument(doc, { snapshot: true });
      } else doc = latest;
    }
    if (doc.sourceType === 'pdf' && !doc.tableVersion) {
      const plan = await call('tables', { source: path.join(store.folder(id), doc.sourceFile || 'original.pdf') });
      const latest = await store.read(id);
      if (!latest.tableVersion) {
        if (latest.english) doc = repairTables(latest, plan);
        else doc = { ...latest, ...await call('import', { source: path.join(store.folder(id), latest.sourceFile || 'original.pdf'), output: store.folder(id) }) };
        doc = await writeDocument(doc, { snapshot: true });
      } else doc = latest;
    }
    if(doc.sourceType==='pdf' && (doc.readingVersion||0)<READING_VERSION) doc=await rebuildReading(id);
    if(doc.sourceType==='pdf' && require('./visual.cjs').needsRecovery(doc)) doc=await rebuildReading(id);
    if(doc.sourceType==='pdf' && doc.english && !doc.layoutQualityVersion) {
      const plan=await call('cleanup',{source:path.join(store.folder(id),doc.sourceFile||'original.pdf'),preferences:await preferences(),blocks:doc.blocks||[]});
      const latest=await store.read(id),preview=previewCleanup(latest,plan);
      const safe=preview.candidates.filter(c=>c.eligible&&['heading','margin-art'].includes(c.kind)).map(c=>c.id);
      doc=safe.length?applyCleanup(latest,preview,safe):latest;doc.layoutQualityVersion=1;
      doc=await writeDocument(doc,{snapshot:true});
    }
    // Recording the visit must never block opening a document.
    libraryMeta.touch(id).catch(() => {});
    return hydrate(doc);
  });
  handle('importFile', (_request, dropped) => exclusive(async () => {
    // A dropped path comes from the renderer, so it is validated again before
    // anything is copied. Without a path the native dialog keeps working.
    let source;
    if (typeof dropped === 'string' && dropped.trim()) {
      source = (await resolveSource(dropped)).source;
    } else {
      const chosen = await dialog.showOpenDialog(window, { title: '导入 PDF 或 Markdown', properties: ['openFile'], filters: [{ name: '文档', extensions: ['pdf', 'md', 'markdown'] }] });
      if (chosen.canceled) return null;
      source = chosen.filePaths[0];
    }
    tasks.check();
    const importSettings = await ai.settings();
    if (path.extname(source).toLowerCase() === '.pdf' && importSettings.enabled && !importSettings.keyConfigured)
      throw new Error('请先在“设置与备份”填写并保存 API 密钥；PDF 导入后将自动调用 AI 整理。');
    const stat = await fs.stat(source);
    if (stat.size > 500*1024*1024) throw new Error('文档超过 500MB，请拆分后导入。');
    const id = crypto.randomUUID();
    const folder = store.folder(id);
    const job = tasks.current();
    job.documentId = id;
    // 标题要在复制之前就定下来：否则复制几百兆文件的这段时间里，进度条只能写
    // “导入文档”，用户没法确认正在处理的是哪一份。
    const title = path.basename(source, path.extname(source));
    job.title = title;
    const pdf = path.extname(source).toLowerCase() === '.pdf';
    const visualModel = pdf && importSettings.enabled && require('./visual.cjs').modelFor(importSettings);
    beginStages(pdf
      ? (visualModel
        ? [['verify','校验原文件'],['inspect','检查原页'],['preflight','结构预审'],['extract','提取正文与图表'],['review','核对版面'],['save','保存阅读稿']]
        : [['verify','校验原文件'],['inspect','检查原页'],['extract','提取正文与图表'],['save','保存阅读稿']])
      : [['read','读取 Markdown'],['save','保存阅读稿']]);
    enterStage(pdf ? 'verify' : 'read');
    let committed = false;
    try {
    tasks.check();
    await fs.mkdir(folder, { recursive: true });
    const createdAt = new Date().toISOString();
    let result;
    if (pdf) {
      await fs.copyFile(source, path.join(folder, 'original.pdf'));
      result = await require('./preflight-flow.cjs').extract({...pipelineOptions({id,sourceFile:'original.pdf'}),preferences:await preferences()});
      result.sourceFile = 'original.pdf';
      result.sourceType = 'pdf';
      // Stored now so duplicate detection never has to re-read the PDF.
      result.sourceSha256 = await fileSha256(path.join(folder, 'original.pdf'));
    } else {
      if (stat.size > 10*1024*1024) throw new Error('Markdown 超过 10MB，请拆分后导入。');
      result = { markdown: await fs.readFile(source, 'utf8'), pages: [], warnings: [], stats: { pages: 0 }, sourceType: 'markdown', engine: 'Markdown' };
      // Copy local Markdown image assets only; never request remote URLs.
      const imagePaths = [...result.markdown.matchAll(/!\[[^\]]*\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g)];
      for (const match of imagePaths) {
        const relative = decodeURIComponent(match[1]);
        if (/^[a-z]+:/i.test(relative) || path.isAbsolute(relative)) continue;
        try {
          const image = resolveInside(path.dirname(source), relative);
          const bytes = await fs.readFile(image);
          const name = `import-${crypto.createHash('sha256').update(relative).digest('hex').slice(0,12)}${path.extname(image).toLowerCase()}`;
          if (!['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(path.extname(name))) continue;
          await fs.mkdir(path.join(folder, 'assets'), { recursive: true });
          await fs.writeFile(path.join(folder, 'assets', name), bytes);
          result.markdown = result.markdown.split(match[1]).join(assetUrl(id, `assets/${name}`));
        } catch { result.warnings.push({ page: 1, kind: 'image', message: `图片未能导入：${relative}` }); }
      }
    }
    let imported={ ...result, id, title, createdAt, english: null, chinese: null, comments: [], readingPage: 1, notes: '' };
    if(result.readingContent) {
      imported=rebuildDocument(imported,result);
      imported=await require('./preflight-flow.cjs').finish(imported,{...pipelineOptions(imported),preferences:await preferences()});
    }
    enterStage('save');
    const doc = await writeDocument(await saveSourceEvidence(id,imported));
    committed = true;
    return hydrate(doc);
    } finally {
      if (!committed) {
        await tasks.current().worker?.dispose();
        try { await fs.rm(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); }
        catch(error) { error.cleanupFailure=true;error.message='任务已停止，但未完成文件清理失败：'+error.message;throw error; }
      }
    }
  }));
  // 网页正文导入：打开、提取、图片落地都在主进程完成，渲染层只提交一个网址。
  // 与 importFile 一样，TaskOptions 在参数首位（见 task-token.cjs）。
  handle('importUrl', (_request, payload) => exclusive(async () => {
    const id = crypto.randomUUID();
    const folder = store.folder(id);
    const job = tasks.current();
    job.documentId = id;
    beginStages([['connect','打开网页并提取正文'],['images','下载图片'],['save','保存阅读稿']]);
    // 网页没有文件名，用域名当标题：同一篇重复导入时也用得上这个识别线索。
    try { job.title = new URL(String(payload?.url || '')).hostname; } catch { job.title = undefined; }
    enterStage('connect');
    await fs.mkdir(folder, { recursive: true });
    let committed = false;
    try {
      const page = await require('./web-import.cjs').convert(payload?.url, {
        folder,
        signal: job.controller.signal,
        check: () => tasks.check(),
        onProgress: label => reportProgress({ label }),
        onStage: key => enterStage(key),
        // 取消不必等到下一个 await 点：抓取窗口由任务持有，取消时直接关掉。
        onWindow: window => { job.worker = { dispose: async () => { try { if (!window.isDestroyed()) window.destroy(); } catch { /* already gone */ } } }; },
      });
      tasks.check();
      job.title = page.title || job.title;
      enterStage('save');
      await fs.writeFile(path.join(folder, 'original.html'), page.html, 'utf8');
      const doc = await writeDocument({
        id, title: page.title, createdAt: new Date().toISOString(),
        markdown: page.markdown, pages: [], warnings: page.warnings, stats: page.stats,
        comments: [], notes: '', readingPage: 1, english: null, chinese: null,
        engine: '网页正文提取', sourceType: 'web', webUrl: page.webUrl,
        // Same fingerprint slot a PDF uses, so re-importing one article is
        // caught by the existing duplicate check instead of stacking copies.
        sourceSha256: crypto.createHash('sha256').update(page.html).digest('hex'),
      });
      committed = true;
      return hydrate(doc);
    } finally {
      if (!committed) {
        await tasks.current().worker?.dispose();
        try { await fs.rm(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }); }
        catch (error) { error.cleanupFailure = true; error.message = '任务已停止，但未完成文件清理失败：' + error.message; throw error; }
      }
    }
  }));
  handle('save', async payload => hydrate(await store.update(payload.id, doc => {
    if (tasks.active?.documentId === payload.id) {
      for (const field of ['title','english','chinese','comments','notes','chineseStale'])
        if (field in payload && JSON.stringify(payload[field]) !== JSON.stringify(doc[field])) tasks.assertWritable(payload.id);
    }
    const allowed = ['title', 'english', 'chinese', 'comments', 'notes', 'readingPage', 'chineseStale'];
    for (const key of allowed) if (key in payload) doc[key] = payload[key];
    if (typeof doc.title !== 'string' || doc.title.length > 300) throw new Error('标题过长');
    if (JSON.stringify(doc).length > 40_000_000) throw new Error('文档编辑内容超过保存上限');
    const snapshot = Date.now() - (doc.lastSnapshot || 0) > 5*60*1000;
    if (snapshot) doc.lastSnapshot = Date.now();
    return { doc, snapshot };
  })));
  handle('translate', id => exclusive(async () => {
    const doc = await store.read(id);
    if (!doc.english) throw new Error('请先打开文档完成初始化。');
    const settings = await ai.settings();
    const job=tasks.current();
    job.title=doc.title;
    // 翻译的段级进度已经足够准（current/total 是段数），这里只补一个收尾阶段，
    // 让“请求都发完、正在落盘”这段时间不至于看着像卡住。
    beginStages([['translate','翻译全文'],['save','保存译文']]);
    enterStage('translate');
    const translated = settings.enabled
      ? await ai.translate(doc.english, reportProgress, [], { legacySourceHash: doc.translation?.cacheVersion === 2 ? undefined : doc.translation?.validation?.sourceHash, recoveryRecord: doc.translation, reviewEntries: await readTranslationReviews(id), manualEntries: manualEntries(doc) })
      : await call('translate', { content: doc.english, modelRoot });
    // Reload so a note/save arriving during translation is not overwritten.
    const latest = await store.read(id);
    if (translated.validation?.status === 'paused' && !translated.translatedSegments && !translated.manualSegments && latest.chinese)
      throw new Error('翻译暂未取得新的可用结果，已有译文保留。' + translated.stopReason);
    const carriedAccepts = manualEntries(doc);
    latest.chinese = translated.content;
    latest.chineseStale = JSON.stringify(doc.english) !== JSON.stringify(latest.english);
    const unresolved = translated.unresolvedSegments || [];
    await writeTranslationReviews(id, unresolved
      .filter(entry => Array.isArray(entry.source))
      .map(({ id: segmentId, page, reason, source, draft }) => ({ id: segmentId, page, reason, source, draft, at: new Date().toISOString() })));
    translated.unresolvedSegments = unresolved.map(({ draft, source, ...rest }) => rest);
    const { content, warnings, ...record } = translated;
    for(const p of doc.visualAudit?.pages||[])if(p.status==='fallback')translated.warnings.push({page:p.page,kind:'translation-original-page',message:'此页保留原版图片，图片中的正文未生成中文译文；请先核对版面或查看原页。'});
    latest.translation = { ...record, at: new Date().toISOString(), ...(carriedAccepts.length ? { manualAccepts: carriedAccepts } : {}) };
    latest.warnings = [...(latest.warnings || []).filter(w => !w.kind.startsWith('translation-')), ...translated.warnings];
    // Old Chinese annotations are retained as orphaned notes for review.
    latest.comments = (latest.comments || []).map(note => note.language === 'chinese' ? { ...note, orphaned: true } : note);
    enterStage('save');
    return hydrate(await writeDocument(latest, { snapshot: true }));
  }));
  // The review queue is a side record, never the document: it exists so a person
  // can read the exact text a rejected draft would have written before deciding.
  handle('translationReviews', async id => {
    await store.read(id);
    return (await readTranslationReviews(id)).map(({ id: segmentId, page, reason, source, draft, at }) => ({ id: segmentId, page, reason, source, draft, at }));
  });
  // A rejected draft is only ever applied on an explicit human decision, and only
  // while it still corresponds to the source text it was produced from.
  handle('acceptTranslation', async (id, segmentId) => {
    if (typeof segmentId !== 'string' || !segmentId) throw new Error('请指定要采纳的片段。');
    const reviews = await readTranslationReviews(id);
    const entry = reviews.find(item => item.id === segmentId);
    if (!entry) throw new Error('该片段没有可采纳的译文草稿，请重新翻译。');
    const doc = await store.read(id);
    if (!doc.english) throw new Error('请先打开文档完成初始化。');
    const target = applyLocatedReview(doc.english, doc.chinese, segmentId, entry.source, entry.draft, doc.translation?.segmentLocations);
    const latest = await store.read(id);
    latest.chinese = target.content;
    const record = latest.translation || {};
    latest.translation = { ...record, segmentLocations: target.segmentLocations,
      unresolvedSegments: (record.unresolvedSegments || []).filter(item => item.id !== segmentId),
      manualAccepts: [...(record.manualAccepts || []).filter(item => item.id !== segmentId), { id: segmentId, page: entry.page, source: entry.source, at: new Date().toISOString() }] };
    latest.warnings = [...(latest.warnings || []).filter(w => !(w.kind === 'translation-unresolved' && String(w.message).startsWith(`片段 ${segmentId} `))),
      { page: entry.page, kind: 'translation-manual-accept', message: `片段 ${segmentId} 的译文经人工确认采纳，未经自动校验通过（${entry.reason}）。请自行核对数字与术语。` }];
    latest.translation.manualSegments = latest.translation.manualAccepts.length;
    latest.translation.validation = { ...record.validation, corrections: 0, correctionPolicy: 'manual-only-v1', warnings: latest.warnings.filter(w => w.kind.startsWith('translation-')).length, status: latest.translation.pendingSegments?.length ? 'paused' : latest.translation.unresolvedSegments.length ? 'partial' : 'passed-with-warnings' };
    return tasks.commit(async () => {
      await writeTranslationReviews(id, reviews.filter(item => item.id !== segmentId));
      return hydrate(await store.write(latest, { snapshot: true }));
    });
  });
  // Bulk acceptance is the same decision as the per-segment button, taken once
  // for everything that can still be applied. Segments whose source changed, or
  // that never produced a complete draft, stay in the queue with their reason.
  handle('acceptAllTranslations', id => exclusive(async () => {
    const reviews = await readTranslationReviews(id);
    if (!reviews.length) throw new Error('没有待核对的译文。');
    const doc = await store.read(id);
    if (!doc.english || !doc.chinese) throw new Error('译文尚未生成，无法采纳。');
    const englishHash = hash(doc.english), chineseHash = hash(doc.chinese);
    return tasks.commit(async () => {
      const latest = await store.read(id);
      if (hash(latest.english) !== englishHash || hash(latest.chinese) !== chineseHash) throw new Error('正文在采纳期间发生变化，请刷新文档后重试。');
      let target = latest.chinese, mapped = latest.translation?.segmentLocations;
      const bulk = applyAllReviews(latest.english, target, mapped, reviews);
      const accepted = bulk.accepted, failed = bulk.failed;
      if (!accepted.length) throw new Error('没有可采纳的译文草稿：' + failed[0].reason);
      const ids = new Set(accepted.map(entry => entry.id)), at = new Date().toISOString();
      target = bulk.content; mapped = bulk.segmentLocations;
      latest.chinese = target;
      const record = latest.translation || {};
      const acceptedEntries = accepted.map(entry => ({ id: entry.id, page: entry.page, source: entry.source, at }));
      latest.translation = { ...record, segmentLocations: mapped,
        unresolvedSegments: (record.unresolvedSegments || []).filter(item => !ids.has(item.id)),
        manualAccepts: [...(record.manualAccepts || []).filter(item => !ids.has(item.id)), ...acceptedEntries] };
      latest.translation.manualSegments = latest.translation.manualAccepts.length;
      latest.warnings = [...(latest.warnings || []).filter(warning => !(warning.kind === 'translation-unresolved' && accepted.some(entry => String(warning.message).startsWith(`片段 ${entry.id} `)))),
        ...accepted.map(entry => ({ page: entry.page, kind: 'translation-manual-accept', message: `片段 ${entry.id} 的译文经人工确认采纳，未经自动校验通过（${entry.reason}）。请自行核对数字与术语。` }))];
      latest.translation.validation = { ...record.validation, corrections: 0, correctionPolicy: 'manual-only-v1',
        warnings: latest.warnings.filter(warning => warning.kind.startsWith('translation-')).length,
        status: latest.translation.pendingSegments?.length ? 'paused' : latest.translation.unresolvedSegments.length ? 'partial' : 'passed-with-warnings' };
      await writeTranslationReviews(id, reviews.filter(entry => !ids.has(entry.id)));
      const saved = await store.write(latest, { snapshot: true });
      return { doc: hydrate(saved), accepted: accepted.length, failed };
    });
  }));
  handle('retryTranslation', (id, segmentId) => exclusive(async () => {
    const doc = await store.read(id), reviews = await readTranslationReviews(id);
    const entry = reviews.find(item => item.id === segmentId);
    if (!entry) throw Error('该片段不在待核对列表中，请刷新文档。');
    if (!doc.english || !doc.chinese || doc.translation?.validation?.sourceHash !== hash(doc.english)) throw Error('原文已变化，请先继续全文翻译以刷新片段位置。');
    locateSegment(doc.english, segmentId, entry.source);
    const locations = reviewLocations(doc.english, doc.chinese, doc.translation.segmentLocations);
    nodesAt(doc.chinese, locations[segmentId]); // Check the target before spending a request.
    const translated = await ai.translate(doc.english, reportProgress, [], { selectedIds: [segmentId], recoveryRecord: doc.translation });
    const selected = translated.selectedResults?.find(item => item.id === segmentId);
    const latest = await store.read(id);
    if (hash(latest.english) !== hash(doc.english)) throw Error('原文在翻译期间发生变化，结果未应用。');
    const record = latest.translation || {}, remaining = reviews.filter(item => item.id !== segmentId);
    const unresolved = (record.unresolvedSegments || []).filter(item => item.id !== segmentId);
    const pending = (record.pendingSegments || []).filter(item => item.id !== segmentId);
    let mapped = record.segmentLocations, newWarnings = [];
    if (selected?.translated) {
      const applied = applyLocatedReview(doc.english, latest.chinese, segmentId, entry.source, selected.translated.spans, locations);
      latest.chinese = applied.content; mapped = applied.segmentLocations;
      newWarnings = selected.warnings.map(w => ({ ...w, message: '片段 ' + segmentId + ' ' + w.message }));
    } else {
      const failure = translated.unresolvedSegments.find(item => item.id === segmentId);
      const reason = failure?.reason || translated.stopReason || '本次未获得完整译文，请手动重试。';
      unresolved.push({ id: segmentId, page: entry.page, reason });
      remaining.push({ ...entry, reason, draft: failure?.draft || entry.draft, at: new Date().toISOString() });
      newWarnings.push({ page: entry.page, kind: 'translation-unresolved', message: '片段 ' + segmentId + ' 保留英文待核对。' + reason });
    }
    latest.warnings = [...(latest.warnings || []).filter(w => !w.kind.startsWith('translation-') || !String(w.message).startsWith('片段 ' + segmentId + ' ')), ...newWarnings];
    const manualAccepts = (record.manualAccepts || []).filter(item => item.id !== segmentId);
    latest.translation = { ...record, segmentLocations: mapped, manualAccepts, manualSegments: manualAccepts.length,
      unresolvedSegments: unresolved, pendingSegments: pending,
      translatedSegments: (record.segments || 0) - unresolved.length - pending.length - manualAccepts.length,
      requests: translated.requests, usage: translated.usage, timing: translated.timing, cachedSegments: 0, lastRetryDiagnosticFile: translated.diagnosticFile, at: new Date().toISOString(),
      validation: { ...record.validation, corrections: 0, correctionPolicy: 'manual-only-v1', warnings: latest.warnings.filter(w => w.kind.startsWith('translation-')).length,
        status: pending.length ? 'paused' : unresolved.length ? 'partial' : latest.warnings.some(w => w.kind.startsWith('translation-')) ? 'passed-with-warnings' : 'passed-automatic-checks' } };
    return tasks.commit(async () => {
      await writeTranslationReviews(id, remaining);
      return hydrate(await store.write(latest, { snapshot: true }));
    });
  }));
  handle('notionSettings', () => notion.settings());
  handle('saveNotionSettings', value => notion.save(value || {}));
  handle('testNotion', value => notion.verify(value?.pageUrl || ''));
  // The renderer cannot navigate to arbitrary URLs; only Notion pages may be
  // handed to the system browser.
  handle('openNotionPage', async value => {
    let url;
    try { url = new URL(String(value || '')); } catch { throw new Error('链接格式无效'); }
    if (url.protocol !== 'https:' || !/(^|\.)notion\.(so|site|com)$/i.test(url.hostname)) throw new Error('只能打开 Notion 页面链接');
    await shell.openExternal(url.href);
    return true;
  });
  handle('publishNotion', async (id, payload = {}) => {
    const maxBytes = 40_000_000;
    // One request can carry several documents (original, translation, or both).
    // Without the array the legacy single-document shape is still accepted.
    const documents = Array.isArray(payload.documents) && payload.documents.length
      ? payload.documents.slice(0, 4).map(item => ({
        language: item?.language === 'chinese' ? 'chinese' : 'english',
        markdown: typeof item?.markdown === 'string' ? item.markdown : '',
      }))
      : null;
    if (documents) {
      if (!documents.every(item => item.markdown.trim())) throw new Error('发布内容无效');
      if (documents.reduce((sum, item) => sum + item.markdown.length, 0) > maxBytes) throw new Error('发布内容无效');
      if (new Set(documents.map(item => item.language)).size !== documents.length) throw new Error('发布内容重复');
    } else if (typeof payload.markdown !== 'string' || !payload.markdown.trim() || payload.markdown.length > maxBytes) {
      throw new Error('发布内容无效');
    }
    const doc = await store.read(id);
    const runId = crypto.randomUUID();
    // Annotations travel with the publish so the publisher can turn them into
    // block comments. Bounds are defensive: a note is short by design.
    const notes = Array.isArray(payload.comments) ? payload.comments.slice(0, 500).map(item => ({
      index: Number(item?.index),
      page: Number(item?.page) || 0,
      language: item?.language === 'chinese' ? 'chinese' : 'english',
      quote: typeof item?.quote === 'string' ? item.quote.slice(0, 4000) : '',
      body: typeof item?.body === 'string' ? item.body.slice(0, 8000) : '',
      orphaned: !!item?.orphaned,
    })).filter(item => Number.isFinite(item.index) && item.body.trim()) : [];
    const record = await notion.publish({
      folder: store.folder(id),
      ...(documents ? { documents } : { markdown: payload.markdown }),
      comments: notes,
      language: payload.language === 'chinese' ? 'chinese' : 'english',
      pageUrl: payload.pageUrl,
      mode: payload.mode === 'subpage' ? 'subpage' : 'append',
      title: payload.title || doc.title,
      stripTitle: payload.stripTitle !== false,
      existing: doc.notionPublishes || [],
      onProgress: value => window?.webContents.send('reader:notionProgress', { ...value, runId }),
    });
    // A duplicate publish already exists on the page; do not record it twice.
    if (!record.duplicate) {
      await store.update(id, latest => ({ doc: { ...latest, notionPublishes: [record, ...(latest.notionPublishes || [])].slice(0, 20) } }));
    }
    return record;
  });
  handle('deleteNotionPublish', async (id, publishId) => {
    const doc = await store.read(id);
    const record = (doc.notionPublishes || []).find(item => item.id === publishId);
    if (!record) throw new Error('找不到该发布记录');
    await notion.remove(record);
    await store.update(id, latest => ({ doc: { ...latest, notionPublishes: (latest.notionPublishes || []).filter(item => item.id !== publishId) } }));
    return true;
  });
  handle('exportPdf', async (id, payload) => {
    const doc = await store.read(id);
    if (typeof payload?.html !== 'string' || payload.html.length > 40_000_000) throw new Error('导出内容无效');
    return require('./pdf-export.cjs').exportPdf({
      parent: window,
      folder: store.folder(id),
      docId: id,
      title: typeof payload.title === 'string' ? payload.title : doc.title,
      html: payload.html
    });
  });
  handle('exportMarkdown', async (id, payload) => {
    const doc = await store.read(id);
    if (typeof payload.markdown !== 'string' || payload.markdown.length > 40_000_000) throw new Error('导出内容无效');
    const choice = await dialog.showOpenDialog(window, { title: '选择导出位置（自动创建文档文件夹）', properties: ['openDirectory', 'createDirectory'] });
    if (choice.canceled) return null;
    const safeName = doc.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0,80) || 'document';
    const dest = path.join(choice.filePaths[0], `${safeName}-${Date.now()}`);
    await fs.mkdir(dest, { recursive: true });
    const markdown = payload.markdown.replace(new RegExp(`reader://document/${id}/`, 'g'), '');
    // Export only pictures used in the Markdown. Original pages remain in PDF.
    const assets = new Set([...markdown.matchAll(/!?\[[^\]]*\]\((assets\/[^\s)]+)(?:\s+"[^"]*")?\)/g)].map(match => match[1]));
    for (const relative of assets) {
      const source = resolveInside(store.folder(id), relative);
      const target = resolveInside(dest, relative);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.copyFile(source, target);
    }
    await fs.writeFile(path.join(dest, `${safeName}.md`), markdown, 'utf8');
    if (doc.sourceFile) await fs.copyFile(path.join(store.folder(id), doc.sourceFile), path.join(dest, path.extname(doc.sourceFile).toLowerCase() === '.html' ? 'original.html' : 'original.pdf'));
    await fs.writeFile(path.join(dest, 'auxiliary.json'), JSON.stringify(doc.auxiliary || [], null, 2), 'utf8');
    await fs.writeFile(path.join(dest, 'annotations.json'), JSON.stringify(doc.comments || [], null, 2), 'utf8');
    await fs.writeFile(path.join(dest,'conversation.json'),JSON.stringify(doc.chat||[],null,2),'utf8');
    await fs.writeFile(path.join(dest, 'quality.json'), JSON.stringify({ engine: doc.engine, aiOrganization: doc.aiOrganization, translation: doc.translation, quality: '待核对', preflightAudit:doc.preflightAudit, visualAudit:doc.visualAudit, readingAudit: doc.readingAudit, readingVersion: doc.readingVersion, tableVersion: doc.tableVersion, tableRepair: doc.tableRepair ? { at: doc.tableRepair.at, repaired: doc.tableRepair.repaired, retainedForReview: doc.tableRepair.retainedForReview } : undefined, warnings: doc.warnings }, null, 2), 'utf8');
    shell.showItemInFolder(path.join(dest, `${safeName}.md`));
    return dest;
  });
  // Copying is a transport step like exporting: the renderer hands over exactly
  // the Markdown it would export, and this only turns local assets into data
  // URIs so a paste into Word, Mail or WeChat keeps the pictures instead of
  // showing broken "assets/..." paths. Nothing here touches the document.
  handle('copyContent', async (id, payload = {}) => {
    const doc = await store.read(id);
    const markdown = typeof payload.markdown === 'string' ? payload.markdown : '';
    if (!markdown.trim()) throw new Error('当前没有可复制的内容。');
    if (markdown.length > 8_000_000) throw new Error('内容超过 800 万字符，请改用「导出」保存为 Markdown。');
    // The editor keeps a reader:// prefix on image sources; it must not leak
    // into the clipboard, where plain relative paths are the portable form.
    const prefix = new RegExp(`reader://document/${id}/`, 'g');
    const text = markdown.replace(prefix, '');
    let html = typeof payload.html === 'string' ? payload.html.replace(prefix, '') : '';
    let images = 0, skipped = 0, bytes = 0;
    const limit = 24 * 1024 * 1024;
    if (payload.withImages !== false && html) {
      const sources = [...new Set([...html.matchAll(/src="(assets\/[^"]+)"/g)].map(match => match[1]))];
      for (const relative of sources) {
        try {
          const content = await fs.readFile(resolveInside(store.folder(id), relative));
          // An oversized clipboard makes every paste sluggish; report the drop
          // instead of silently pasting a picture-less document.
          if (bytes + content.length > limit) { skipped++; continue; }
          bytes += content.length;
          const mime = /\.png$/i.test(relative) ? 'image/png'
            : /\.jpe?g$/i.test(relative) ? 'image/jpeg'
              : /\.gif$/i.test(relative) ? 'image/gif'
                : /\.webp$/i.test(relative) ? 'image/webp' : 'application/octet-stream';
          html = html.split(`src="${relative}"`).join(`src="data:${mime};base64,${content.toString('base64')}"`);
          images++;
        } catch { skipped++; }
      }
    }
    if (html) clipboard.write({ text, html });
    else clipboard.writeText(text);
    return { characters: text.length, images, skipped, bytes };
  });
  handle('backup', id => exclusive(async () => {
    const doc = await store.read(id);
    const choice = await dialog.showSaveDialog(window, { title: '备份完整文档', defaultPath: `${doc.title.replace(/[<>:"/\\|?*]/g, '_')}.reader.zip`, filters: [{ name: '拾页备份包', extensions: ['zip'] }] });
    if (choice.canceled) return null;
    return call('backup', { root: store.folder(id), target: choice.filePath });
  }));
  handle('restoreBackup', () => exclusive(async () => {
    const choice = await dialog.showOpenDialog(window, { title: '恢复文档备份', properties: ['openFile'], filters: [{ name: '拾页备份包', extensions: ['zip'] }] });
    if (choice.canceled) return null;
    const id = crypto.randomUUID();
    const folder = store.folder(id);
    await call('restore', { source: choice.filePaths[0], output: folder });
    const doc = JSON.parse(await fs.readFile(path.join(folder, 'document.json'), 'utf8'));
    doc.id = id;
    doc.title += '（恢复）';
    rewriteImages(doc.english, id);
    rewriteImages(doc.chinese, id);
    return hydrate(await writeDocument(doc));
  }));
  handle('versions', id => store.versions(id));
  handle('restoreVersion', async (id, version) => {
    const restored = await store.restoreVersion(id, version);
    // Histories inside imported backups may still refer to their original document ID.
    rewriteImages(restored.english, id);
    rewriteImages(restored.chinese, id);
    return hydrate(await writeDocument(restored));
  });
  handle('revealData', () => shell.openPath(store.root));
  // No argument reads the folder list; an action creates, renames, deletes or assigns.
  handle('libraryFolders', value => value ? folders.apply(value) : folders.read());
  // Focus reading keeps the native title bar, so the window is maximised rather
  // than put into full screen (which would hide minimise/close).
  handle('windowMaximized', value => {
    if (!window) return false;
    if (value === undefined || value === null) return window.isMaximized();
    if (value) window.maximize(); else window.unmaximize();
    return window.isMaximized();
  });
}

// The single-instance lock must use the selected library, including isolated
// QA libraries, before it is acquired. Otherwise an unrelated running reader
// can absorb this window's launch.
const exeFolder = path.dirname(app.getPath('exe'));
const legacyData = path.resolve(exeFolder, '..', '..', 'win-unpacked', 'data');
const legacyExists = fsSync.existsSync(path.join(legacyData, 'documents'));
const dataRoot = process.env.READER_DATA_DIR || (app.isPackaged ? (legacyExists ? legacyData : path.join(exeFolder, 'data')) : path.join(ROOT, 'data'));
fsSync.mkdirSync(path.join(dataRoot, 'application'), { recursive: true });
app.setPath('userData', path.join(dataRoot, 'application'));

// Electron treats the first non-switch argument as the application entry point
// and tries to execute it, so a PDF path or a shiyue:// link can never travel
// on the command line: passing one aborts the launch with a SyntaxError before
// this file even runs. The launcher hands the target over in the environment
// instead, and whoever starts second drops it in this request file for the
// running reader to pick up.
const requestFile = path.join(dataRoot, 'application', 'external-request.json');
function writeExternalRequest(target) {
  const temp = requestFile + '.tmp';
  try {
    fsSync.mkdirSync(path.dirname(requestFile), { recursive: true });
    fsSync.writeFileSync(temp, JSON.stringify({ target, at: Date.now() }), 'utf8');
    fsSync.renameSync(temp, requestFile);
  } catch { /* a failed hand-off must not block the window from opening */ }
}
async function consumeExternalRequest() {
  let raw;
  try { raw = await fs.readFile(requestFile, 'utf8'); } catch { return null; }
  await fs.rm(requestFile, { force: true }).catch(() => {});
  try {
    const value = JSON.parse(raw);
    return value && value.target ? String(value.target) : null;
  } catch { return null; }
}

// A dashboard link arrives as shiyue://open?url=..., which Windows hands to the
// launcher script. The scheme is registered against that script rather than the
// executable so the target never becomes a command-line argument.
function registerProtocol() {
  if (!app.isPackaged || process.platform !== 'win32') return;
  const script = path.resolve(exeFolder, '..', '..', '..', '启动拾页.cmd');
  if (!fsSync.existsSync(script)) return;
  const run = args => {
    try { spawnSync('reg.exe', args, { windowsHide: true }); } catch { /* registration is best effort */ }
  };
  const key = `HKCU\\Software\\Classes\\${EXTERNAL_SCHEME}`;
  run(['add', key, '/ve', '/t', 'REG_SZ', '/d', 'URL:拾页报告链接', '/f']);
  run(['add', key, '/v', 'URL Protocol', '/t', 'REG_SZ', '/d', '', '/f']);
  run(['add', `${key}\\shell\\open\\command`, '/ve', '/t', 'REG_SZ', '/d', `cmd /c ""${script}" "%1""`, '/f']);
}

// Downloads must not go through net.fetch: the window's webRequest rule only
// allows file:/reader:/data:, so a Chromium-level request for an https PDF is
// cancelled with ERR_BLOCKED_BY_CLIENT. Node's own client sidesteps that rule
// without loosening what the renderer is allowed to reach.
function downloadPdf(url, dest) {
  const client = url.toLowerCase().startsWith('https:') ? https : http;
  return new Promise((resolve, reject) => {
    const request = client.get(url, { headers: { 'User-Agent': 'LocalReader/1.0' } }, response => {
      if (response.statusCode !== 200 && response.statusCode !== 206) {
        response.resume();
        reject(new Error(`下载原文失败：HTTP ${response.statusCode}`));
        return;
      }
      const temp = dest + '.part';
      pipeline(response, fsSync.createWriteStream(temp)).then(() => {
        // A few platform entries are failed crawls served as an HTML 404 page,
        // so the header is verified before anything reaches the PDF parser.
        const head = Buffer.alloc(5);
        const fd = fsSync.openSync(temp, 'r');
        try { fsSync.readSync(fd, head, 0, 5, 0); } finally { fsSync.closeSync(fd); }
        if (head.toString('latin1') !== '%PDF-') {
          fsSync.rmSync(temp, { force: true });
          reject(new Error('该链接返回的不是 PDF 文件（可能是平台抓取失败的空条目），请在浏览器中打开确认。'));
          return;
        }
        try { fsSync.renameSync(temp, dest); resolve(); } catch (error) { reject(error); }
      }).catch(reject);
    });
    request.on('error', reject);
    request.setTimeout(120000, () => request.destroy(new Error('下载原文超时，请稍后重试。')));
  });
}

// Written before the single-instance lock: a launch that loses the lock still
// has to hand its request over, otherwise the second click would do nothing.
const envTarget = String(process.env.READER_OPEN || '').trim();
if (envTarget) writeExternalRequest(envTarget);

// Downloading happens in the main process: the report link is a plain HTTPS
// PDF, and the reader already owns the folder it imports from.
async function deliverExternal(target) {
  if (!target) return;
  try {
    if (!target.file && target.url && !isPdfUrl(target.url)) {
      // 网页链接：走正文提取，和界面上「从网址导入」是同一套 web-import。
      // 以前这里一律当 PDF 下载，HTML 存成 .pdf 之后解析失败，外部调用方
      // 只会看到「已投递」，界面上没有任何反应。
      const doc = await importWebExternal(target.url);
      pendingExternal = { id: doc.id, title: doc.title };
    } else {
      let file = target.file;
      if (!file && target.url) {
        const inbox = path.join(dataRoot, 'inbox');
        await fs.mkdir(inbox, { recursive: true });
        let raw = '';
        try { raw = new URL(target.url).pathname.split('/').pop() || ''; } catch { raw = ''; }
        const name = /\.pdf$/i.test(raw) ? raw.replace(/[^A-Za-z0-9._-]/g, '_') : `external-${Date.now()}.pdf`;
        const dest = path.join(inbox, name);
        await downloadPdf(target.url, dest);
        file = dest;
      }
      if (!file) throw new Error('未提供可打开的文件。');
      const sha256 = await fileSha256(file);
      const existing = (await store.list()).find(doc => String(doc.sourceSha256 || '').toLowerCase() === sha256);
      pendingExternal = existing ? { id: existing.id, title: existing.title } : { path: file };
    }
  } catch (error) {
    pendingExternal = { error: error.message };
  }
  window?.webContents.send('reader:externalOpen');
}

function isPdfUrl(value) {
  try { return /\.pdf$/i.test(new URL(value).pathname); } catch { return false; }
}

// 把一篇网页正文抓进书库。与 importUrl 的区别只有「没有任务上下文」：
// 那一步靠 tasks.current() 取取消信号和进度回调，外部投递没有任务，就不传。
// 失败时整个 folder 删掉，不留半成品。
async function importWebExternal(url) {
  const id = crypto.randomUUID();
  const folder = store.folder(id);
  await fs.mkdir(folder, { recursive: true });
  let committed = false;
  try {
    const page = await require('./web-import.cjs').convert(url, {
      folder,
      signal: new AbortController().signal,
    });
    await fs.writeFile(path.join(folder, 'original.html'), page.html, 'utf8');
    const sha256 = crypto.createHash('sha256').update(page.html).digest('hex');
    const existing = (await store.list()).find(doc => String(doc.sourceSha256 || '').toLowerCase() === sha256);
    if (existing) {
      committed = true;
      await fs.rm(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }).catch(() => {});
      return { id: existing.id, title: existing.title };
    }
    const doc = await writeDocument({
      id, title: page.title, createdAt: new Date().toISOString(),
      markdown: page.markdown, pages: [], warnings: page.warnings, stats: page.stats,
      comments: [], notes: '', readingPage: 1, english: null, chinese: null,
      engine: '网页正文提取', sourceType: 'web', webUrl: page.webUrl,
      // 与 importUrl 用同一个指纹位，同一篇重复导入会被查重挡住。
      sourceSha256: sha256,
    });
    committed = true;
    return { id: doc.id, title: doc.title };
  } finally {
    if (!committed) {
      await fs.rm(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }).catch(() => {});
    }
  }
}

// A custom scheme cannot be handed to the system from inside an app's embedded
// webview: the click just navigates the panel to a blank page. A loopback port
// gives the dashboard a second path that any browser honours. Each request is
// answered with a 1x1 GIF, so the page can tell "delivered" from "reader is not
// running" and only fall back to the protocol in the second case.
const BRIDGE_PORT = 7799;
const BRIDGE_PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
function startBridge() {
  const server = http.createServer((request, response) => {
    response.writeHead(200, {
      'Content-Type': 'image/gif',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Private-Network': 'true',
      'Cache-Control': 'no-store, max-age=0',
    });
    response.end(BRIDGE_PIXEL);
    let url;
    try { url = new URL(request.url, 'http://127.0.0.1'); } catch { return; }
    if (url.pathname !== '/open') return;
    const packed = url.searchParams.get('u');
    if (!packed) return;
    let target = '';
    try { target = Buffer.from(packed.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch { return; }
    // Any page on this machine can reach a loopback port, so only the report
    // host the dashboard links to is accepted; everything else is ignored.
    if (!/^https:\/\/pdfs\.wisburg\.com\//i.test(target)) return;
    void deliverExternal({ url: target });
  });
  server.on('error', () => { /* port taken or blocked; the scheme path still works */ });
  server.listen(BRIDGE_PORT, '127.0.0.1');
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (window) { window.restore(); window.focus(); }
  });
  app.whenReady().then(async () => {
    store = new Store(dataRoot);
    headerTemplates = new HeaderTemplates(dataRoot);
    folders = new LibraryFolders(path.join(dataRoot, 'application'));
    libraryMeta = new LibraryMeta(path.join(dataRoot, 'application'));
    ai = new AiService(path.join(dataRoot, 'application'), safeStorage);
    ai.taskSignal = () => tasks.current()?.controller.signal;
    notion = new NotionService(path.join(dataRoot, 'application'), safeStorage);
    await store.init();
    // Only the packaged build can own a protocol; in development the handler
    // would point at electron.exe instead of the reader.
    if (app.isPackaged) registerProtocol();
    startBridge();
    protocol.handle('reader', async request => {
      try {
        const url = new URL(request.url);
        if (url.hostname !== 'document') throw new Error('Invalid host');
        const parts = decodeURIComponent(url.pathname).split('/').filter(Boolean);
        const id = safeId(parts.shift());
        const file = resolveInside(store.folder(id), parts.join('/'));
        const rel = path.relative(store.folder(id), file).replaceAll('\\', '/');
        if (!(rel.startsWith('assets/') && /\.(png|jpe?g|webp|gif)$/i.test(file)) && rel !== 'original.pdf') throw new Error('Unsupported resource');
        return net.fetch(pathToFileURL(file).href);
      } catch { return new Response('Not found', { status: 404 }); }
    });
    const appIcon = (() => {
      const icoPath = path.join(ROOT, 'assets', 'icon.ico');
      const pngPath = path.join(ROOT, 'assets', 'icon.png');
      if (!app.isPackaged && fsSync.existsSync(icoPath)) return icoPath;
      if (fsSync.existsSync(pngPath)) {
        const img = nativeImage.createFromPath(pngPath);
        if (!img.isEmpty()) return img;
      }
      return undefined;
    })();
    window = new BrowserWindow({ width: 1440, height: 960, minWidth: 1000, minHeight: 700, title: '拾页 · 本地阅读器', icon: appIcon, backgroundColor: '#f8f7f3', autoHideMenuBar: true,
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false } });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      const allowed = /^(file:|reader:|data:|devtools:)/.test(details.url) || (!app.isPackaged && details.url.startsWith('http://127.0.0.1:5173'));
      callback({ cancel: !allowed });
    });
    await configure();
    window.on('close', event => {
      if (allowClose) return;
      event.preventDefault();
      // Ask the renderer to finish its actual pending save before closing.
      window.webContents.executeJavaScript('window.readerFlush ? window.readerFlush() : Promise.resolve()').then(() => {
        allowClose = true; window.close();
      }).catch(error => dialog.showErrorBox('尚未保存', `保存失败，窗口将保持打开。\n${error.message}`));
    });
    if (process.env.READER_DEV_URL) await window.loadURL(process.env.READER_DEV_URL);
    else await window.loadFile(path.join(ROOT, 'dist', 'index.html'));
    // Any hand-off that arrived before this window existed is consumed here;
    // later ones are picked up by the watcher below.
    void consumeExternalRequest().then(target => { if (target) void deliverExternal(parseLaunchTarget([target])); });
    try {
      fsSync.watch(path.dirname(requestFile), (_event, name) => {
        if (name && name !== 'external-request.json') return;
        void consumeExternalRequest().then(target => { if (target) void deliverExternal(parseLaunchTarget([target])); });
      });
    } catch { /* a missing folder only costs the live hand-off, not the launch one */ }
  }).catch(error => { dialog.showErrorBox('启动失败', error.message); app.quit(); });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { if (allowClose || !window) { tasks.cancel(tasks.active?.token); child?.kill(); ai?.cancel(); } });
}
