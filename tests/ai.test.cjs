const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { AiService, applyGroups, translationItems, applyTranslation, normalizeBase, batches, requestOptions, plain, XAI, isXai, OPENCODE, isOpencode, gatewayMessage } = require('../electron/ai.cjs');
const visual = require('../electron/visual.cjs');
const usageMeter = require('../electron/usage.cjs');
const p = (text, marks = []) => ({ type: 'paragraph', attrs: { page: 1, blockId: text }, content: [{ type: 'text', text, marks }] });
const secure = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from('sealed:' + s), decryptString: b => b.toString().slice(7) };
const root = () => path.join(__dirname, '..', 'tmp', 'ai-unit', String(Date.now()) + '-' + Math.random().toString(16).slice(2));
test('AI structural plans preserve text, marks, image and table; reject omission and merging fixed units', () => {
  const marks = [{ type: 'annotation', attrs: { id: 'note' } }, { type: 'highlight' }];
  const nodes = [p('A wrapped'), p('paragraph.', marks), { type: 'image', attrs: { src: 'reader://document/doc/assets/chart.png' } }, { type: 'table', content: [] }];
  const content = { type: 'doc', content: nodes };
  const units = nodes.map((node, i) => ({ id: 'u' + i, node, fixed: i >= 2 }));
  const groups = [{ ids: ['u0', 'u1'], kind: 'paragraph' }, { ids: ['u2'], kind: 'keep' }, { ids: ['u3'], kind: 'keep' }];
  const result = applyGroups(content, units, groups);
  assert.equal(result.content[0].content.map(n => n.text || '').join(''), 'A wrapped paragraph.');
  assert.deepEqual(result.content[0].content.at(-1).marks, marks);
  assert.deepEqual(result.content.slice(1), nodes.slice(2));
  assert.deepEqual(content.content, nodes);
  assert.throws(() => applyGroups(content, units, groups.slice(1)), /遗漏/);
  assert.throws(() => applyGroups(content, units, [{ ids: ['u0','u1','u2','u3'], kind: 'paragraph' }]), /图表/);
  assert.throws(() => applyGroups(content, units, [{ ids: ['u0','u1'], kind: 'heading', level: 9 }, ...groups.slice(1)]), /级别/);
});
test('translation validates every span, preserves formatting and reports numerical changes', () => {
  const content = { type: 'doc', content: [p('Revenue 12%', [{ type: 'bold' }]), p('Margin 18.5%')] };
  const { items, refs } = translationItems(content);
  const warnings = applyTranslation(items, { items: [{ id: 't0', spans: ['收入12%'] }, { id: 't1', spans: ['利润率19.5%'] }] }, refs, items);
  assert.deepEqual(refs[0][0].marks, [{ type: 'bold' }]);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].kind, 'translation-numbers');
  assert.throws(() => applyTranslation(items, { items: [{ id: 't0', spans: [] }] }, refs, items), /不完整/);
});
test('settings never expose credentials, clear on endpoint change, and reject insecure remote URLs', async () => {
  const service = new AiService(root(), secure);
  const saved = await service.save({ enabled: true, provider: 'deepseek', baseUrl: 'https://api.deepseek.com/', model: 'deepseek-flash', apiKey: 'fake-test-credential' });
  assert.equal(saved.keyConfigured, true);
  assert.equal(saved.encryptedKey, undefined);
  assert.equal(saved.apiKey, undefined);
  assert.doesNotMatch(await fs.readFile(service.file, 'utf8'), /fake-test-credential/);
  assert.equal((await service.save({ ...saved, model: 'other-model' })).keyConfigured, true);
  await assert.rejects(service.save({ ...saved, baseUrl: 'https://other.example/v1' }), /填写 API 密钥/);
  assert.equal((await service.settings()).baseUrl, 'https://api.deepseek.com');
  assert.equal((await service.save({ ...saved, enabled: false, baseUrl: 'https://other.example/v1' })).keyConfigured, false);
  assert.throws(() => normalizeBase('http://remote.example'), /HTTPS/);
  assert.throws(() => normalizeBase('https://user:pass@example.com'), /用户名/);
  assert.throws(() => normalizeBase('https://example.com?key=abc'), /查询/);
  assert.throws(() => normalizeBase('https://example.com/chat/completions'), /根地址/);
  assert.equal(normalizeBase('http://127.0.0.1:1234/v1/'), 'http://127.0.0.1:1234/v1');
  assert.throws(() => batches([{ text: 'x'.repeat(25000) }]), /过长/);
});
test('API errors, truncated output and invalid plans reject without publishing a partial result', async () => {
  let status = 401, finish = 'stop';
  const seen = [];
  const service = new AiService(root(), secure, { fetch: async (url, options) => {
    seen.push({ url, body: JSON.parse(options.body), redirect: options.redirect });
    if (status !== 200) return new Response('do-not-echo-fake-test-credential', { status });
    return Response.json({ choices: [{ finish_reason: finish, message: { content: '{"groups":[]}' } }] });
  } });
  await service.save({ enabled: true, provider: 'custom', baseUrl: 'https://example.com/v1', model: 'model', apiKey: 'fake-test-credential' });
  await assert.rejects(service.test(), error => /401/.test(error.message) && !/credential/.test(error.message));
  status = 200; finish = 'length';
  await assert.rejects(service.organize({ type: 'doc', content: [p('text')] }, []), /未完整结束/);
  finish = 'stop';
  await assert.rejects(service.organize({ type: 'doc', content: [p('text')] }, []), /遗漏/);
  assert.equal(seen[0].url, 'https://example.com/v1/chat/completions');
  assert.equal(seen[0].redirect, 'error');
  assert.equal(seen[1].body.response_format.type, 'json_object');
  assert.equal(service.controller, null);
});
test('AI cancellation aborts HTTP work and releases service lock', async () => {
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  const service = new AiService(root(), secure, { fetch: (_url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    started();
  }) });
  await service.save({ enabled: true, provider: 'custom', baseUrl: 'https://example.com', model: 'model', apiKey: 'test' });
  const request = service.test();
  await ready;
  service.cancel();
  await assert.rejects(request, /取消/);
  assert.equal(service.controller, null);
});


