const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./ts-loader.cjs');
const { decisionReport, decisionCount } = load('src/ai-decisions.tsx');

test('the panel separates adopted from refused proposals, in plain words', () => {
  const doc = { preflightAudit: { pages: [
    { page: 3, status: 'accepted', decisions: [
      { scope: 'region', role: 'author', code: 'exclusion', verdict: 'adopted', reason: '判定为非正文，移出正文并登记到附属信息', text: 'Jane Doe, Emerging Asia Strategist' },
      { scope: 'region', role: 'legal', code: 'exclusion', verdict: 'downgraded', reason: '独立检查认为排除依据不足', text: 'This report is for professional clients only' },
    ] },
    { page: 9, status: 'local', reason: '区域边界覆盖其他原文', decisions: [{ scope: 'page', code: 'plan', verdict: 'rejected', reason: '区域边界覆盖其他原文' }] },
    { page: 11, status: 'protected', reason: '已有编辑或跨页关联内容，保持当前阅读稿' },
  ] } };
  const report = decisionReport(doc);
  assert.equal(report.total, 3);
  assert.equal(report.adopted.length, 1);
  assert.match(report.adopted[0].title, /作者与联系方式/);
  assert.match(report.adopted[0].detail, /移到附属信息/);
  assert.equal(report.refused.length, 2);
  assert.match(report.refused[0].title, /没同意/);
  assert.match(report.refused[0].detail, /证据不足|保留|删掉就找不回来/);
  // The raw validator string is kept, but folded away: the headline sentence is
  // the plain cause, and `raw` preserves exactly what the check raised.
  assert.match(report.refused[1].detail, /边界|丢字/);
  assert.match(report.refused[1].raw, /区域边界覆盖其他原文/);
  assert.deepEqual(report.unsent.map(item => item.page), [11]);
  assert.equal(decisionCount(doc), 3);
  // No entry may leak the raw enum as its headline.
  for (const entry of [...report.adopted, ...report.refused]) {
    assert.doesNotMatch(entry.title, /^(author|legal|publication|decoration|body)$/);
  }
});

test('a document imported before the record existed is described from what it already stores', () => {
  const doc = {
    preflightAudit: { pages: [
      { page: 2, status: 'accepted', regions: [
        { role: 'publication', text: 'J.P. Morgan Securities plc' },
        { role: 'body', text: 'The outlook remains positive' },
      ], notes: ['区域 3 的排除依据不足（AI 判为 legal），保留内容'] },
    ] },
    visualAudit: { pages: [
      { page: 4, status: 'accepted', removed: [{ id: 'p4l9', role: 'decoration', text: 'AAA' }] },
      { page: 6, status: 'local', reason: '达到本次局部复核请求上限' },
    ] },
  };
  const report = decisionReport(doc);
  // Two adopted exclusions (publication + decoration), two refusals (note + page).
  assert.equal(report.adopted.length, 2);
  assert.equal(report.refused.length, 2);
  assert.match(report.adopted.map(entry => entry.title).join('|'), /出版信息与页眉页脚/);
  assert.match(report.adopted.map(entry => entry.title).join('|'), /装饰性文字/);
  assert.match(report.refused[0].detail, /排除依据不足|上限/);
  assert.equal(report.total, 4);
});

test('unseen pages explain why no request was spent on them', () => {
  const doc = { preflightAudit: { pages: [
    { page: 1, status: 'skipped', reason: '本地规则已覆盖且无冲突信号，本轮不送审' },
    { page: 2, status: 'excluded', reason: '本地识别为披露附录' },
  ] }, visualAudit: { pages: [{ page: 5, status: 'protected', reason: '含已有编辑' }] } };
  const report = decisionReport(doc);
  assert.equal(report.total, 0);
  assert.equal(report.unsent.length, 3);
  assert.match(report.unsent[0].reason, /没花 AI 的钱|本地规则/);
  assert.match(report.unsent[1].reason, /披露/);
  assert.match(report.unsent[2].reason, /改过/);
});

test('a document with no audit record reports nothing instead of inventing entries', () => {
  const report = decisionReport({});
  assert.deepEqual({ total: report.total, adopted: report.adopted.length, refused: report.refused.length, unsent: report.unsent.length }, { total: 0, adopted: 0, refused: 0, unsent: 0 });
});

// The record has to come from the validators themselves: a reconstruction from
// status codes could not say *which* proposal was refused.
const { validate: preflightValidate } = require('../electron/preflight.cjs');
const { validate: visualValidate } = require('../electron/visual.cjs');

