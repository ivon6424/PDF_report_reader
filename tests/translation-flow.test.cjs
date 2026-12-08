const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), { createHash } = require('node:crypto');
const { AiService, plain, requestOptions } = require('../electron/ai.cjs');
const { textProblems, validationRecord, numericSignature } = require('../electron/format-policy.cjs');
const { normalizeInlineWraps } = require('../electron/translation.cjs');
const secure = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
const p = text => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...texts) => ({ type: 'doc', content: texts.map(p) });
const response = items => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items }) } }], usage: { prompt_tokens: 4, completion_tokens: 8, completion_tokens_details: { reasoning_tokens: 3 } } });
async function setup(handler) {
  const root = await fs.mkdtemp(path.join(__dirname, '../tmp/translation-flow-')), calls = [];
  const ai = new AiService(root, secure, { fetch: async (_, options) => { const body = JSON.parse(options.body), items = JSON.parse(body.messages[1].content); calls.push(items); return handler(items, calls.length); } });
  await ai.save({ enabled: true, provider: 'custom', baseUrl: 'https://example.test', model: 'mock', apiKey: 'fake' });
  return { ai, root, calls };
}

test('both real inflation translations pass without changing words, values or formatting spans', () => {
  for (const f of require('./fixtures/inflation-rejected-translations.json').entries) {
    assert.deepEqual(textProblems(f.source.join(''), f.output.join(''), {}), []);
    assert.ok(textProblems(f.source.join(''), f.output.join('').replace('2026', '2027'), {}).length);
    assert.ok(textProblems(f.source.join(''), f.output.join('').replace('三倍', '四倍'), {}).length);
    assert.ok(textProblems(f.source.join(''), f.output.join('').replace('4%', '5%'), {}).length);
    assert.ok(textProblems(f.source.join(''), f.output.join('').replace('2.9%', '2.8%'), {}).length);
  }
});

test('typed facts allow natural date, time, factor and band expressions, retaining actual differences', () => {
  for (const [s, t] of [
    ['January-April', '1月至4月'], ['Sep. 8', '9月8日'], ['This may reflect progress.', '这可能反映进展。'],
    ['Marked at 4.30pm BST.', '按BST下午4:30计价。'], ['a tripling of tariffs', '关税税率升至三倍'],
    ['a doubling of costs', '成本提高一倍'], ['a doubling of costs', '成本翻倍'],
    ['more than double capacity', '产能提高一倍以上'], ['unemployment in the low 4s', '失业率在4%区间低位'],
    ['100bp+', '100个基点以上'], ['100bp', '1个百分点'], ['10-30bps', '10个基点至30个基点'], ['5.7; 2024; 6.6; 0.9', '5.7，2024，6.6，0.9'],
    ['USD TWI', '美元TWI'], ['USD positions against USD TWI', '美元头寸对比美元TWI']
  ]) assert.deepEqual(textProblems(s, t, {}), [], s);
  for (const [s, t] of [
    ['January-April', '1月至5月'], ['Sep. 8', '9月9日'], ['4.30pm BST', 'BST下午4:31'],
    ['2 January 2024', '2024年2月1日'], ['tripling tariffs', '关税税率升至两倍'],
    ['tripling tariffs', '关税税率增加三倍'], ['more than double capacity', '产能提高一倍'],
    ['unemployment in the low 4s', '失业率在4%区间高位'], ['100bp+', '100基点'],
    ['P&L: 0.34% -0.1%', '盈亏：0.34% 0.1%'], ['EUR/USD 1.05', '美元/欧元1.05']
  ]) assert.ok(textProblems(s, t, {}).some(p => p.severity !== 'review'), s);
});

test('unchanged English prose is unfinished, while names and literal source footnotes remain valid', () => {
  const prose = 'The economy continues to expand at a steady pace, although household spending is beginning to slow.';
  assert.ok(textProblems(prose, prose, {}).some(p => p.kind === 'translation-language'));
  const names = 'Anna Wong Alexandre Tanzi Andrew Sacher Eliza Winger Joshua Danial Dongmiao Zhang';
  assert.deepEqual(textProblems(names, names, {}), []);
  const { inlineViolation } = require('../electron/format-policy.cjs');
  assert.equal(inlineViolation('** 盈亏百分比。', '** P&L in percent.'), null);
  assert.ok(inlineViolation('**新增粗体**', 'Plain source'));
  assert.deepEqual(textProblems('5x return', '5倍回报', {}), []);
  assert.deepEqual(textProblems('a doubling of output', '产出翻了一番', {}), []);
  assert.ok(textProblems('grew 6 times', '增长6倍', {}).every(p => p.severity === 'review'));
});

test('ambiguous evidence yields a review, but cannot excuse a separate wrong value', async () => {
  for (const [s, t] of [['26 Nov 24', '2024年11月26日'], ['the low 4s', '4%区间低位'], ['USD and GBPthe worst', 'USD和GBP最差']]) {
    const problems = textProblems(s, t, {}); assert.ok(problems.length); assert.ok(problems.every(p => p.severity === 'review'));
  }
  assert.ok(textProblems('26 Nov 24; 12%', '2024年11月26日；13%', {}).some(p => p.severity !== 'review'));
  assert.ok(textProblems('26 Nov 24', '2025年11月26日', {}).some(p => p.severity !== 'review'));
  const { ai, calls } = await setup(items => response(items.map(i => ({ id: i.id, spans: ['2024年11月26日'] }))));
  const result = await ai.translate(doc('26 Nov 24'));
  assert.equal(calls.length, 1); assert.equal(result.translatedSegments, 1); assert.equal(result.validation.status, 'passed-with-warnings');
  assert.match(plain(result.content), /2024年/); assert.equal(result.unresolvedSegments.length, 0);
});