test('long paragraphs and table cells split automatically, preserve source and marks, and reuse validated translations', async () => {
  const long = ('Revenue rose 12% in 2025. ' + 'context '.repeat(80)).repeat(45);
  const marks = [{ type: 'bold' }, { type: 'highlight' }];
  const source = { type: 'doc', content: [p(long, marks), { type: 'table', attrs: { page: 2 }, content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [p(long)] }] }] }] };
  const before = structuredClone(source), seen = [];
  const service = new AiService(root(), secure, { fetch: async (_, options) => {
    const body = JSON.parse(options.body), input = JSON.parse(body.messages[1].content); seen.push(input);
    assert.ok(input.every(item => JSON.stringify(item).length < 24000));
    const value = body.messages[0].content.includes('groups') ? { groups: input.map(u => ({ ids: [u.id], kind: u.fixed ? 'keep' : 'paragraph' })) } : { items: input.map(item => ({ id: item.id, spans: item.spans.map(text => '译文' + text) })) };
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }], usage: { prompt_tokens: 5, completion_tokens: 10 } });
  } });
  await service.save({ enabled: true, provider: 'custom', baseUrl: 'https://example.com', model: 'model', apiKey: 'test' });
  const translated = await service.translate(source);
  assert.deepEqual(source, before);
  assert.ok(translated.segments > 1);
  const sentText = seen.filter(input => input[0]?.spans).flatMap(input => input.flatMap(item => item.spans)).join('');
  assert.equal(sentText, long + long, 'Splitting preserves every source character in both paragraph and table cell');
  assert.ok(translated.content.content[0].content.every(n => JSON.stringify(n.marks) === JSON.stringify(marks)));
  assert.equal(translated.content.content[1].type, 'table');
  assert.equal(translated.warnings.length, 0);
  const calls = seen.length;
  const again = await service.translate(source);
  assert.equal(seen.length, calls);
  assert.deepEqual(again.content, translated.content);
  assert.equal(again.requests, 0);
  assert.equal(again.cachedBatches, again.batches);
});

