const { createHash } = require('node:crypto');
const { normalizeNumericText, normalizeChineseNumbers, canonicalDecimal, currencyFacts, currencyBoundaryEvidence } = require('./quantity-semantics.cjs');
const { typedQuantities, factMatch } = require('./translation-facts.cjs');
const VERSION = 'format-policy-v1';
const POLICY_DEFAULTS = { formatInstructions: '', translationInstructions: '', glossary: '', strictValidation: true, structuredOutput: 'json', lineHeight: 1.8, paragraphSpacing: 1 };
function glossaryEntries(text) {
  if (typeof text !== 'string' || text.length > 12000) throw new Error('术语表须为不超过 12000 字符的文字。');
  const entries = [], seen = new Set();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const preferred = /^\s*\?\s+/.test(line);
    const match = line.replace(/^\s*\?\s+/, '').match(/^\s*(.+?)\s*(?:=>|=|\t)\s*(.+?)\s*$/);
    if (!match || !match[1].trim() || !match[2].trim()) throw new Error('术语表每行请使用“英文术语 = 指定译法”。');
    const source = match[1].trim(), target = match[2].trim(), key = source.toLowerCase();
    if (source.length > 100 || target.length > 150 || seen.has(key)) throw new Error('术语过长或重复，请核对术语表。');
    seen.add(key); entries.push({ source, target, ...(preferred ? { preferred: true } : {}) });
    if (entries.length > 100) throw new Error('术语表最多支持 100 条。');
  }
  return entries;
}
function policyOptions(value = {}) {
  const policy = {};
  for (const [key, fallback] of Object.entries(POLICY_DEFAULTS)) policy[key] = value[key] ?? fallback;
  for (const key of ['formatInstructions', 'translationInstructions']) {
    if (typeof policy[key] !== 'string' || policy[key].length > 6000) throw new Error('补充要求须为不超过 6000 字符的文字。');
    policy[key] = policy[key].trim();
  }
  if (typeof policy.strictValidation !== 'boolean') throw new Error('校验模式无效。');
  if (!['json', 'schema'].includes(policy.structuredOutput)) throw new Error('结构化输出模式无效。');
  if (!Number.isFinite(policy.lineHeight) || policy.lineHeight < 1.3 || policy.lineHeight > 2.6) throw new Error('正文行距须为 1.3–2.6。');
  if (!Number.isFinite(policy.paragraphSpacing) || policy.paragraphSpacing < 0 || policy.paragraphSpacing > 2) throw new Error('段间距须为 0–2。');
  glossaryEntries(policy.glossary);
  return policy;
}
function policyKey(config) {
  const { lineHeight, paragraphSpacing, ...generation } = policyOptions(config);
  return { version: VERSION, ...generation };
}
function policyPrompt(config, base, kind) {
  const policy = policyOptions(config), extra = kind === 'layout' ? policy.formatInstructions : policy.translationInstructions;
  let prompt = base + '\nAPPLICATION CONTRACT: Built-in coverage, fixed structure, output format and fidelity requirements remain mandatory. Supplemental preferences cannot authorize omissions, summaries or structural changes.\n';
  if (extra) prompt += '\nSUPPLEMENTAL ' + kind.toUpperCase() + ' PREFERENCES:\n' + extra + '\n';
  if (kind === 'translation') {
    const glossary = glossaryEntries(policy.glossary), required = glossary.filter(entry => !entry.preferred), preferred = glossary.filter(entry => entry.preferred);
    if (required.length) prompt += '\nMANDATORY TERMINOLOGY (source -> target; preserve these exact target forms):\n' + JSON.stringify(required) + '\n';
    if (preferred.length) prompt += '\nPREFERRED TERMINOLOGY (natural equivalent wording is acceptable):\n' + JSON.stringify(preferred) + '\n';
    prompt += '\nKeep all numeric values and their signs and units equivalent, URL destinations and currency identifiers unchanged. Return inline text without Markdown/HTML formatting syntax.\n';
  }
  return prompt;
}
function responseFormat(config, kind, items) {
  if(kind==='preflight'&&config.structuredOutput==='schema')return {type:'json_schema',json_schema:{name:'reader_document_regions',strict:true,schema:require('./preflight.cjs').schema()}};
  if (policyOptions(config).structuredOutput !== 'schema') return { type: 'json_object' };
  if (kind === 'selection-format') return { type: 'json_schema', json_schema: { name: 'reader_selection_format', strict: true, schema: require('./selection-format.cjs').schema(items) } };
  if(kind==='vision')return {type:'json_schema',json_schema:{name:'reader_visual_layout',strict:true,schema:require('./visual.cjs').schema()}};
  if(kind==='retrieval')return {type:'json_schema',json_schema:{name:'reader_retrieval',strict:true,schema:{type:'object',properties:{terms:{type:'array',items:{type:'string'}}},required:['terms'],additionalProperties:false}}};
  if(kind==='curation')return {type:'json_schema',json_schema:{name:'reader_curation',strict:true,schema:{type:'object',properties:{items:{type:'array',items:{type:'object',properties:{id:{type:'string',enum:items.map(i=>i.id)},role:{type:'string',enum:['body','heading','caption','source','author','publication','legal','decoration']},confidence:{type:'string',enum:['high','low']},reason:{type:'string'}},required:['id','role','confidence','reason'],additionalProperties:false}}},required:['items'],additionalProperties:false}}};
  if (kind === 'assistant') {
    const object = properties => ({ type:'object', properties, required:Object.keys(properties), additionalProperties:false });
    const string = {type:'string'};
    // role is declared but not required: a model that never learned the field
    // still returns usable edits, and setRole validates it on its own. Only
    // setRole reads it; every other kind sends null.
    const schema = object({answer:string,noEvidence:{type:'boolean'},citations:{type:'array',items:object({id:string,quote:string})},
      edits:{type:'array',items:{type:'object',properties:{id:string,kind:{type:'string',enum:['replace','unwrap','rewrite','mergeNext','mergePrev','toList','toParagraph','setRole','split','exclude']},spans:{type:'array',items:string},role:{type:['string','null']},anchor:{type:['string','null']},reason:string},required:['id','kind','spans','reason'],additionalProperties:false}}});
    return {type:'json_schema',json_schema:{name:'reader_assistant',strict:true,schema}};
  }
  const string = { type: 'string' }, id = { type: 'string', enum: items.map(item => item.id) };
  const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
  const schema = kind === 'layout'
    ? object({
        groups: { type: 'array', items: object({ ids: { type: 'array', items: id }, kind: { type: 'string', enum: ['paragraph', 'heading', 'keep'] }, level: { type: ['integer', 'null'] }, unwrap: { type: 'boolean' } }) },
        issues: { type: 'array', items: object({ id, message: string }) }
      })
    : object({ items: { type: 'array', items: object({ id, spans: { type: 'array', items: string } }) } });
  return { type: 'json_schema', json_schema: { name: kind === 'layout' ? 'reader_layout' : 'reader_translation', strict: true, schema } };
}

