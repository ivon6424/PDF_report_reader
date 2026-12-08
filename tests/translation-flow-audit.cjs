// Local replay of saved provider output. Never opens a network connection or
// changes the user's library. Baseline is extracted from the v0.5.6 package.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const ROOT = path.resolve(__dirname, '..'), DATA = path.join(ROOT, 'release/win-unpacked/data');
const baseline = require('../tmp/translation-baseline-v056/electron/ai.cjs');
const current = require('../electron/ai.cjs');
const { normalizeInlineWraps } = require('../electron/translation.cjs');
const { semanticTranslationPrompt } = require('../electron/quantity-semantics.cjs');
const oldPrompt = require('../tmp/translation-baseline-v056/electron/quantity-semantics.cjs').semanticTranslationPrompt;
const { policyPrompt } = require('../electron/format-policy.cjs');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function replay(api, source, output, normalize = false) {
  const item = { id: output.id, page: 1, spans: source, fullText: source.join('') };
  const refs = [source.map(text => ({ type:'text', text }))];
  const translated = { ...output, spans: output.spans.map(s => normalize ? normalizeInlineWraps(s) : s) };
  try { const warnings = api.applyTranslation([item], { items:[translated] }, refs, [item], { strictValidation: true }); return { accepted:true, warnings }; }
  catch (error) { return { accepted:false, reason:error.message, checks:error.failures }; }
}
(async () => {
  const { encryptedKey, ...savedSettings } = JSON.parse(await fs.readFile(path.join(DATA, 'application/ai-settings.json')));
  const config = { ...current.DEFAULTS, ...savedSettings };
  const results = [];
  for (const name of ['a3dde5d6-c8e1-4910-a5d1-d02debc9a792', '4458a3e0-f1cf-42c0-822f-4820789a6e96']) {
    const run = JSON.parse(await fs.readFile(path.join(DATA, 'application/translation-runs', name + '.json')));
    const entries = [];
    for (const failure of run.failures) for (let i = 0; i < (failure.output || []).length; i++) {
      const source = failure.source?.[i], output = failure.output[i]; if (!source || !Array.isArray(output?.spans)) continue;
      entries.push({ id: output.id, before: replay(baseline, source, output), after: replay(current, source, output, true) });
    }
    results.push({ run: name, totalSegments: run.total, storedUnresolved: run.unresolved.length, recordedFailures: run.failures.length,
      recordedResponses: entries.length, oldAccepted: entries.filter(e => e.before.accepted).length,
      newAccepted: entries.filter(e => e.after.accepted).length, newAcceptedWithReview: entries.filter(e => e.after.accepted && e.after.warnings.length).length,
      scope: 'Saved rejected responses only; includes initial/correction duplicates, is not an all-document error rate or semantic quality score. Old log stops at 100 failures.', entries });
  }
  const verified = JSON.parse(await fs.readFile(path.join(ROOT, 'output/translation-csuite-real-verification.json')));
  const documents = [];
  for (const id of ['83b413a9-193e-4de3-b59e-c95eae75dd8e','0618cb2d-4ad9-431a-925d-88a1bedec141']) {
    const file = path.join(DATA, 'documents', id, 'document.json'), before = await fs.readFile(file), original = JSON.parse(before);
    const isolated = await fs.mkdtemp(path.join(ROOT, 'tmp/flow-audit-'));
    const cacheSource = id.startsWith('0618') ? path.join(verified.isolatedData, 'application/translation-cache') : path.join(DATA, 'application/translation-cache');
    await fs.cp(cacheSource, path.join(isolated, 'translation-cache'), { recursive:true });
    const recoveryRecord = structuredClone(original.translation);
    if (recoveryRecord.diagnosticFile) {
      const dest = path.join(isolated, 'translation-runs', path.basename(recoveryRecord.diagnosticFile));
      await fs.mkdir(path.dirname(dest), { recursive:true }); await fs.copyFile(recoveryRecord.diagnosticFile, dest); recoveryRecord.diagnosticFile = dest;
    }
    const ai = new current.AiService(isolated, {}); let externalAttempts = 0;
    ai.run = action => action(config, 'unused', new AbortController().signal);
    ai.request = async () => { externalAttempts++; throw Object.assign(new Error('External requests disabled in local replay'), { category:'http' }); };
    const value = await ai.translate(original.english, undefined, [], { legacySourceHash: original.translation?.cacheVersion === 2 ? undefined : original.translation?.validation?.sourceHash, recoveryRecord });
    assert.equal(digest(await fs.readFile(file)), digest(before), 'Library must remain unchanged during audit');
    const summary = { id, total:value.segments, translated:value.translatedSegments, recovered:value.recoveredSegments, cache:value.cachedSegments,
      blockedExternalAttempts:externalAttempts, warnings:value.warnings, pending:value.pendingSegments, unresolved:value.unresolvedSegments,
      status:value.validation.status, timing:value.timing, originalUnchanged:true, isolated };
    documents.push(summary);
    await fs.writeFile(path.join(isolated, 'result.json'), JSON.stringify(value));
  }
  const canonical = policyPrompt(config, current.TRANSLATE_PROMPT, 'translation');
  const report = { version: require('../package.json').version, at: new Date().toISOString(), providerRequests:0,
    scope:'Offline replay of stored real provider outputs and production cache, not a live API latency or quality benchmark.',
    settings:current.requestOptions(config), promptCharacters:{ before:oldPrompt(canonical).length, after:semanticTranslationPrompt(canonical).length },
    results, documents };
  await fs.writeFile(path.join(ROOT, 'output/translation-flow-audit.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, results:results.map(({entries,...summary})=>summary) }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