test('medium paragraphs retain one span instead of introducing an artificial alignment boundary', () => {
  const source = { type: 'doc', content: [p('word '.repeat(320), [{ type: 'bold' }])] };
  const { items, refs } = translationItems(source);
  assert.equal(items.length, 1); assert.equal(items[0].spans.length, 1);
  assert.equal(items[0].spans[0], 'word '.repeat(320));
  assert.deepEqual(refs[0][0].marks, [{ type: 'bold' }]);
});

test('truncated translation retains all source and never splits or retries automatically', async () => {
  let calls = 0;
  const service = new AiService(root(), secure, { fetch: async (_, options) => {
    const body = JSON.parse(options.body), input = JSON.parse(body.messages[1].content);
    if (body.messages[0].content.includes('groups')) return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ groups: input.map(u => ({ ids: [u.id], kind: 'paragraph' })) }) } }] });
    calls++;
    return Response.json({ choices: [{ finish_reason: input.length > 1 ? 'length' : 'stop', message: { content: JSON.stringify({ items: input.map(item => ({ id: item.id, spans: item.spans.map(s => '译文' + s) })) }) } }] });
  } });
  await service.save({ enabled: true, provider: 'custom', baseUrl: 'https://example.com', model: 'model', apiKey: 'test' });
  const source = { type: 'doc', content: [p('First'), p('Second'), p('Third')] };
  const result = await service.translate(source);
  assert.equal(result.content.content.length, 3);
  assert.equal(calls, 1); assert.equal(result.unresolvedSegments.length, 3); assert.deepEqual(result.content, source);
});


test('AI format issue reports and invalid input tables reject without replacing content', async () => {
  let requests=0;
  const service=new AiService(root(),secure,{fetch:async()=>{
    requests++;
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({groups:[{ids:['u0'],kind:'paragraph'}],issues:[{id:'u0',message:'Sidebar classification uncertain'}]})}}]});
  }});
  await service.save({enabled:true,provider:'custom',baseUrl:'https://example.com',model:'mock',apiKey:'fake'});
  const original={type:'doc',content:[p('Source text')]},before=structuredClone(original);
  await assert.rejects(service.organize(original,[]),/未覆盖原文/);assert.deepEqual(original,before);assert.equal(requests,1);
  const malformed={type:'doc',content:[{type:'table',content:[{type:'tableRow',content:[]}]}]};
  await assert.rejects(service.organize(malformed,[]),/表格列数/);assert.equal(requests,1);
});


test('thinking settings migrate old files, reject unsupported DeepSeek efforts and reach HTTP requests', async () => {
  const bodies = [], service = new AiService(root(), secure, { fetch: async (_, options) => {
    bodies.push(JSON.parse(options.body)); return Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'OK', reasoning_content: 'Must never be saved as article text' } }] });
  } });
  const saved = await service.save({ ...require('../electron/ai.cjs').DEFAULTS, apiKey: 'fake', reasoningEffort: 'high', maxTokens: 32768, timeoutSeconds: 300 });
  await service.test(); assert.deepEqual(bodies[0].thinking, { type: 'enabled' }); assert.equal(bodies[0].reasoning_effort, 'high'); assert.equal(bodies[0].max_tokens, 32768);
  assert.equal(saved.reasoningEffort, 'high'); assert.equal(saved.timeoutSeconds, 300);
  await service.save({ ...saved, reasoningEffort: 'none' }); await service.test(); assert.deepEqual(bodies[1].thinking, { type: 'disabled' }); assert.equal(bodies[1].reasoning_effort, undefined);
  await assert.rejects(service.save({ ...saved, reasoningEffort: 'medium' }), /不支持/);
  await assert.rejects(service.save({ ...saved, maxTokens: 3.5 }), /输出长度/);
  await assert.rejects(service.save({ ...saved, timeoutSeconds: 1000 }), /等待时间/);
  const raw = JSON.parse(await fs.readFile(service.file, 'utf8')); delete raw.reasoningEffort; delete raw.maxTokens; delete raw.timeoutSeconds;
  await fs.writeFile(service.file, JSON.stringify(raw)); assert.equal((await service.settings()).reasoningEffort, 'none');
  raw.provider = 'custom'; raw.baseUrl = 'https://example.com'; await fs.writeFile(service.file, JSON.stringify(raw)); assert.equal((await service.settings()).reasoningEffort, 'default');
  await service.test(); assert.equal(bodies[2].thinking, undefined); assert.equal(bodies[2].reasoning_effort, undefined);
  await service.save({ ...await service.settings(), baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.1', reasoningEffort: 'high', apiKey: 'fake' });
  await service.test(); assert.equal(bodies[3].max_completion_tokens, 8192); assert.equal(bodies[3].max_tokens, undefined);
});