const preflightPage = units => ({ page: 1, width: 612, height: 792, units, excludedRegions: [] });
const punit = (id, y, value) => ({ id, text: value, bbox: [40, y, 400, y + 12], font: { size: 10 } });
const body = punit('body', 600, 'Analytical paragraph about growth and margins for the year ahead.');

test('preflight records why an exclusion was adopted or refused, per region', () => {
  const adopted = [];
  const checked = preflightValidate(preflightPage([punit('a', 690, 'Jane Doe, Emerging Asia Strategist'), punit('b', 705, 'jane.doe@example.com'), body]),
    { page: 1, section: 'Cover', issues: [], regions: [
      { ids: ['a', 'b'], role: 'author', bbox: [40, 690, 400, 720], level: 0 },
      { ids: ['body'], role: 'body', bbox: [40, 600, 400, 640], level: 0 },
    ] }, {}, adopted);
  assert.ok(checked.regions.some(region => region.role === 'author'));
  assert.equal(adopted.length, 1);
  assert.equal(adopted[0].code, 'exclusion');
  assert.equal(adopted[0].verdict, 'adopted');
  assert.equal(adopted[0].role, 'author');
  assert.match(adopted[0].text, /Jane Doe/);

  const refused = [];
  preflightValidate(preflightPage([punit('a', 690, 'Jane Doe'), body]),
    { page: 1, section: 'Cover', issues: [], regions: [
      { ids: ['a'], role: 'author', bbox: [40, 690, 400, 702], level: 0 },
      { ids: ['body'], role: 'body', bbox: [40, 600, 400, 640], level: 0 },
    ] }, {}, refused);
  assert.equal(refused[0].code, 'exclusion');
  assert.equal(refused[0].verdict, 'downgraded');
  assert.match(refused[0].reason, /依据不足/);
});

test('preflight adds a page-level reason when the plan is rejected outright', () => {
  const trace = [];
  assert.throws(() => preflightValidate(preflightPage([punit('a', 690, 'Short'), body]),
    { page: 1, section: 'Cover', issues: [], regions: [{ ids: ['a'], role: 'body', bbox: [40, 690, 100, 692], level: 0 }] }, {}, trace), /截断/);
  assert.equal(trace.length, 0, 'a malformed region contributes no claim of its own');
});

const vunit = (id, x, y, value, required = true) => ({ id, page: 1, kind: 'text', text: value, bbox: [x, y, x + 180, y + 10], font: { size: 10 }, required,
  node: { type: 'paragraph', attrs: { page: 1, blockId: id }, content: [{ type: 'text', text: value }] } });

test('visual review records an adopted exclusion and a refused one', () => {
  const page = { page: 1, width: 600, height: 800, image: 'assets/page-0001.png', risks: [], units: [vunit('L1', 30, 100, 'First left'), vunit('R1', 330, 100, 'First right'), { ...vunit('A1', 330, 700, 'Economist user@example.com', false), excludedHints: ['author-block'] }] };
  const adopted = [];
  const checked = visualValidate(page, { issues: [], groups: [
    { ids: ['L1'], role: 'body', level: 0 }, { ids: ['R1'], role: 'body', level: 0 }, { ids: ['A1'], role: 'author', level: 0 },
  ] }, {}, adopted);
  assert.equal(checked.removed.length, 1);
  assert.ok(adopted.some(entry => entry.code === 'exclusion' && entry.verdict === 'adopted' && entry.role === 'author'));

  const refused = [];
  assert.throws(() => visualValidate(page, { issues: [], groups: [
    { ids: ['L1'], role: 'body', level: 0 }, { ids: ['R1'], role: 'author', level: 0 }, { ids: ['A1'], role: 'author', level: 0 },
  ] }, {}, refused), /必要正文|依据/);
  assert.ok(refused.some(entry => entry.code === 'exclusion' && entry.verdict === 'refused' && entry.role === 'author'), JSON.stringify(refused));
});

test('an accepted visual page with no notable proposal writes an empty record, not a guess', () => {
  const page = { page: 1, width: 600, height: 800, image: 'assets/page-0001.png', risks: [], units: [vunit('L1', 30, 100, 'First left'), vunit('R1', 330, 100, 'First right')] };
  const trace = [];
  visualValidate(page, { issues: [], groups: [{ ids: ['L1'], role: 'body', level: 0 }, { ids: ['R1'], role: 'body', level: 0 }] }, {}, trace);
  assert.deepEqual(trace, []);
});
