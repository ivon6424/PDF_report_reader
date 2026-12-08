const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path');
const { AiService } = require('../electron/ai.cjs');
const secure = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
const p = text => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = content => ({ type: 'doc', content });
const answer = items => Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items: items.map(i => ({ id: i.id, spans: i.spans.map(s => '译' + s) })) }) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });

async function service(handler) {
  const root = await fs.mkdtemp(path.join(__dirname, '../tmp/throughput-'));
  const ai = new AiService(root, secure, { fetch: handler });
  return { ai, root };
}

test('default settings keep model deliberation and never send a thinking override', async () => {
  const seen = [];
  const { ai } = await service(async (_, options) => { seen.push(JSON.parse(options.body)); return answer(JSON.parse(JSON.parse(options.body).messages[1].content)); });
  await ai.save({ enabled: true, provider: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', reasoningEffort: 'low', apiKey: 'fake' });
  await ai.translate(doc([p('Growth 12%')]));
  assert.deepEqual(seen[0].thinking, { type: 'enabled' });
  assert.equal(seen[0].reasoning_effort, 'low');
  assert.equal((await ai.settings()).translationThinking, 'follow');
});

test('throughput mode disables thinking for translation only and keeps every other task unchanged', async () => {
  const seen = [];
  const { ai } = await service(async (_, options) => { seen.push(JSON.parse(options.body)); return answer(JSON.parse(JSON.parse(options.body).messages[1].content)); });
  await ai.save({ enabled: true, provider: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', reasoningEffort: 'low', translationThinking: 'off', apiKey: 'fake' });
  const result = await ai.translate(doc([p('Growth 12%')]));
  assert.deepEqual(seen[0].thinking, { type: 'disabled' });
  assert.equal(Object.hasOwn(seen[0], 'reasoning_effort'), false);
  // The constrained task still passes the same local checks.
  assert.equal(result.validation.status, 'passed-automatic-checks');
  assert.equal(result.translatedSegments, 1);
});

test('switching the throughput mode never mixes cached translations', async () => {
  let calls = 0;
  const { ai, root } = await service(async (_, options) => { calls++; return answer(JSON.parse(JSON.parse(options.body).messages[1].content)); });
  const base = { enabled: true, provider: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', reasoningEffort: 'low', apiKey: 'fake' };
  await ai.save(base);
  const source = doc([p('Growth 12%')]);
  assert.equal((await ai.translate(source)).requests, 1);
  assert.equal(calls, 1);
  await ai.save({ ...base, translationThinking: 'off' });
  const second = await ai.translate(source);
  assert.equal(second.requests, 1, 'a different thinking mode is a different generation');
  assert.equal(calls, 2);
  await ai.save({ ...base, translationThinking: 'follow' });
  assert.equal((await ai.translate(source)).requests, 0, 'the original mode keeps its cache');
  assert.equal(calls, 2);
  await fs.rm(root, { recursive: true, force: true });
});