test('a reordered numeric bag is not certified as semantically equivalent or retried as a definite error', () => {
  const problems = textProblems('Revenue 12%, costs 3%.', '收入3%，成本12%。', {});
  assert.ok(problems.some(p => p.kind === 'translation-number-order' && p.severity === 'review'));
  assert.ok(textProblems('Revenue 12%, costs 3%.', '成本3%，收入12%。', {}).every(p => p.severity === 'review'));
});

test('reordered valid IDs are aligned locally; missing or duplicate IDs require explicit retry', async () => {
  const { ai, calls } = await setup((items, n) => response(n === 1 ? [
    { id: 't2', spans: ['丙12%'] }, { id: 't0', spans: ['甲12%'] }, { id: 't1', spans: ['乙12%'] }, { id: 't1', spans: ['重复12%'] }
  ] : items.map(i => ({ id: i.id, spans: ['乙12%'] }))));
  const source=doc('A 12%', 'B 12%', 'C 12%');
  const initial=await ai.translate(source);assert.equal(initial.requests,1);assert.equal(initial.unresolvedSegments[0].id,'t1');
  const result = await ai.translate(source,undefined,[],{selectedIds:['t1']});
  assert.deepEqual(calls.map(items => items.map(i => i.id)), [['t0','t1','t2'], ['t1']]);
  assert.equal(plain(result.content), '甲12%乙12%丙12%'); assert.equal(result.unresolvedSegments.length, 0);
});

test('safe inline wraps are normalized locally; paragraph invention and wrong values still fail', async () => {
  assert.equal(normalizeInlineWraps('收入\n增长12%'), '收入增长12%');
  assert.equal(normalizeInlineWraps('USD\n12'), 'USD 12');
  assert.equal(normalizeInlineWraps('第一段\n\n第二段'), '第一段\n\n第二段');
  const { ai, calls } = await setup(items => response(items.map(i => ({ id: i.id, spans: ['收入\n增长12%'] }))));
  const result = await ai.translate(doc('Revenue grew 12%'));
  assert.equal(calls.length, 1); assert.equal(result.localRepairs, 1); assert.equal(result.validation.corrections, 0);
  assert.equal(plain(result.content), '收入增长12%'); assert.equal((await ai.translate(doc('Revenue grew 12%'))).requests, 0);
});

test('manual retry sends only selected source and records timing without resending successful work', async () => {
  const { ai, calls } = await setup((items, n) => response(items.map(i => ({ id: i.id, spans: [n === 1 && i.id === 't0' ? '收入13%' : '收入12%'] }))));
  const source=doc('Revenue 12%', 'Revenue 12%');
  const initial=await ai.translate(source);
  const result = await ai.translate(source,undefined,[],{selectedIds:['t0']});
  assert.deepEqual(calls[1].map(i => i.id), ['t0']); assert.equal(calls[1][0].correction, undefined); assert.deepEqual(initial.unresolvedSegments[0].draft,['收入13%']);
  const run = JSON.parse(await fs.readFile(result.diagnosticFile));
  assert.equal(run.requestRecords.length, 1); assert.equal(run.requestRecords[0].usage.completion_tokens_details.reasoning_tokens, 3);
  assert.ok(run.timing.elapsedMs >= run.timing.requestMs); assert.ok(run.requestRecords.every(r => r.elapsedMs >= 0));
  assert.equal(JSON.parse(await fs.readFile(initial.diagnosticFile)).failureCounts.validation, 1);
});

test('old rejected output can be recovered only with matching source, settings, path and current checks', async () => {
  const { ai, root, calls } = await setup(items => response(items.map(i => ({ id: i.id, spans: ['收入12%'] }))));
  const source = doc('Revenue 12%'), cfg = await ai.raw();
  const sourceHash = createHash('sha256').update(JSON.stringify(source)).digest('hex');
  const runDir = path.join(root, 'translation-runs'); await fs.mkdir(runDir);
  const diagnosticFile = path.join(runDir, 'old.json');
  await fs.writeFile(diagnosticFile, JSON.stringify({ sourceHash, failures: [{ ids: ['t0'], source: [['Revenue 12%']], output: [{ id: 't0', spans: ['收入12%'] }] }] }));
  const prior = { diagnosticFile, model: cfg.model, baseUrl: cfg.baseUrl, parameters: requestOptions(cfg), validation: { ...validationRecord(cfg), sourceHash } };
  const result = await ai.translate(source, undefined, [], { recoveryRecord: prior });
  assert.equal(calls.length, 0); assert.equal(result.recoveredSegments, 1); assert.equal(plain(result.content), '收入12%');
  const changed = await ai.translate(doc('Revenue 13%'), undefined, [], { recoveryRecord: prior });
  assert.equal(changed.recoveredSegments, 0); assert.equal(changed.validation.status, 'partial');
  assert.ok(calls.length > 0);
});