test('AI unwrap removes confirmed visual breaks while preserving deliberate breaks and marks', () => {
  const source = { type: 'doc', content: [ { type: 'paragraph', attrs: { page: 2, blockId: 'body' }, content: [{ type: 'text', text: 'The outlook', marks: [{ type: 'bold' }] }, { type: 'hardBreak' }, { type: 'text', text: 'remains positive.' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'Author' }, { type: 'hardBreak' }, { type: 'text', text: 'Address' }] } ] };
  const before = structuredClone(source), units = source.content.map((node, i) => ({ id: 'u' + i, node }));
  const result = applyGroups(source, units, [{ ids: ['u0'], kind: 'paragraph', unwrap: true }, { ids: ['u1'], kind: 'paragraph' }]);
  assert.equal(plain(result.content[0]), 'The outlook remains positive.'); assert.equal(result.content[0].content[0].marks[0].type, 'bold');
  assert.equal(result.content[1].content[1].type, 'hardBreak'); assert.deepEqual(source, before);
  const translated = structuredClone(result), { items, refs } = translationItems(translated);
  applyTranslation(items, { items: items.map(i => ({ id: i.id, spans: i.spans.map(() => '译文\n胡乱断行') })) }, refs, items);
  assert.doesNotMatch(JSON.stringify(translated), /译文\\n/);
});

test('translation keeps the existing structure without layout calls, caches text and refreshes when effort changes', async () => {
  const source = { type: 'doc', content: [p('A wrapped', [{ type: 'bold' }, { type: 'annotation', attrs: { id: 'note' } }]), p('paragraph.'), { type: 'image', attrs: { src: 'reader://document/doc/chart.png' } }] }, before = structuredClone(source);
  let calls = 0;
  const service = new AiService(root(), secure, { fetch: async (_, options) => {
    calls++; const body = JSON.parse(options.body), items = JSON.parse(body.messages[1].content);
    const value = body.messages[0].content.includes('groups') ? { groups: [{ ids: ['u0','u1'], kind: 'paragraph', unwrap: true }, { ids: ['u2'], kind: 'keep' }] } : { items: items.map(i => ({ id: i.id, spans: i.spans.map(s => '译' + s) })) };
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }], usage: { prompt_tokens: 3, completion_tokens: 4 } });
  } });
  const config = await service.save({ enabled: true, provider: 'custom', baseUrl: 'https://example.com', model: 'mock', apiKey: 'fake', reasoningEffort: 'low' });
  const result = await service.translate(source); assert.equal(result.content.content.length, 3); assert.deepEqual(source, before); assert.deepEqual(result.content.content[2], source.content[2]);
  assert.doesNotMatch(JSON.stringify(result.content), /annotation/); assert.match(JSON.stringify(result.content), /bold/);
  assert.ok(result.content.content[0].content.every(n => n.type !== 'text' || n.text.trim()));
  assert.equal(result.requests, 1); assert.equal(result.usage.prompt_tokens, 3); assert.equal(result.parameters.reasoningEffort, 'low');assert.equal(result.layoutBatches,0);
  const retry = await service.translate(source); assert.equal(calls, 1); assert.equal(retry.requests, 0);
  await service.save({ ...config, reasoningEffort: 'high' }); await service.translate(source); assert.equal(calls, 2);
});


