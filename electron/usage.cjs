'use strict';
// Token usage accounting for DeepSeek models.
//
// Pricing mirrors the official list (yuan per 1M tokens). Peak hours are
// Beijing time, Monday to Friday, 09:00-12:00 and 14:00-18:00; everything else
// (including weekends) is off-peak at half price. Chinese public holidays are
// not in the table, so a holiday request is estimated at peak price: the
// estimate can only be too high, never too low.
//
// Only token counts are stored on documents. Prices live here, so a price
// change needs a new build instead of a data migration.

const PRICING = {
  'deepseek-flash': {
    peak: { hit: 0.04, miss: 2, out: 8 },
    offPeak: { hit: 0.02, miss: 1, out: 4 },
  },
  'deepseek-v4-pro': {
    peak: { hit: 0.3, miss: 9, out: 27 },
    offPeak: { hit: 0.15, miss: 4.5, out: 13.5 },
  },
};

// Older names still appear in documents written before the rename.
const ALIASES = {
  'deepseek-v4.1-flash': 'deepseek-flash',
  'deepseek-v4.1-pro': 'deepseek-v4-pro',
  'deepseek-v4-flash': 'deepseek-flash',
  'deepseek-v4-flash-vision-exp': 'deepseek-flash',
  'deepseek-chat': 'deepseek-flash',
  'deepseek-reasoner': 'deepseek-v4-pro',
  'deepseek-v4-pro-0813': 'deepseek-v4-pro',
};

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

function beijingParts(value) {
  const at = value instanceof Date ? value : new Date(value ?? Date.now());
  const shifted = new Date(at.getTime() + BEIJING_OFFSET_MS);
  return { day: shifted.getUTCDay(), minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() };
}

function isPeak(value) {
  const { day, minutes } = beijingParts(value);
  if (day === 0 || day === 6) return false;
  return (minutes >= 9 * 60 && minutes < 12 * 60) || (minutes >= 14 * 60 && minutes < 18 * 60);
}

function priceFor(model) {
  const name = String(model || '').trim();
  // Free-tier aliases are only usable inside the OpenCode client and are not
  // billed at all, so they must never borrow a paid price row.
  if (/-free$/i.test(name)) return null;
  if (PRICING[name]) return PRICING[name];
  if (ALIASES[name]) return PRICING[ALIASES[name]];
  // Gateways echo a dated build id (deepseek-v4.1-flash-20261015); the price
  // does not change with the build, so match on the longest known prefix.
  const key = Object.keys(PRICING)
    .concat(Object.keys(ALIASES))
    .sort((a, b) => b.length - a.length)
    .find(candidate => name.startsWith(candidate + '-'));
  if (key) return PRICING[ALIASES[key] || key];
  return null;
}

function round(value, digits) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

// One request's usage, normalised. Missing cache fields fall back to "all miss",
// which is the conservative reading: it can only overstate the price.
function normalize(raw, at = new Date(), model = '') {
  const prompt = Number(raw?.prompt_tokens) || 0;
  const completion = Number(raw?.completion_tokens) || 0;
  if (!prompt && !completion) return null;
  const reasoning = Number(raw?.completion_tokens_details?.reasoning_tokens) || 0;
  let hit = Number(raw?.prompt_cache_hit_tokens);
  if (!Number.isFinite(hit)) hit = Number(raw?.prompt_tokens_details?.cached_tokens);
  if (!Number.isFinite(hit) || hit < 0) hit = 0;
  hit = Math.min(hit, prompt);
  const peak = isPeak(at);
  return { model: String(model || ''), at: (at instanceof Date ? at : new Date(at)).toISOString(), peak, prompt, completion, hit, miss: Math.max(0, prompt - hit), reasoning };
}

function createMeter() {
  const events = [];
  return {
    // `options.unpriced` marks a request whose billing is settled by a gateway
    // in its own credits: counting tokens is still useful, inventing a price is
    // not. It can only remove a price, never add one.
    observe(raw, at = new Date(), model = '', options = {}) {
      const event = normalize(raw, at, model);
      if (event) { if (options.unpriced) event.unpriced = true; events.push(event); }
      return event;
    },
    summary() {
      const totals = { requests: events.length, prompt: 0, completion: 0, hit: 0, miss: 0, reasoning: 0 };
      const peak = { hit: 0, miss: 0, out: 0 };
      const offPeak = { hit: 0, miss: 0, out: 0 };
      const models = new Set();
      let input = 0, output = 0, priced = 0, unpriced = 0;
      for (const event of events) {
        totals.prompt += event.prompt;
        totals.completion += event.completion;
        totals.hit += event.hit;
        totals.miss += event.miss;
        totals.reasoning += event.reasoning;
        if (event.model) models.add(event.model);
        const bucket = event.peak ? peak : offPeak;
        bucket.hit += event.hit;
        bucket.miss += event.miss;
        bucket.out += event.completion;
        const table = event.unpriced ? null : priceFor(event.model);
        if (!table) { unpriced++; continue; }
        const price = event.peak ? table.peak : table.offPeak;
        input += (event.hit * price.hit + event.miss * price.miss) / 1e6;
        output += (event.completion * price.out) / 1e6;
        priced++;
      }
      return {
        ...totals,
        peak,
        offPeak,
        models: [...models],
        cost: {
          currency: 'CNY',
          unit: 'per-1M-tokens',
          input: round(input, 4),
          output: round(output, 4),
          total: round(input + output, 4),
          priced,
          unpriced,
        },
      };
    },
  };
}

// Writes the summary onto an existing usage object without touching the
// prompt/completion totals that older code already accumulated.
function attach(usage, summary) {
  if (!usage || typeof usage !== 'object' || !summary) return usage;
  usage.requests = summary.requests || 0;
  usage.cache_hit_tokens = summary.hit;
  usage.cache_miss_tokens = summary.miss;
  usage.reasoning_tokens = summary.reasoning;
  usage.peak = summary.peak;
  usage.offPeak = summary.offPeak;
  usage.models = summary.models;
  usage.cost = summary.cost;
  return usage;
}

// Task results carry usage in different places: whole-task records put it at the
// top level, while document-rewriting tasks store it inside their audit record.
// A task that returns the whole document holds *several* of these slots at once,
// so the slot has to be chosen by the caller. Writing every slot was wrong: the
// visual-review meter (often zero requests) landed on preflightAudit.usage and
// erased its price, which is why the info panel showed "unpriced". The default
// is the record a result carries for itself, so a caller that forgets to pass a
// slot can only lose a record, never overwrite another task's.
const SLOTS = {
  own: value => value?.usage,
  semantic: value => value?.readingAudit?.semantic?.usage,
  preflight: value => value?.preflightAudit?.usage,
  visual: value => value?.visualAudit?.usage,
};

function attachTo(result, summary, slot = SLOTS.own) {
  if (!result || typeof result !== 'object' || !summary) return false;
  const usage = slot(result);
  if (!usage || typeof usage !== 'object') return false;
  attach(usage, summary);
  return true;
}

module.exports = { PRICING, ALIASES, SLOTS, isPeak, priceFor, normalize, createMeter, attach, attachTo, round };
