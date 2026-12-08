const { test } = require('node:test');
const assert = require('node:assert/strict');
const usage = require('../electron/usage.cjs');

const peakTime = new Date('2026-10-19T02:00:00Z');   // Monday 10:00 Beijing
const noonTime = new Date('2026-10-19T05:00:00Z');   // Monday 13:00 Beijing
const weekend = new Date('2026-10-18T02:00:00Z');    // Sunday 10:00 Beijing

test('peak hours follow Beijing weekday windows', () => {
  assert.equal(usage.isPeak(peakTime), true);
  assert.equal(usage.isPeak(noonTime), false);
  assert.equal(usage.isPeak(weekend), false);
  assert.equal(usage.isPeak(new Date('2026-10-19T01:30:00Z')), true);   // 09:30
  assert.equal(usage.isPeak(new Date('2026-10-19T04:00:00Z')), false);  // 12:00 exactly -> off-peak
  assert.equal(usage.isPeak(new Date('2026-10-19T06:00:00Z')), true);   // 14:00 exactly -> peak
});

test('cache hit and miss tokens are priced separately', () => {
  const meter = usage.createMeter();
  meter.observe({ prompt_tokens: 1_000_000, completion_tokens: 100_000, prompt_cache_hit_tokens: 800_000, prompt_cache_miss_tokens: 200_000 }, peakTime, 'deepseek-flash');
  const summary = meter.summary();
  assert.equal(summary.hit, 800_000);
  assert.equal(summary.miss, 200_000);
  assert.equal(summary.cost.input, 0.432);
  assert.equal(summary.cost.output, 0.8);
  assert.equal(summary.cost.total, 1.232);
  assert.equal(summary.cost.priced, 1);
});

test('off-peak requests cost half as much', () => {
  const meter = usage.createMeter();
  meter.observe({ prompt_tokens: 1_000_000, completion_tokens: 100_000, prompt_cache_hit_tokens: 800_000, prompt_cache_miss_tokens: 200_000 }, noonTime, 'deepseek-flash');
  const summary = meter.summary();
  assert.equal(summary.cost.input, 0.216);
  assert.equal(summary.cost.output, 0.4);
  assert.equal(summary.peak.miss + summary.offPeak.miss, 200_000);
  assert.equal(summary.offPeak.miss, 200_000);
});

test('the pro model uses its own price row', () => {
  const meter = usage.createMeter();
  meter.observe({ prompt_tokens: 1_000_000, completion_tokens: 0, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 1_000_000 }, peakTime, 'deepseek-v4-pro');
  assert.equal(meter.summary().cost.total, 9);
});

test('missing cache fields are priced as cache misses', () => {
  const meter = usage.createMeter();
  meter.observe({ prompt_tokens: 1_000_000, completion_tokens: 0 }, peakTime, 'deepseek-flash');
  const summary = meter.summary();
  assert.equal(summary.hit, 0);
  assert.equal(summary.miss, 1_000_000);
  assert.equal(summary.cost.total, 2);
});

test('unknown models keep their tokens but are left unpriced', () => {
  const meter = usage.createMeter();
  meter.observe({ prompt_tokens: 500, completion_tokens: 100 }, peakTime, 'my-local-model');
  const summary = meter.summary();
  assert.equal(summary.prompt, 500);
  assert.equal(summary.cost.priced, 0);
  assert.equal(summary.cost.unpriced, 1);
  assert.equal(summary.cost.total, 0);
});

test('reasoning tokens are recorded without double charging output', () => {
  const meter = usage.createMeter();
  meter.observe({ prompt_tokens: 10, completion_tokens: 100, completion_tokens_details: { reasoning_tokens: 70 } }, peakTime, 'deepseek-flash');
  const summary = meter.summary();
  assert.equal(summary.reasoning, 70);
  assert.equal(summary.completion, 100);
  assert.equal(summary.cost.output, 0.0008);
});