test('extra paragraph breaks are normalized once and cached without remote correction', async () => {
  let bad = true, requests = 0, corrections = 0;
  const service = new AiService(root(), secure, { fetch: async (_, options) => {
    requests++; const body = JSON.parse(options.body), items = JSON.parse(body.messages[1].content), correction = body.messages[0].content.includes('FORMAT CORRECTION');
    if (correction) corrections++;
    const value = body.messages[0].content.includes('groups') ? { groups: [{ ids: ['u0'], kind: 'paragraph' }] } : { items: items.map(i => ({ id: i.id, spans: [correction && !bad ? '完整连续的译文。' : '译文\n\n胡乱断行'] })) };
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(value) } }] });
  } });
  await service.save({ enabled: true, provider: 'custom', baseUrl: 'https://example.com', model: 'mock', apiKey: 'fake' });
  const source = { type: 'doc', content: [p('Continuous article paragraph.')] }, before = structuredClone(source);
  const first = await service.translate(source); assert.equal(first.validation.status, 'passed-automatic-checks'); assert.equal(plain(first.content), '译文胡乱断行'); assert.equal(requests, 1); assert.equal(corrections, 0); assert.deepEqual(source, before);
  bad = false; const result = await service.translate(source); assert.deepEqual(result.content, first.content); assert.equal(corrections, 0); assert.equal(result.requests, 0); assert.deepEqual(source, before);
});

test('a finished translation carries token counts and an estimated price', async () => {
  let calls = 0;
  const service = new AiService(root(), secure, { fetch: async (_, options) => {
    calls++;
    const body = JSON.parse(options.body), items = JSON.parse(body.messages[1].content);
    return Response.json({
      model: 'deepseek-flash',
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items: items.map((item, index) => ({ id: item.id, spans: item.spans.map(text => '译文' + text) })) }) } }],
      usage: { prompt_tokens: 1_000_000, completion_tokens: 100_000, prompt_cache_hit_tokens: 800_000, prompt_cache_miss_tokens: 200_000 },
    });
  } });
  await service.save({ enabled: true, provider: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'test' });
  const translated = await service.translate({ type: 'doc', content: [p('Revenue rose 12% in 2025.')] });
  assert.equal(calls, 1);
  assert.equal(translated.usage.prompt_tokens, 1_000_000);
  assert.equal(translated.usage.completion_tokens, 100_000);
  assert.equal(translated.usage.cache_hit_tokens, 800_000);
  assert.equal(translated.usage.cache_miss_tokens, 200_000);
  assert.equal(translated.usage.cost.priced, 1);
  assert.ok(translated.usage.cost.total > 0);
  assert.deepEqual(translated.usage.models, ['deepseek-flash']);
});

test('a visual review with no candidate pages keeps the preflight price intact', async () => {
  const service = new AiService(root(), secure, { fetch: async () => { throw new Error('没有候选页时不应发出请求'); } });
  await service.save({ enabled: true, provider: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'test' });
  const meter = usageMeter.createMeter();
  meter.observe({ prompt_tokens: 56_682, completion_tokens: 23_850 }, new Date('2026-10-19T02:00:00Z'), 'deepseek-flash');
  const usageRecord = { prompt_tokens: 56_682, completion_tokens: 23_850 };
  usageMeter.attach(usageRecord, meter.summary());
  const doc = {
    id: 'doc', warnings: [], english: { content: [] }, blocks: [], auxiliary: [], sourceLedger: [], readingAudit: {},
    preflightAudit: { usage: usageRecord },
  };
  const before = structuredClone(usageRecord);
  const reviewed = await service.reviewLayout(doc, async () => [], path.join(root(), 'visual-cache'));
  assert.equal(reviewed.visualAudit.requests, 0);
  assert.equal(reviewed.visualAudit.pages.length, 0);
  assert.deepEqual(reviewed.preflightAudit.usage, before);
  assert.equal(reviewed.preflightAudit.usage.cost.priced, 1);
});

