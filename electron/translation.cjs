const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { policyPrompt, policyKey, validationRecord } = require('./format-policy.cjs');
const { renameWithRetry } = require('./atomic-file.cjs');
const { semanticTranslationPrompt } = require('./quantity-semantics.cjs');
const { buildLocations } = require('./translation-locations.cjs');
const { normalizeEntry, finishPlainFallbacks } = require('./translation-format.cjs');

// Translation owns text only. PDF structure repair is a separate, explicit task.
function prepareTranslation(content) {
  const result = structuredClone(content);
  function clean(node) {
    if (node.marks) node.marks = node.marks.filter(mark => mark.type !== 'annotation');
    (node.content || []).forEach(clean);
    if (!node.content) return;
    const merged = [];
    for (const child of node.content) {
      const last = merged.at(-1);
      if (child.type === 'text' && last?.type === 'text' && JSON.stringify(child.marks || []) === JSON.stringify(last.marks || [])) last.text += child.text;
      else merged.push(child);
    }
    node.content = merged;
  }
  clean(result);
  return result;
}
// Transport-only compression: keep canonical items for validation and existing
// cache identities. Equality is exact; whitespace and additional context matter.
function translationPayload(items) {
  return items.map(item => {
    if (item.fullText !== item.spans.join('')) return item;
    const { fullText, ...compact } = item;
    return compact;
  });
}
const PAYLOAD_INSTRUCTIONS = '\nInput encoding: fullText is optional. When absent, concatenate all spans in that item in order, without inserting separators, to obtain the complete paragraph context. When present, fullText supplies additional context. In both cases translate only the supplied spans, preserving their count and order; never output context twice.';
function normalizeInlineWraps(text) {
  if (typeof text !== 'string' || /\n\s*\n|[\r\n]\s*(?:#{1,6}\s|[-*+]\s|>\s|\d+[.)]\s)/.test(text)) return text;
  return text.replace(/([^\r\n\u2028\u2029]*)[\r\n\u2028\u2029]+(?=([^\r\n\u2028\u2029]*))/g, (_, left, right) => left +
    ((/[\u3400-\u9fff]$/.test(left) && /^[\u3400-\u9fff]/.test(right)) || /\s$/.test(left) || /^\s/.test(right) ? '' : ' '));
}
// Bounded-concurrency helper for local reads. Results keep their input order so
// recovery and validation still see a deterministic sequence.
async function pool(values, limit, work) {
  const result = new Array(values.length);
  let cursor = 0;
  const run = async () => { for (;;) { const index = cursor++; if (index >= values.length) return; result[index] = [values[index], await work(values[index])]; } };
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, run));
  return result;
}