test('attach keeps the totals already accumulated and adds the breakdown', () => {
  const meter = usage.createMeter();
  meter.observe({ prompt_tokens: 1000, completion_tokens: 200, prompt_cache_hit_tokens: 600 }, peakTime, 'deepseek-flash');
  const target = { prompt_tokens: 1000, completion_tokens: 200 };
  usage.attach(target, meter.summary());
  assert.equal(target.prompt_tokens, 1000);
  assert.equal(target.completion_tokens, 200);
  assert.equal(target.cache_hit_tokens, 600);
  assert.equal(target.cache_miss_tokens, 400);
  assert.deepEqual(target.models, ['deepseek-flash']);
  assert.ok(target.cost.total > 0);
});

test('attachTo writes only the record the task owns', () => {
  const meter = usage.createMeter();
  meter.observe({ prompt_tokens: 10, completion_tokens: 5 }, peakTime, 'deepseek-flash');
  const doc = { visualAudit: { usage: {} }, readingAudit: { semantic: { usage: {} } }, preflightAudit: { usage: {} } };
  assert.equal(usage.attachTo(doc, meter.summary(), usage.SLOTS.visual), true);
  assert.equal(doc.visualAudit.usage.requests, 1);
  assert.deepEqual(doc.readingAudit.semantic.usage, {});
  assert.deepEqual(doc.preflightAudit.usage, {});
});

test('attachTo defaults to the result own record, never another task record', () => {
  const doc = { usage: {}, preflightAudit: { usage: { requests: 3, cost: { priced: 3 } } } };
  assert.equal(usage.attachTo(doc, usage.createMeter().summary()), true);
  assert.equal(doc.usage.requests, 0);
  assert.equal(doc.preflightAudit.usage.requests, 3);
  assert.equal(doc.preflightAudit.usage.cost.priced, 3);
});

test('a visual review with no requests cannot erase the preflight price', () => {
  const preflight = usage.createMeter();
  preflight.observe({ prompt_tokens: 56_682, completion_tokens: 23_850 }, peakTime, 'deepseek-flash');
  const doc = { preflightAudit: { usage: { prompt_tokens: 56_682, completion_tokens: 23_850 } }, visualAudit: { usage: {} } };
  usage.attachTo(doc.preflightAudit, preflight.summary(), usage.SLOTS.own);
  const before = structuredClone(doc.preflightAudit.usage);
  assert.equal(before.cost.priced, 1);
  usage.attachTo(doc, usage.createMeter().summary(), usage.SLOTS.visual);
  assert.deepEqual(doc.preflightAudit.usage, before);
  assert.equal(doc.visualAudit.usage.cost.priced, 0);
});

test('a meter with no requests reports zero cost instead of null', () => {
  const summary = usage.createMeter().summary();
  assert.equal(summary.requests, 0);
  assert.equal(summary.cost.total, 0);
});

test('the OpenCode DeepSeek routes reuse the DeepSeek price rows', () => {
  const meter = usage.createMeter();
  meter.observe({ prompt_tokens: 1_000_000, completion_tokens: 0 }, peakTime, 'deepseek-v4.1-flash');
  assert.equal(meter.summary().cost.total, 2);
  const pro = usage.createMeter();
  pro.observe({ prompt_tokens: 1_000_000, completion_tokens: 0 }, peakTime, 'deepseek-v4.1-pro');
  assert.equal(pro.summary().cost.total, 9);
});

test('a dated build id from the gateway still resolves to its price row', () => {
  assert.equal(usage.priceFor('deepseek-v4.1-flash-20261015'), usage.PRICING['deepseek-flash']);
  assert.equal(usage.priceFor('deepseek-v4-pro-20260901'), usage.PRICING['deepseek-v4-pro']);
  assert.equal(usage.priceFor('glm-5'), null);
  assert.equal(usage.priceFor('deepseek-v4.1-flash-free'), null);
});
