const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path');
const { textProblems, numericSignature, inlineViolation, policyPrompt } = require('../electron/format-policy.cjs');
const { semanticTranslationPrompt } = require('../electron/quantity-semantics.cjs');
const { AiService, TRANSLATE_PROMPT, plain } = require('../electron/ai.cjs');
const { applyTranslation } = require('../electron/ai.cjs');

test('real Deutsche Bank outputs retain all text including the complete paragraph with different cosmetic span counts', () => {
  const fixture = require('./fixtures/db-semantic-translations.json');
  assert.equal(fixture.entries.length, 48);
  const rejected = [];
  for (const { version, source, output } of fixture.entries) {
    assert.deepEqual(textProblems(source.spans.join(''), output.spans.join(''), {}), [], `${version}/${source.id}`);
    const refs = [source.spans.map(text => ({ type:'text', text }))];
    try { applyTranslation([source], { items:[output] }, refs, [source], { strictValidation:true }); assert.equal(refs[0].map(n=>n.text).join(''), output.spans.join('')); }
    catch (error) { rejected.push({ version, id:source.id }); assert.match(error.message, /片段不完整/); }
  }
  assert.deepEqual(rejected, []);
});

test('existing research translations retain narrative dates, multipliers and figurative money expressions', () => {
  const fixtures = require('./fixtures/csuite-semantic-regressions.json');
  assert.equal(fixtures.length, 16);
  for (const f of fixtures) assert.deepEqual(textProblems(f.source, f.translation, {}), [], f.id);
  for (const [source, target] of [['two dozen projects','十三个项目'],['triple capacity','产能提高至两倍'],['double capacity','产能提高至三倍'],['USD 5','5欧元'],['US dollars','欧元']]) assert.ok(textProblems(source,target,{}).length, source);
});

test('equivalent numerals, monetary scales and decimal notation preserve information', () => {
  for (const [source, target] of [
    ['Part 2', '第二部分'], ['Part 12', '第十二部分'], ['Part 105', '第一百零五部分'],
    ['$40bn', '400亿美元'], ['$40bn', '四百亿美元'], ['$115 trillion', '115万亿美元'],
    ['USD 5 million', '五百万美元'], ['USD 5 million', '伍佰万美元'], ['300,000', '30万'],
    ['1.80%', '1.8%'], ['USD 5.00', '5美元'], ['-0.00%', '0%'], ['+12%', '12%'], ['-$5bn', '负50亿美元'],
    ['8 December 2025', '二〇二五年十二月八日'], ['-2%', '负百分之二'], ['-2%', '百分之负二'],
    ['25 basis points', '二十五基点'], ['25 percentage points', '二十五个百分点'],
    ['1 item', '一项'], ['First, on access.', '第一，关于获取渠道。'], ['First, on access.', '首先，关于获取渠道。'],
    ['The first rate cut', '第一次降息'], ['The first rate cut', '首次降息'],
    ['a world, an opportunity; for decades', '一个世界，一次机遇；数十年来'],
    ['CNY 300', '300元人民币'], ['HK$5 million', '500万港元'], ['A$5', '5澳元'],
    ['USD $5', '5美元'], ['€5', '五欧元'], ['JPY 5', '5日元'], ['¥5', '5日元'], ['￥5', '5人民币'],
    ['EUR/USD 1.05', '欧元/美元 1.05'], ['USD/JPY 150', '美元/日元150']
  ]) assert.deepEqual(textProblems(source, target, {}), [], `${source} -> ${target}`);
});

test('real amount, currency, sign, scale, comparison and unit changes remain rejected', () => {
  for (const [source, target] of [
    ['$40bn', '40亿美元'], ['$40bn', '400亿欧元'], ['USD 5 million', '50万美元'],
    ['Part 2', '第三部分'], ['Part 12', '第二十一部分'], ['-2%', '2%'], ['-$5bn', '50亿美元'],
    ['-2%', '负百分之三'], ['1.8001%', '1.8%'], ['1.0001 million', '1000000'],
    ['25 percentage points', '25%'], ['25 basis points', '25个百分点'], ['sub-2%', '高于2%'],
    ['USD 5; EUR 10', '10美元；5欧元'], ['CAD 5', '5美元'], ['A$5', '5美元'],
    ['JPY 5', '5人民币'], ['¥5', '5美元'], ['EUR/USD 1.05', '美元/欧元1.05'],
    ['https://example.com/Case', 'https://example.com/case'], ['2 items', '一项'],
    ['8 December 2025', '二〇二五年十二月九日']
  ]) assert.ok(textProblems(source, target, {}).length, `${source} -> ${target}`);
});

