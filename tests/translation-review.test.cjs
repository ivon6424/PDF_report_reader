const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { applyReviewDraft, locateSegment } = require('../electron/translation-review.cjs');
const { AiService, plain, translationItems } = require('../electron/ai.cjs');
const secure = { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() };
const config = { enabled: true, provider: 'custom', baseUrl: 'https://example.test/v1', model: 'mock', apiKey: 'fake' };
const tempRoot = () => path.join(__dirname, '../tmp/review-' + Date.now() + '-' + Math.random().toString(16).slice(2));

const text = value => ({ type: 'text', text: value });
const para = (...nodes) => ({ type: 'paragraph', content: nodes });
const doc = (...nodes) => ({ type: 'doc', content: nodes });
const structure = value => JSON.stringify(value, (key, item) => key === 'text' ? undefined : item);
const spansOf = node => node.content.map(plain);

function sample() {
  const english = doc(
    para(text('Revenue grew 12% year on year')),
    para(text('Costs '), text('fell 5% quarter on quarter')),
    para(text('Net income was flat'))
  );
  const chinese = doc(
    para(text('收入同比增长 12%')),
    para(text('成本环比下降 5%')),
    para(text('净利润持平'))
  );
  return { english, chinese };
}

test('an accepted draft replaces only its own segment and leaves the rest untouched', () => {
  const { english, chinese } = sample();
  const before = JSON.parse(JSON.stringify(chinese));
  const source = locateSegment(english, 't1').canonical.items[1].spans;
  const result = applyReviewDraft(english, chinese, 't1', source, ['成本环比下降了 5%']);
  assert.deepEqual(chinese, before, '输入文档不得被就地修改');
  assert.deepEqual(spansOf(result.content[1]), ['成本环比下降了 5%']);
  assert.deepEqual(spansOf(result.content[0]), ['收入同比增长 12%']);
  assert.deepEqual(spansOf(result.content[2]), ['净利润持平']);
  assert.equal(structure(result), structure(chinese), '除文字外结构必须完全一致');
});

test('a draft is rejected when the source text it was produced from has changed', () => {
  const { english, chinese } = sample();
  assert.throws(() => applyReviewDraft(english, chinese, 't1', ['已经完全不同的原文'], ['成本环比下降了 5%']), /原文已被修改/);
  assert.throws(() => applyReviewDraft(english, chinese, 't9', ['收入同比增长 12%'], ['X']), /原文结构已变化/);
});

test('a draft whose span count no longer fits the sentence split is rejected', () => {
  const { english, chinese } = sample();
  const source = locateSegment(english, 't1').canonical.items[1].spans;
  assert.equal(source.length, 1, 'prepared tree merges adjacent same-mark leaves into one span');
  assert.throws(() => applyReviewDraft(english, chinese, 't1', source, ['成本', '环比下降 5%']), /译文结构已变化/);
  assert.throws(() => applyReviewDraft(english, chinese, 't1', source, []), /没有可采纳的译文草稿/);
  assert.throws(() => applyReviewDraft(english, chinese, 't1', source, [null]), /译文草稿内容无效/);
});

test('the prepared tree is used for ids, so a raw English tree cannot shift them', () => {
  const { english } = sample();
  const raw = translationItems(english).items;
  const preparedSpans = locateSegment(english, 't1').canonical.items[1].spans;
  assert.deepEqual(preparedSpans, ['Costs fell 5% quarter on quarter']);
  assert.notDeepEqual(raw[1].spans, preparedSpans, '原始树把相邻同标记节点算作两个 span，id 会错位');
  const result = applyReviewDraft(english, null, 't1', preparedSpans, ['成本环比下降 5%']);
  assert.deepEqual(spansOf(result.content[1]), ['成本环比下降 5%']);
  assert.deepEqual(spansOf(result.content[0]), ['Revenue grew 12% year on year'], '未采纳的片段保留英文');
});

test('a document that gained or lost paragraphs since the draft was made is rejected', () => {
  const { english, chinese } = sample();
  const longer = doc(...chinese.content, para(text('额外段落')));
  const source = locateSegment(english, 't1').canonical.items[1].spans;
  assert.throws(() => applyReviewDraft(english, longer, 't1', source, ['成本环比下降了 5%']), /译文结构已变化/);
});

test('a draft produced by the real translator is exactly what the accept path consumes', async () => {
  const service = new AiService(tempRoot(), secure, { fetch: async (_, options) => {
    const input = JSON.parse(JSON.parse(options.body).messages[1].content);
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ items:
      input.map(item => ({ id: item.id, spans: item.spans.map(value => /12%/.test(value) ? '收入同比增长 13%' : '译' + value) })) }) } }] });
  } });
  await service.save(config);
  const english = doc(
    para(text('Revenue grew 12% year on year')),
    para(text('Costs fell 5% quarter on quarter'))
  );
  const record = await service.translate(english);
  assert.equal(record.unresolvedSegments.length, 1, '被自动校验拦下的片段必须进入待核对队列');
  const [entry] = record.unresolvedSegments;
  assert.ok(Array.isArray(entry.source) && entry.source.length, '队列必须带原文，供人工对照');
  assert.ok(Array.isArray(entry.draft) && entry.draft.length, '队列必须带被拒草稿，否则人工无从判断');
  assert.match(entry.reason, /校验失败/);
  // The recorded source must be the canonical one; otherwise acceptance could never match.
  const accepted = applyReviewDraft(english, null, entry.id, entry.source, entry.draft);
  assert.deepEqual(spansOf(accepted.content[0]), ['收入同比增长 13%']);
  assert.deepEqual(spansOf(accepted.content[1]).map(value => value.replace(/^译/, '')), ['Costs fell 5% quarter on quarter']);
  // A source that no longer matches the draft must be refused, not silently applied.
  assert.throws(() => applyReviewDraft(english, null, entry.id, ['Revenue grew 12% last year'], entry.draft), /原文已被修改/);
});