function assertSchema(value, schema) {
  const types = [].concat(schema.type);
  const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'object' ? 'object' : Number.isInteger(value) ? 'integer' : typeof value;
  if (!(types.includes(actual)||actual==='integer'&&types.includes('number')) || schema.enum && !schema.enum.includes(value)) throw new Error('AI 未返回有效结构化数据，结果未保存。');
  if (actual === 'object') {
    if ((schema.required || []).some(key => !Object.hasOwn(value, key)) || schema.additionalProperties === false && Object.keys(value).some(key => !Object.hasOwn(schema.properties, key))) throw new Error('AI 未返回有效结构化数据，结果未保存。');
    for (const [key, child] of Object.entries(schema.properties)) if (Object.hasOwn(value, key)) assertSchema(value[key], child);
  }
  if (actual === 'array') for (const item of value) assertSchema(item, schema.items);
}

function containsTerm(text, source) {
  const escaped = source.replace(/[.*+?^{}()|[\]\\$]/g, '\\$&');
  return new RegExp((/^[a-z0-9]/i.test(source) ? '(?<![a-z0-9_])' : '') + escaped + (/[a-z0-9]$/i.test(source) ? '(?![a-z0-9_])' : ''), 'i').test(text);
}
function numericSignature(text) {
  let normalized = normalizeNumericText(normalizeChineseNumbers(text.normalize('NFKC'))).replace(/％/g, '%').replace(/百分之\s*([+-]?\d+(?:\.\d+)?)/g, '$1%');
  const typed = typedQuantities(normalized); normalized = typed.text;
  // "(000s)" is a column scale annotation meaning "values in thousands", not a
  // value of its own. Leaving it in invents a 0 the Chinese "（千）" cannot hold.
  normalized = normalized.replace(/\(\s*\d{1,3}(?:,\d{3})*\s*s\s*\)/gi, ' ');
  // Comparison prefixes are not minus signs. Keep the comparison in the
  // signature so that "below 2%" cannot silently become "above 2%".
  normalized = normalized.replace(/\b(?:sub|under)[-‑–](?=\d+(?:\.\d+)?\s*(?:%|percent\b))/gi, '<')
    .replace(/(?:\b(?:less than|below|under|south of)\s*|低于\s*|小于\s*|不到\s*|不足\s*|不及\s*)(?=[+-]?\d+(?:\.\d+)?\s*(?:%|percent\b))/gi, '<')
    .replace(/(?:\b(?:more than|greater than|above|over|north of)\s*|高于\s*|大于\s*|超过\s*|逾\s*)(?=[+-]?\d+(?:\.\d+)?\s*(?:%|percent\b))/gi, '>')
    .replace(/([+-]?\d+(?:\.\d+)?\s*%)\s+plus\b/gi, '>$1')
    .replace(/([+-]?\d+(?:\.\d+)?\s*%)\s*以下/g, '<$1')
    .replace(/([+-]?\d+(?:\.\d+)?\s*%)\s*以上/g, '>$1');
  // A percentage point is an absolute difference, not a percent or basis point.
  normalized = normalized.replace(/\bpercentage[\s‑–-]+points?\b/gi, 'pp')
    .replace(/个?百分点/g, 'pp');
  normalized = normalized.replace(/(\d)\s*个\s*基点/g, '$1基点').replace(/\bbasis\s+points?\b/gi, 'bp');
  // Attributive financial units (210-basis-point boost, 12-percent rise)
  // carry the same unit as their ordinary space-separated forms.
  normalized = normalized.replace(/(\d)\s*[-–‑]\s*(?:basis\s*[-–‑]\s*points?|bps?)\b/gi, '$1bp')
    .replace(/(\d)\s*[-–‑]\s*percent\b/gi, '$1%');
  // A hyphen inside an English compound joins words, it does not negate. Without
  // this, "end-November" reads as -11 while "11月底" reads as 11, so a faithful
  // translation is rejected for a sign the source never contained.
  normalized = normalized.replace(/([a-z])[-‑–—](?=\d)/gi, '$1 ');
  // A dash between numeric endpoints is a range separator, not a negative sign.
  // Expand shared percent units to both endpoints; keep explicit negative signs.
  // 月 counts as a shared unit so "1月-4月" is a range, not a negative April.
  normalized = normalized.replace(/([+-]?\d+(?:\.\d+)?)\s*(%|bps?\b|pp\b|基点|月)?(\s*)([-–—~～至到])(\s*)([+-]?\d+(?:\.\d+)?)\s*(%|bps?\b|pp\b|基点|月)?/gi,
    (all, left, lu, before, dash, after, right, ru) => dash === '-' && before && !after ? all : `${left}${lu || ru || ''} 至 ${right}${ru || lu || ''}`);
  // A suffix '+' on basis points is a bound too; it is not decoration.
  normalized = normalized.replace(/(\d+(?:\.\d+)?\s*(?:bps?\b|基点))\s*(?:\+|以上)/gi, '>$1');
  return [...typed.facts, ...(normalized.match(/[<>]?[+-]?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s*(?:%|bps?\b|pp\b|基点|percent\b|per cent\b|trillion\b|billion\b|million\b|thousand\b|bn\b|mn\b|万亿|十亿|百万|亿|万|千))?/gi) || [])
    .map(token => {
      token = token.replace(/,/g, '').replace(/\s+/g, '').replace(/(?:bps?|基点)$/i, 'bp').replace(/(?:percent|per\s*cent)$/i, '%').toLowerCase();
      return canonicalDecimal(token.endsWith('pp') ? normalizeQuantity(token.slice(0, -2) + 'hundred') + 'bp' : normalizeQuantity(token));
    })].sort();
}
function normalizeQuantity(token) {
  const match = token.match(/^([<>]?[+-]?)(\d+)(?:\.(\d+))?(trillion|billion|million|thousand|hundred|bn|mn|万亿|十亿|百万|亿|万|千)$/);
  if (!match) return token;
  const power = {trillion:12,billion:9,bn:9,million:6,mn:6,thousand:3,hundred:2,万亿:12,十亿:9,百万:6,亿:8,万:4,千:3}[match[4]];
  // Exact decimal shifting, never floating point, rounding or interpolation.
  const fraction = match[3] || '', shift = power - fraction.length;
  let digits = (match[2] + fraction).replace(/^0+(?=\d)/, '');
  if (shift >= 0) return match[1] + (digits === '0' ? '0' : digits + '0'.repeat(shift));
  digits = digits.padStart(1 - shift, '0');
  return match[1] + digits.slice(0, shift) + '.' + digits.slice(shift);
}
function protectedTokens(text) {
  const urlPattern = /https?:\/\/[^\s<>\"'，。；）]+/gi;
  const urls = (text.match(urlPattern) || []).map(token => token.replace(/[.,;:!?)]$/, ''));
  return [...urls, ...currencyFacts(text.replace(urlPattern, ''), numericSignature)].sort();
}
function protectedEquivalent(source, translated) {
  const entry = token => ({ value: token.replace(/^optional-currency:/, 'currency:'), optional: token.startsWith('optional-currency:') });
  const distinctMentions = tokens => tokens.filter((t, i) => !/^(?:optional-)?currency:/.test(t) || tokens.indexOf(t) === i);
  const original = distinctMentions(protectedTokens(source)).map(entry), remaining = distinctMentions(protectedTokens(translated)).map(entry), unmatched = [];
  for (const token of original) {
    const index = remaining.findIndex(other => other.value === token.value);
    if (index >= 0) remaining.splice(index, 1); else unmatched.push(token);
  }
  // A bare yen sign alone cannot identify CNY versus JPY. Preserve amount,
  // constrain it to those two identities, and never guess a different currency.
  const alternatives = token => /^(?:amount|currency):YEN(?=:|$)/.test(token)
    ? [token.replace(':YEN', ':CNY'), token.replace(':YEN', ':JPY')] : [];
  for (const token of unmatched) {
    const index = remaining.findIndex(other => alternatives(token.value).includes(other.value) || alternatives(other.value).includes(token.value));
    if (index < 0) { if (token.optional) continue; return false; } remaining.splice(index, 1);
  }
  // Unquantified "dollars" can mean funding/profit, not a currency assertion.
  // Explicit codes, symbols, amounts and pairs remain mandatory; invented or
  // changed currency names still fail if no such identity occurs in the source.
  return remaining.every(token => token.optional && original.some(other => other.value.split(/[:/]/).includes(token.value.split(':')[1])));
}