test('Chinese normalization does not extract unrelated idioms or guess abbreviated numbers', () => {
  for (const text of ['统一市场，一旦发生，万一失败，数十年来，几百万资产', '最后这一部分，一个世界，一项机遇']) assert.deepEqual(numericSignature(text), []);
  assert.ok(textProblems('USD 350', '三百五美元', {}).length);
  assert.deepEqual(textProblems('1. Outlook', '一、展望', {}), []);
  assert.equal(inlineViolation('1. 展望', '一、Outlook'), null);
  assert.ok(inlineViolation('1. 展望', 'Outlook'));
});

test('outgoing translation instructions allow equivalent expression and retain genuine checks', () => {
  const prompt = semanticTranslationPrompt(policyPrompt({}, TRANSLATE_PROMPT, 'translation'));
  assert.doesNotMatch(prompt, /Do not convert Arabic|mantissas and scale units unchanged|currency identifiers unchanged|currency\/unit symbols/);
  assert.match(prompt, /400亿美元/); assert.match(prompt, /第二部分/); assert.match(prompt, /(?:never|Do not) round/);
});

test('accurate natural expressions need no correction; changed values remain unresolved without retry', async () => {
  const root = await fs.mkdtemp(path.join(__dirname, '../tmp/semantic-'));
  const secure = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
  const calls = [];
  const ai = new AiService(root, secure, { fetch: async (_, options) => {
    const body = JSON.parse(options.body), items = JSON.parse(body.messages[1].content); calls.push(items.map(i => i.id));
    assert.doesNotMatch(body.messages[0].content, /Do not convert Arabic|mantissas and scale units unchanged/);
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items: items.map(i => ({ id: i.id, spans: [({t0:'第二部分',t1:'400亿美元',t2:'115万亿美元',t3:'收入13%'})[i.id]] })) }) } }] });
  } });
  await ai.save({ enabled:true, provider:'custom', baseUrl:'https://example.test', model:'mock', apiKey:'fake' });
  const source = { type:'doc', content: ['Part 2', '$40bn', '$115 trillion', 'Revenue 12%'].map(text => ({type:'paragraph',content:[{type:'text',text}]})) };
  const result = await ai.translate(source);
  assert.deepEqual(calls, [['t0','t1','t2','t3']]);
  assert.equal(result.translatedSegments, 3); assert.equal(result.unresolvedSegments[0].id, 't3');
  assert.match(plain(result.content), /第二部分400亿美元115万亿美元Revenue 12%/);
});

test('PDF and finance notation that previously forced a false rejection now matches', () => {
  // Every pair below was a real rejected translation whose Chinese was faithful.
  const faithful = [
    ['the budget reveal is end-November', '预算公布在11月底'],
    ['a relatively-late date (end-November)', '日期相对较晚（11月底）'],
    ['what we saw in January-April', '我们在1月-4月看到的'],
    ['the January-April period', '1月-4月期间'],
    ['first polls out Monday, 7pm GMT', '首批民调于周一19:00 GMT公布'],
    ['the Fed September ease', '美联储9月宽松'],
    ['the Fed Septem-ber ease', '美联储9月宽松'],
    ['Red is 1d % chg on 5 Sept', '红色为9月5日的1日百分比变化'],
    ['NFP surprise vs consensus (000s)', '非农就业相对共识的意外（千）'],
    ['USD consolidation in 2H', '下半年美元盘整'],
    ['in 2H 2025', '2025年下半年'],
    ['we can pull that through in the second half', '我们能在下半年持续实现'],
    ['the G10 AUD basket', 'G10中的澳元篮子']
  ];
  for (const [source, target] of faithful) {
    assert.deepEqual(textProblems(source, target, { strictValidation: true }), [], source);
  }
});

test('the repaired notation still rejects genuine numeric, sign and currency errors', () => {
  for (const [source, target] of [
    ['the budget reveal is end-November', '预算公布在12月底'],
    ['what we saw in January-April', '我们在2月-4月看到的'],
    ['first polls out Monday, 7pm GMT', '首批民调于周一7:00 GMT公布'],
    ['USD consolidation in 2H', '上半年美元盘整'],
    ['in 2H 2025', '2024年下半年']
  ]) assert.ok(textProblems(source, target, { strictValidation: true }).some(p => p.severity !== 'review'), source);
  for (const [source, target] of [
    ['inflation rose 3.4%', '通胀上升4.3%'],
    ['a 12 percent gain', '1.2%的涨幅'],
    ['GDP fell by -2.5%', 'GDP增长2.5%'],
    ['EUR/USD at 1.08', 'EUR/USD 在 1.80']
  ]) assert.ok(textProblems(source, target, { strictValidation: true }).some(p => p.severity !== 'review'), source);
});