test('OpenCode Zen: the endpoint is the Go subscription plane, one stable session header rides along, extended efforts are forwarded, gateway refusals stay readable, and only its DeepSeek routes use the DeepSeek list', async () => {
  const seen = [];
  let reply = () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'OK' } }] });
  const service = new AiService(root(), secure, { fetch: async (url, options) => { seen.push({ url, body: JSON.parse(options.body), headers: options.headers }); return reply(); } });
  // A credential issued for the gateway is not valid anywhere else, so the
  // address is derived from the provider instead of trusted from the caller.
  const saved = await service.save({ enabled: true, provider: 'opencode', baseUrl: 'https://attacker.example/v1', model: 'deepseek-v4.1-flash', apiKey: 'fake-opencode' });
  assert.equal(saved.provider, 'opencode');
  assert.equal(saved.baseUrl, OPENCODE.baseUrl);
  assert.equal(saved.baseUrl, 'https://opencode.ai/zen/go/v1');
  assert.equal(saved.reasoningEffort, 'default');
  assert.equal(isOpencode(saved), true);
  assert.equal(isOpencode({ baseUrl: 'https://api.deepseek.com' }), false);
  await service.test();
  assert.equal(seen[0].url, 'https://opencode.ai/zen/go/v1/chat/completions');
  // The Go plane refuses to route a request that carries no session hint, so the
  // header is mandatory here — and it must be the same value on every request of
  // a run, otherwise the gateway loses the upstream prompt cache between batches.
  assert.match(seen[0].headers['x-opencode-session'], /^ses_[0-9a-f]{32}$/);
  assert.equal(seen[0].headers.Authorization, 'Bearer fake-opencode');
  // An install that saved the pay-as-you-go address keeps working: the address is
  // re-derived on read, and one gateway credential stays valid on either plane.
  const stored = JSON.parse(await fs.readFile(service.file, 'utf8'));
  await fs.writeFile(service.file, JSON.stringify({ ...stored, baseUrl: 'https://opencode.ai/zen/v1' }));
  assert.equal((await service.settings()).baseUrl, 'https://opencode.ai/zen/go/v1');
  assert.equal((await service.save({ ...(await service.settings()), model: 'deepseek-v4-pro' })).keyConfigured, true);
  // "default" omits the field entirely, so a gateway that does not implement
  // OpenCode's own thinking switch is never sent an argument it may reject.
  assert.equal(seen[0].body.reasoning_effort, undefined);
  assert.equal(seen[0].body.thinking, undefined);
  // The extended levels are offered for the gateway; whether they reach the
  // upstream model is the provider's business, not something to fake locally.
  await service.save({ ...saved, reasoningEffort: 'medium' });
  await service.test();
  assert.equal(seen[1].body.reasoning_effort, 'medium');
  assert.equal(seen[1].body.thinking, undefined);
  assert.equal(seen[1].headers['x-opencode-session'], seen[0].headers['x-opencode-session']);

  // The gateway reports refusals inside the body, sometimes with HTTP 200.
  reply = () => Response.json({ error: { type: 'server_error', message: 'Upstream request failed: Insufficient account funds' } });
  await assert.rejects(service.test(), error => /余额不足/.test(error.message) && error.status === 200);
  // A missing session hint is a routing refusal, not an empty wallet: telling the
  // user to top up here would send them to fix the wrong thing.
  reply = () => Response.json({ type: 'error', error: { type: 'MissingSessionID', message: 'Error from provider (Console Go): Request is missing x-opencode-session and cannot be routed efficiently.' } });
  await assert.rejects(service.test(), error => /会话标识/.test(error.message) && !/余额不足/.test(error.message));
  reply = () => Response.json({ type: 'error', error: { type: 'FreeTierError', message: "OpenCode's free tier can only be used from within OpenCode." } });
  await assert.rejects(service.test(), /第三方 API 无法调用/);
  reply = () => Response.json({ error: { type: 'invalid_request', message: 'Model access is disabled for this account' } });
  await assert.rejects(service.test(), /未开通该模型/);
  assert.match(gatewayMessage('This model is not available in your country'), /地区不可用/);
  assert.equal(gatewayMessage('some unrelated failure'), '');

  // The OpenCode DeepSeek routes are priced with the DeepSeek list so the same
  // model costs the same on either line; only models outside the list stay
  // unpriced. Unknown gateway models still keep their token counts.
  reply = () => Response.json({
    model: 'deepseek-v4.1-flash',
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ groups: [{ ids: ['u0'], kind: 'paragraph' }] }) } }],
    usage: { prompt_tokens: 1000, completion_tokens: 500 },
  });
  await service.save({ ...saved, reasoningEffort: 'none' });
  const organized = await service.organize({ type: 'doc', content: [p('Revenue rose 12%.')] }, []);
  assert.equal(organized.usage.prompt_tokens, 1000);
  assert.equal(organized.usage.cost.priced, 1);
  assert.equal(organized.usage.cost.unpriced, 0);
  assert.ok(organized.usage.cost.total > 0, 'a DeepSeek model on the gateway is priced');
});