function numericEquivalent(source, translated, reviews = []) {
  const expected = numericSignature(source), remaining = numericSignature(translated);
  let optionalOnes = (translated.match(/(?<!第)一(?:个|次|项|部分|节|章|条|页)/g) || []).length;
  // Required values, signs and units survive regardless of equivalent notation.
  for (const token of expected) {
    const index = remaining.findIndex(other => factMatch(token, other).matches);
    if (index < 0) { if (token === '1' && optionalOnes > 0) { optionalOnes--; continue; } return false; }
    const review = factMatch(token, remaining[index]).review; if (review) reviews.push(review);
    remaining.splice(index, 1);
  }
  if (!remaining.length) return true;
  // A written English count may become an Arabic count in a faithful translation.
  // Consume only extra values explicitly licensed by source words; never use this
  // to excuse a missing original value or a different invented quantity.
  const words = ['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen','twenty'];
  const ordinals = ['first','second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth','eleventh','twelfth'];
  const values = Object.fromEntries([...words.map((word, i) => [word, i]), ...ordinals.map((word, i) => [word, i + 1])]);
  const spelled = [...source.matchAll(new RegExp('\\b(' + Object.keys(values).join('|') + ')\\b(?:\\s+(percent|per cent|basis points?|bps?))?', 'gi'))]
    .map(match => String(values[match[1].toLowerCase()]) + (match[2] ? /percent|per cent/i.test(match[2]) ? '%' : 'bp' : ''));
  for (const match of source.matchAll(/\b(?:a|an|last|next|this|previous|past)\s+(?:year|month|week|day|hour|minute)\b/gi)) spelled.push('1');
  const multipliers = { twice:2, both:2, decade:10, dozen:12 };
  for (const match of source.matchAll(/\b(twice|both|decade|dozen)\b/gi)) {
    const value = multipliers[match[1].toLowerCase()]; spelled.push(String(value));
    if (match[1].toLowerCase() === 'twice') spelled.push('factor:2');
  }
  for (const match of source.matchAll(new RegExp('\\b(' + words.join('|') + ')\\s+dozen\\b', 'gi'))) spelled.push(String(values[match[1].toLowerCase()] * 12));
  for (const token of remaining) {
    const index = spelled.indexOf(token);
    if (index < 0) return false;
    spelled.splice(index, 1);
  }
  return true;
}