// Items per request. Each request repeats the whole system contract and pays a
// fixed amount of batch-level bookkeeping, so residual batches are pure waste:
// the old two-pass split (character budget, then a hard 32-item cut) produced
// 15 small batches out of 22 on an 11-page report. One pass now packs items
// until either the output-aware character budget or this cap is reached.
// Measured on real reports: translation items are small (median 50-75 chars),
// so the item cap is what bounds a request, not the character budget.
const SPANS_PER_BATCH = 64;
// The character budget scales with the user's output limit: maxTokens is an
// output ceiling, and Chinese output runs roughly 0.6x the English input
// length, so a request whose payload approaches maxTokens characters would risk
// truncation. 0.8x with a 26k ceiling keeps every batch well inside the limit
// while removing the 6000-character floor that forced small requests.
function batchBudget(maxTokens) {
  const limit = Number.isFinite(maxTokens) ? maxTokens : 8192;
  return Math.max(1800, Math.min(26000, Math.round(limit * 0.8)));
}
// The item cap also follows the output ceiling: a request needs roughly 380
// output tokens per item (translation plus the model's own bookkeeping), so a
// small output limit must not be handed 64 items and truncate.
function batchItemCap(maxTokens) {
  const limit = Number.isFinite(maxTokens) ? maxTokens : 8192;
  return Math.max(8, Math.min(SPANS_PER_BATCH, Math.floor(limit / 384)));
}
// Requests in flight. Wall clock is (sum of request latency) / concurrency and a
// single request is dominated by generation time, so this is the main time
// lever. Four keeps the aggregate token rate moderate; the no-automatic-retry
// contract (v0.5.9) means a provider rejection pauses the run instead of
// silently replaying, and every finished batch is already cached.
const BATCH_CONCURRENCY = 4;
// Legacy transport: batch-only caches from v0.5.x were keyed on these exact
// boundaries, so migration must reproduce them unchanged.
function legacyTranslationBatches(items, maxTokens, batches) {
  return batches(items, Math.max(1800, Math.min(6000, maxTokens))).flatMap(batch => {
    const parts = []; for (let i = 0; i < batch.length; i += 32) parts.push(batch.slice(i, i + 32)); return parts;
  });
}
function translationBatches(items, maxTokens, batches, compact = true) {
  // Bound both text volume and id/span bookkeeping. A single item above the
  // service's per-item ceiling must fail loudly instead of being sent truncated.
  const sources = new Map(items.map(item => [item.id, item]));
  if (!compact) return legacyTranslationBatches(items, maxTokens, batches).map(batch => batch.map(item => sources.get(item.id)));
  const limit = batchBudget(maxTokens), cap = batchItemCap(maxTokens), packed = [];
  let current = [], size = 0;
  for (const item of translationPayload(items)) {
    const bytes = JSON.stringify(item).length;
    if (bytes > 24000) throw new Error('单个段落或表格过长，请先拆分该内容再使用 AI。');
    if (current.length && (current.length >= cap || size + bytes > limit)) { packed.push(current); current = []; size = 0; }
    current.push(item); size += bytes;
  }
  if (current.length) packed.push(current);
  return packed.map(batch => batch.map(item => sources.get(item.id)));
}
async function translateDocument(service, config, key, signal, content, progress, helpers, options = {}) {
  const { translationItems, applyTranslation, batches, generationKey, TRANSLATE_PROMPT, requestOptions } = helpers;
  const result = prepareTranslation(content), { items, refs, cacheContexts } = translationItems(result);
  const structure = value => JSON.stringify(value, (key, item) => key === 'text' ? undefined : item);
  const originalStructure = structure(result);
  const selected = options.selectedIds ? new Set(options.selectedIds) : null;
  if (selected && [...selected].some(id => !items.some(item => item.id === id))) throw Error('所选翻译片段不存在。');
  const eligible = item => !selected || selected.has(item.id);
  const chunks = translationBatches(items.filter(eligible), config.maxTokens, batches);
  const system = policyPrompt(config, TRANSLATE_PROMPT, 'translation');
  const sourceHash = createHash('sha256').update(JSON.stringify(content)).digest('hex');
  const cacheDir = path.join(path.dirname(service.file), 'translation-cache');
  const candidateDir = path.join(path.dirname(service.file), 'translation-candidates');
  const runDir = path.join(path.dirname(service.file), 'translation-runs');
  await fs.mkdir(cacheDir, { recursive: true }); await fs.mkdir(runDir, { recursive: true });
  await fs.mkdir(candidateDir, { recursive: true });
  const runId = randomUUID(), diagnosticFile = path.join(runDir, runId + '.json');
  const manual = new Set();
  const valid = new Map(), unresolved = new Map(), itemWarnings = new Map(), diagnostics = [], outputWarnings = [], candidates = new Map();
  const startedAt = Date.now(), timing = { cacheMs: 0, requestMs: 0 }, requestRecords = [], failureCounts = {};
  const usage = { prompt_tokens: 0, completion_tokens: 0 };
  let model = config.model, requests = 0, corrections = 0, cachedSegments = 0, cachedBatches = 0, recoveredSegments = 0, localRepairs = 0, stopped, diagnosticWarning, droppedFailureDetails = 0;
  const report = label => { if (!signal.aborted) progress({ label, current: valid.size + unresolved.size, total: items.length, remote: true }); };
  const cachePath = batch => path.join(cacheDir, createHash('sha256').update(JSON.stringify([generationKey(config), system, batch])).digest('hex') + '.json');
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const { formatInstructions, ...translationPolicy } = policyKey(config);
  const { reasoningEffort, maxTokens } = requestOptions(config);
  // Thinking mode changes model behaviour, so a non-default mode belongs to the
  // cache identity. The default ("follow") keeps every existing key valid.
  const thinkingMode = config.translationThinking === 'off' ? 'off' : 'follow';
  const scope = [config.baseUrl, config.model, reasoningEffort, maxTokens, translationPolicy, system,
    ...(thinkingMode === 'off' ? ['translation-thinking-off'] : [])];
  const identities = new Map(items.map(({ id, page, ...source }, index) => [id,
    digest([2, scope, source, cacheContexts[index]])]));
  const stablePath = item => path.join(cacheDir, 'v2-' + identities.get(item.id) + '.json');
  const candidatePath = item => path.join(candidateDir, 'v2-' + identities.get(item.id) + '.json');
  // A sequence in the temp name matters once batches run concurrently: two
  // writers on one cache file would otherwise share a temp path, and the loser
  // of the race renames a file the winner already moved away.
  let writeSequence = 0;
  const atomicWrite = async (file, value) => { const temp = file + '.' + runId + '.' + (++writeSequence) + '.tmp'; await fs.writeFile(temp, JSON.stringify(value), 'utf8'); await renameWithRetry(temp, file); };
  const pending = () => items.filter(item => eligible(item) && !valid.has(item.id) && !unresolved.has(item.id)).map(({ id, page }) => ({ id, page }));
  // Serialised: concurrent batches share one diagnostic file, and the rename
  // would otherwise race between two writers.
  let journalLock = Promise.resolve();
  const journal = async status => {
    const write = async () => {
      try { await atomicWrite(diagnosticFile, { version: 3, runId, sourceHash, at: new Date().toISOString(), status, model, baseUrl: config.baseUrl, parameters: requestOptions(config), validation: validationRecord(config), total: items.length, translated: valid.size - manual.size, manual: manual.size, processed: valid.size + unresolved.size, requests, corrections, cachedSegments, recoveredSegments, usage, timing: { ...timing, elapsedMs: Date.now() - startedAt }, requestRecords, failureCounts, droppedFailureDetails, unresolved: [...unresolved.values()], pending: pending(), stopReason: stopped?.message, failures: diagnostics }); diagnosticWarning = undefined; }
      catch (error) { diagnosticWarning = `本地诊断记录未能保存（${error.code || '写入失败'}），译文校验及正文保存继续进行。`; }
    };
    journalLock = journalLock.then(write, write);
    return journalLock;
  };
  const remember = (batch, response, error, stage) => {
    // Keep local evidence, never headers, credentials or reasoning text.
    failureCounts[stage] = (failureCounts[stage] || 0) + 1;
    if (diagnostics.length < 100) diagnostics.push({ stage, ids: batch.map(i => i.id), pages: batch.map(i => i.page), source: batch.map(i => i.spans), output: response?.value?.items, reason: error.message, checks: error.failures, category: error.category });
    else droppedFailureDetails++;
  };
  const rememberCandidate = async (item, entry) => {
    if (!entry || entry.id !== item.id || !Array.isArray(entry.spans) || !entry.spans.length || entry.spans.some(s => typeof s !== 'string' || s.length > 60000)) return;
    const versions = candidates.get(item.id) || [];
    if (!versions.some(spans => JSON.stringify(spans) === JSON.stringify(entry.spans))) versions.push(entry.spans);
    candidates.set(item.id, versions.slice(-2));
    try { await atomicWrite(candidatePath(item), { version: 2, identity: identities.get(item.id), candidates: versions.slice(-2) }); }
    catch { /* Optional rejected drafts must never interrupt good translations. */ }
  };
  const saveCache = async (batch, response) => {
    // No abort check inside the loop: these spans already passed validation, and
    // dropping them mid-write would lose finished work the user paid for. The
    // run still stops at the next batch boundary.
    for (let i = 0; i < batch.length; i++) {
      const item = batch[i];
      await atomicWrite(stablePath(item), { version: 2, identity: identities.get(item.id), spans: response.value.items[i].spans, plainFallback: response.value.items[i].plainFallback === true, model: response.model });
    }
  };
  const readStable = async item => {
    try {
      const cached = JSON.parse(await fs.readFile(stablePath(item), 'utf8'));
      if (!cached || cached.version !== 2 || cached.identity !== identities.get(item.id)) return null;
      return { value: { items: [{ id: item.id, spans: cached.spans, plainFallback: cached.plainFallback === true }] }, model: cached.model };
    } catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; }
  };
  const readCache = async batch => {
    try { return JSON.parse(await fs.readFile(cachePath(batch), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; }
  };
  const applyOne = (item, translated) => {
    if (Array.isArray(translated?.spans)) {
      const normalized = translated.spans.map(normalizeInlineWraps);
      if (JSON.stringify(normalized) !== JSON.stringify(translated.spans)) { translated.spans = normalized; localRepairs++; }
    }
    const warnings = applyTranslation([item], { items: [translated] }, refs, items, config);
    if (translated.localRepair) localRepairs++;
    valid.set(item.id, translated); itemWarnings.set(item.id, warnings); unresolved.delete(item.id);
  };
  const restore = async (batch, cached, migrate = false) => {
    const returned = cached?.value?.items;
    if (!Array.isArray(returned) || returned.length !== batch.length || returned.some((entry, i) => entry?.id !== batch[i].id)) return;
    for (let i = 0; i < batch.length; i++) {
      if (valid.has(batch[i].id) || selected?.has(batch[i].id)) continue;
      try { applyOne(batch[i], returned[i]); model = cached.model || model; }
      catch (error) { if (!error.correctable && !/译文片段不完整/.test(error.message)) throw error; continue; }
      if (migrate) await saveCache([batch[i]], { value: { items: [returned[i]] }, model });
    }
  };
  const request = async (prompt, batch, label) => {
    const started = Date.now();
    const update = () => report(`AI 英译中 · ${label} ${batch.length} 段 · 已等待 ${Math.floor((Date.now() - started) / 1000)} 秒`);
    update(); const timer = setInterval(update, 5000);
    let response;
    // The semantic policy and cache key remain unchanged: this instruction only
    // explains a lossless wire encoding, including explicitly selected retries.
    try { response = await service.request(config, key, signal, semanticTranslationPrompt(prompt) + PAYLOAD_INSTRUCTIONS, translationPayload(batch), true, 'translation-once'); return response; }    catch (error) { response = error; throw error; }
    finally {
      clearInterval(timer); requests += response?.attempts || 1;
      const elapsedMs = Date.now() - started; timing.requestMs += elapsedMs;
      requestRecords.push({ stage: label, ids: batch.map(i => i.id), elapsedMs, attempts: response?.attempts || 1, category: response?.category, usage: response?.usage });
      usage.prompt_tokens += response?.usage?.prompt_tokens || 0;
      usage.completion_tokens += response?.usage?.completion_tokens || 0;
    }
  };
  const acceptResponse = async (batch, response) => {
    const returned = response.value?.items;
    if (!Array.isArray(returned)) {
      const error = new Error('译文编号、顺序或片段数量不完整。'); remember(batch, response, error, 'shape');
      return batch.map(item => ({ item, error }));
    }
    const byId = new Map();
    for (const entry of returned) { const entries = byId.get(entry?.id) || []; entries.push(entry); byId.set(entry?.id, entries); }
    if (returned.some(entry => !batch.some(item => item.id === entry?.id))) {
      outputWarnings.push({ page: batch[0].page, kind: 'translation-extra-output', message: '模型返回了未请求的编号，已忽略；正文仅采用能唯一对应原文的译文。' });
    }
    const failures = [];
    for (let i = 0; i < batch.length; i++) {
      const item = batch[i];
      const entries = byId.get(item.id) || [];
      if (entries.length !== 1) {
        const error = new Error(entries.length ? '译文编号重复，无法唯一对应原文。' : '译文编号缺失。');
        remember([item], null, error, 'shape'); failures.push({ item, error }); continue;
      }
      const entry = entries[0];
      try { applyOne(item, entry); }
      catch (error) {
        if (!error.correctable && !/译文片段不完整/.test(error.message)) throw error;
        remember([item], { value: { items: [entry] } }, error, 'validation'); await rememberCandidate(item, entry); failures.push({ item, error }); continue;
      }
      model = response.model || model;
      await saveCache([item], { value: { items: [entry] }, model });
    }
    return failures;
  };
  const retain = ({ item, error }) => {
    unresolved.set(item.id, { id: item.id, page: item.page, reason: error.message.replace(/，结果未保存/g, '') });
    // Failed text remains the original source; it is never a successful cache.
    report(`AI 英译中 · 第 ${item.page} 页有待核对片段，继续后续内容`);
  };
  const persistReview = async batch => {
    for (const item of batch) if (unresolved.has(item.id)) {
      await atomicWrite(candidatePath(item), { version: 2, identity: identities.get(item.id), candidates: candidates.get(item.id) || [], reason: unresolved.get(item.id).reason });
    }
  };
  const translateBatch = async batch => {
    if (!batch.length) return;
    signal.throwIfAborted();
    let response;
    try { response = await request(system, batch, '正在翻译'); }
    catch (error) {
      if (signal.aborted || error.category !== 'output') throw error;
      remember(batch, null, error, 'output');
      batch.forEach(item => retain({ item, error }));
      await persistReview(batch);
      return;
    }
    (await acceptResponse(batch, response)).forEach(retain);
    await persistReview(batch);
  };
  try {
    report('AI 英译中 · 检查已有译文与断点');
    // Load all cached work before remote calls, so an early network failure
    // cannot hide successful later pages from an earlier run. Read v0.5.2
    // batch keys too; every restored item is revalidated by current rules.
    // Reads run in a small pool: a 1400-segment report needs 2800 serial file
    // reads on Windows otherwise, which is pure startup latency.
    for (const item of await pool(items, 24, readStable)) { signal.throwIfAborted(); await restore([item[0]], item[1]); }
    // Re-evaluate rejected drafts under current rules before buying another
    // generation. Candidates are never treated as successful cache entries.
    const recover = async (item, spans) => {
      if (valid.has(item.id) || selected?.has(item.id)) return;
      try { applyOne(item, { id: item.id, spans }); }
      catch (error) { if (!error.correctable && !/译文片段不完整/.test(error.message)) throw error; retain({ item, error }); return; }
      recoveredSegments++; await saveCache([item], { value: { items: [valid.get(item.id)] }, model });
    };
    const savedCandidates = await pool(items, 24, async item => {
      if (valid.has(item.id)) return null;
      try { return JSON.parse(await fs.readFile(candidatePath(item), 'utf8')); } catch { return null; }
    });
    for (const [item, saved] of savedCandidates) {
      signal.throwIfAborted(); if (valid.has(item.id)) continue;
      if (saved?.identity !== identities.get(item.id) || !Array.isArray(saved.candidates)) continue;
      candidates.set(item.id, saved.candidates);
      if (saved.reason && !selected?.has(item.id)) retain({ item, error: new Error(saved.reason) });
      for (const spans of [...saved.candidates].reverse()) await recover(item, spans);
    }
    // Pre-v3 runs only have a diagnostic. Recovery requires this document's
    // previous record plus identical source, rules and generation settings.
    const prior = options.recoveryRecord;
    if (prior?.diagnosticFile && prior.validation?.sourceHash === sourceHash && prior.validation?.rulesHash === validationRecord(config).rulesHash && prior.model === config.model && prior.baseUrl === config.baseUrl && JSON.stringify(prior.parameters) === JSON.stringify(requestOptions(config))) {
      const file = path.resolve(prior.diagnosticFile);
      if (path.dirname(file) === path.resolve(runDir)) {
        let run; try { run = JSON.parse(await fs.readFile(file, 'utf8')); } catch { /* Optional evidence. */ }
        if (run?.sourceHash === sourceHash) for (const failure of [...(run.failures || [])].reverse()) {
          signal.throwIfAborted();
          for (let i = 0; i < (failure.output || []).length; i++) {
            const entry = failure.output[i], item = items.find(item => item.id === entry?.id);
            if (item && !valid.has(item.id) && failure.ids?.[i] === item.id && JSON.stringify(failure.source?.[i]) === JSON.stringify(item.spans)) await recover(item, entry.spans);
          }
        }
      }
    }
    // Legacy entries lack semantic context. Require proof that the entire
    // source is unchanged; otherwise an old ordinal key could bypass v2's
    // invalidation after an edit to a heading or neighbouring paragraph.
    let legacyAllowed = options.legacySourceHash === sourceHash;
    if (!legacyAllowed && valid.size < items.length) {
      for (const file of await fs.readdir(runDir)) {
        signal.throwIfAborted(); if (!file.endsWith('.json')) continue;
        try {
          const run = JSON.parse(await fs.readFile(path.join(runDir, file), 'utf8'));
          if (run?.version === 1 && run.sourceHash === sourceHash) { legacyAllowed = true; break; }
        } catch { /* Optional old diagnostics cannot block translation. */ }
      }
    }
    if (legacyAllowed) {
      for (const batch of [...batches(items), ...translationBatches(items, config.maxTokens, batches, false)]) {
        signal.throwIfAborted(); if (batch.some(item => !valid.has(item.id))) await restore(batch, await readCache(batch), true);
      }
      for (const item of items) { signal.throwIfAborted(); if (!valid.has(item.id)) await restore([item], await readCache([item]), true); }
    }
    // Past failures remain pending review; Continue never buys another attempt.
    if (options.recoveryRecord?.validation?.sourceHash === sourceHash) {
      // The document's review queue survives changes to generation settings,
      // even though the per-settings candidate cache then has a different key.
      for (const entry of options.reviewEntries || []) {
        const item = items.find(item => item.id === entry.id);
        if (item && JSON.stringify(entry.source) === JSON.stringify(item.spans) &&
            Array.isArray(entry.draft) && !candidates.get(item.id)?.length) candidates.set(item.id, [entry.draft]);
      }
      for (const entry of options.recoveryRecord.unresolvedSegments || []) {
        const item = items.find(item => item.id === entry.id);
        if (item && !selected?.has(item.id) && !valid.has(item.id)) retain({ item, error: new Error(entry.reason) });
      }
    }
    for (const entry of options.manualEntries || []) {
      const index = items.findIndex(item => item.id === entry.id);
      if (index < 0 || selected?.has(entry.id) || JSON.stringify(entry.source) !== JSON.stringify(items[index].spans)) continue;
      try {
        const normalized = normalizeEntry(items[index], { id: entry.id, spans: entry.draft }, refs[index]);
        refs[index].forEach((node, i) => { node.text = normalized.fallback ? i ? '' : normalized.spans.join('') : normalized.spans[i]; });
        valid.set(entry.id, { id: entry.id, spans: normalized.spans, plainFallback: normalized.fallback });
        unresolved.delete(entry.id); manual.add(entry.id);
        itemWarnings.set(entry.id, [{ page: items[index].page, kind: 'translation-manual-accept', message: '片段 ' + entry.id + ' 沿用人工采纳的译文，未计入自动检查通过。' }]);
      } catch { /* Changed protected formatting must not be guessed. */ }
    }
    cachedSegments = valid.size - manual.size; cachedBatches = chunks.filter(batch => batch.every(item => valid.has(item.id))).length;
    timing.cacheMs = Date.now() - startedAt;
    await journal('running');
    // Several batches in flight. Request latency dominates the wall clock and
    // each batch is validated, cached and applied independently, so a slow batch
    // no longer holds back the next one. A pause stops all of them; a hard error
    // still aborts the run with the work already saved.
    let cursor = 0, failure;
    const worker = async () => {
      for (;;) {
        signal.throwIfAborted();
        if (failure) return;
        const index = cursor++;
        if (index >= chunks.length) return;
        const missing = chunks[index].filter(item => !valid.has(item.id) && !unresolved.has(item.id));
        if (!missing.length) continue;
        report(`AI 英译中 · 批次 ${index + 1}/${chunks.length} · 自动通过 ${valid.size - manual.size}/${items.length} 段 · 人工采纳 ${manual.size} 段`);
        try { await translateBatch(missing); }
        catch (error) {
          failure = error;
          if (signal.aborted || !['network','http'].includes(error.category)) return;
          stopped = error; remember(chunks[index], null, error, 'paused'); await journal('paused'); return;
        }
        await journal('running');
      }
    };
    await Promise.all(Array.from({ length: Math.min(BATCH_CONCURRENCY, chunks.length) }, () => worker()));
    if (failure && failure !== stopped) throw failure;
    signal.throwIfAborted();
  } catch (error) {
    stopped = error; await journal(signal.aborted ? 'cancelled' : 'failed'); throw error;
  }
  const pendingSegments = pending();
  if (structure(result) !== originalStructure) throw new Error('翻译改变了文档结构，已拒绝保存。');
  // Only after the unchanged structural skeleton has passed validation may a
  // successful cosmetic fallback drop empty text slots and visual marks.
  const plainNodes = new Set(items.flatMap((item, index) => valid.get(item.id)?.plainFallback ? refs[index] : []));
  finishPlainFallbacks(result, plainNodes);
  // Hand the rejected drafts to the caller so a person can judge them. Drafts are
  // not validation results: they stay out of the document and out of the cache.
  const sourceOf = new Map(items.map(item => [item.id, item.spans]));
  const unresolvedSegments = [...unresolved.values()].map(entry => ({ ...entry,
    source: sourceOf.get(entry.id) || null, draft: candidates.get(entry.id)?.at(-1) || null }));
  const warnings = [...itemWarnings.values()].flat().concat(outputWarnings);
  for (const item of unresolved.values()) warnings.push({ page: item.page, kind: 'translation-unresolved', message: `片段 ${item.id} 保留英文待核对。${item.reason} 可在核对面板采纳候选或手动重新翻译此段。` });
  if (stopped) warnings.push({ page: pendingSegments[0]?.page || 1, kind: 'translation-paused', message: `翻译已暂停，自动通过 ${valid.size - manual.size}/${items.length} 段 · 人工采纳 ${manual.size} 段，尚有 ${pendingSegments.length} 段未处理。${stopped.message} 恢复后可继续，无需从头翻译。` });
  let status = stopped ? 'paused' : unresolved.size ? 'partial' : warnings.length ? 'passed-with-warnings' : 'passed-automatic-checks';
  await journal(status);
  if (diagnosticWarning) { warnings.push({ page: 1, kind: 'translation-diagnostics', message: diagnosticWarning }); if (status === 'passed-automatic-checks') status = 'passed-with-warnings'; }
  report(stopped ? `翻译已暂停 · 已保存进度 ${valid.size}/${items.length} 段` : `翻译全文处理结束 · 自动通过 ${valid.size - manual.size}/${items.length} 段 · 人工采纳 ${manual.size} 段 · 待核对 ${unresolved.size} 段`);
  return { content: result, warnings, cacheVersion: 2, segments: items.length, translatedSegments: valid.size - manual.size, manualSegments: manual.size, segmentLocations: buildLocations(result, items, refs), selectedResults: selected ? items.filter(eligible).map(item => ({ id: item.id, source: item.spans, translated: valid.get(item.id) || null, warnings: itemWarnings.get(item.id) || [] })) : undefined, unresolvedSegments, pendingSegments, stopReason: stopped?.message, diagnosticFile, requests, cachedBatches, cachedSegments, recoveredSegments, localRepairs, timing: { ...timing, elapsedMs: Date.now() - startedAt }, engine: 'AI · ' + model, at: new Date().toISOString(), model, baseUrl: config.baseUrl, batches: chunks.length, layoutBatches: 0, parameters: requestOptions(config), validation: validationRecord(config, { sourceHash, segments: items.length, spans: items.reduce((n, item) => n + item.spans.length, 0), corrections, warnings: warnings.length, status }), usage };
}
module.exports = { prepareTranslation, translationPayload, translationBatches, translateDocument, normalizeInlineWraps };