test('xAI (Grok): defaults to api.x.ai/v1, omits reasoning_effort when default, forwards explicit effort, resolves multimodal vision model automatically, and records unpriced token usage', async () => {
  const seen = [];
  let reply = () => Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'OK' } }] });
  const service = new AiService(root(), secure, { fetch: async (url, options) => { seen.push({ url, body: JSON.parse(options.body), headers: options.headers }); return reply(); } });
  const saved = await service.save({ enabled: true, provider: 'xai', baseUrl: '', model: 'grok-4.3', apiKey: 'fake-xai-key' });
  assert.equal(saved.provider, 'xai');
  assert.equal(saved.baseUrl, XAI.baseUrl);
  assert.equal(saved.baseUrl, 'https://api.x.ai/v1');
  assert.equal(saved.reasoningEffort, 'default');
  assert.equal(isXai(saved), true);
  assert.equal(isXai({ baseUrl: 'https://api.deepseek.com' }), false);

  await service.test();
  assert.equal(seen[0].url, 'https://api.x.ai/v1/chat/completions');
  assert.equal(seen[0].headers.Authorization, 'Bearer fake-xai-key');
  assert.equal(seen[0].headers['x-opencode-session'], undefined);
  assert.equal(seen[0].body.thinking, undefined);
  assert.equal(seen[0].body.reasoning_effort, undefined);

  await service.save({ ...saved, reasoningEffort: 'low' });
  await service.test();
  assert.equal(seen[1].body.reasoning_effort, 'low');

  assert.equal(visual.modelFor(saved), 'grok-4.3');
  assert.equal(visual.modelFor({ ...saved, model: 'grok-4.7' }), 'grok-4.7');
  assert.equal(visual.modelFor({ ...saved, visionModel: 'grok-4.7' }), 'grok-4.7');
  assert.equal(visual.modelFor({ ...saved, visionMode: 'off' }), null);

  reply = () => Response.json({
    model: 'grok-4.3',
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ left: 'red', right: 'blue' }) } }],
    usage: { prompt_tokens: 1200, completion_tokens: 40 },
  });
  const visionResult = await service.testVision();
  assert.equal(visionResult.ok, true);
  assert.equal(visionResult.model, 'grok-4.3');
  assert.equal(seen[2].url, 'https://api.x.ai/v1/chat/completions');
  assert.equal(seen[2].body.model, 'grok-4.3');
  assert.ok(Array.isArray(seen[2].body.messages[1].content));
  assert.equal(seen[2].body.messages[1].content[1].type, 'image_url');

  reply = () => Response.json({
    model: 'grok-4.3',
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ groups: [{ ids: ['u0'], kind: 'paragraph' }] }) } }],
    usage: { prompt_tokens: 800, completion_tokens: 200 },
  });
  const organized = await service.organize({ type: 'doc', content: [p('Macro outlook remains resilient.')] }, []);
  assert.equal(organized.usage.prompt_tokens, 800);
  assert.equal(organized.usage.completion_tokens, 200);
  assert.equal(organized.usage.cost.priced, 0);
  assert.equal(organized.usage.cost.unpriced, 1);
});