function textProblems(source, translated, config) {
  const policy = policyOptions(config), problems = [];
  if (source.trim() === translated.trim() && source.length >= 80 && (source.match(/\b[a-z]{2,}\b/gi) || []).length >= 12 && (source.match(/\b[a-z]{2,}\b/g) || []).length >= 4 && !/[\u3400-\u9fff]/.test(translated))
    problems.push({ kind: 'translation-language', message: '整段英文正文被原样返回，尚未生成中文译文。' });
  const reviews = [];
  if (!numericEquivalent(source, translated, reviews)) problems.push({ kind: 'translation-numbers', message: '译文数字、正负号、百分比或基点与原文不同。', expected: numericSignature(source), actual: numericSignature(translated) });
  else for (const message of new Set(reviews)) problems.push({ kind: 'translation-uncertain', severity: 'review', message });
  if (!protectedEquivalent(source, translated)) {
    const boundary = currencyBoundaryEvidence(source);
    if (boundary.uncertain && protectedEquivalent(boundary.text, translated)) problems.push({ kind: 'translation-source-boundary', severity: 'review', message: '原文币种代码与相邻英文粘连，按代码边界核对后保留译文，请核对原页。' });
    else problems.push({ kind: 'translation-identifiers', message: '译文链接、币种或金额与币种的对应关系发生变化。' });
  }
  for (const { source: term, target, preferred } of glossaryEntries(policy.glossary)) {
    if (containsTerm(source, term) && !translated.includes(target)) problems.push({ kind: 'translation-glossary', ...(preferred ? { severity: 'review' } : {}), message: (preferred ? '未采用偏好译法：' : '指定术语译法缺失：') + term + ' → ' + target });
  }
  // Equal bags of numbers cannot prove that each still belongs to the right
  // subject. A changed order is review evidence, not a reason to regenerate a
  // potentially correct Chinese sentence that naturally changed word order.
  const order = text => (normalizeNumericText(text).match(/[+-]?(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s*(?:%|bps?\b|基点))?/gi) || []).map(token => numericSignature(token).join('|'));
  for (const unit of ['%', 'bp']) {
    const before = order(source).filter(t => t.endsWith(unit)), after = order(translated).filter(t => t.endsWith(unit));
    if (!problems.some(p => p.severity !== 'review') && before.length > 1 && new Set(before).size > 1 && JSON.stringify(before) !== JSON.stringify(after) && JSON.stringify([...before].sort()) === JSON.stringify([...after].sort())) {
      problems.push({ kind: 'translation-number-order', severity: 'review', message: '同单位的数值集合一致但出现顺序改变，请确认数字仍对应正确的指标或对象；译文已保留。' }); break;
    }
  }
  return problems;
}
function inlineViolation(text, source = '') {
  const footnote = /^\s*\*{2,3}\s+/;
  if (footnote.test(source) && source.match(footnote)?.[0] === text.match(footnote)?.[0]) text = text.replace(footnote, '');
  const sourcePrefix = /^\s*(?:\d+[.)]|[-*+])\s/;
  if (sourcePrefix.test(text) && text.match(sourcePrefix)?.[0] === source.match(sourcePrefix)?.[0]) text = text.replace(sourcePrefix, '');
  const numbered = /^\s*(?:\d+[.)]\s+|[一二三四五六七八九十百]+[、.)]\s*)/;
  const originalPrefix = source.match(numbered)?.[0], translatedPrefix = text.match(numbered)?.[0];
  if (originalPrefix && translatedPrefix && numericEquivalent(originalPrefix, translatedPrefix)) text = text.replace(numbered, '');
  return /[\r\n\u2028\u2029]/.test(text) ? 'AI 译文包含违规换行，结果未保存。'
    : /<\/?[a-z][^>]*>|`{3}|!\[[^\]]*\]\(|\[[^\]]*\]\(|\*\*|__(?=\S)|^\s*(?:#{1,6}\s|[-*+]\s|>\s|\d+[.)]\s)/i.test(text) ? 'AI 译文包含违规排版标记，结果未保存。' : null;
}
function validationRecord(config, counts = {}) {
  const policy = policyOptions(config);
  return { version: VERSION, numericVersion: 'typed-fidelity-v4', correctionPolicy: 'manual-only-v1', status: 'passed-automatic-checks', mode: policy.strictValidation ? 'strict' : 'warn', structuredOutput: policy.structuredOutput,
    rulesHash: createHash('sha256').update(JSON.stringify(policyKey(config))).digest('hex'), glossaryEntries: glossaryEntries(policy.glossary).length,
    checks: ['coverage-order', 'span-mapping-or-plain-fallback', 'local-format-cleanup', 'table-structure', 'numbers-units', 'urls-currencies', 'glossary'],
    ...counts, scope: '仅代表所列自动检查，专业语义、PDF 识别与复杂版面仍需核对。' };
}
module.exports = { assertSchema, VERSION, POLICY_DEFAULTS, policyOptions, policyKey, policyPrompt, responseFormat, glossaryEntries, textProblems, inlineViolation, validationRecord, numericSignature };
