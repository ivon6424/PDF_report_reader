import { useState } from 'react';
import { CheckCheck, ChevronRight, Sparkles, X } from 'lucide-react';
import type { AiDecision, DecisionAccept, Document, PreflightPage, VisualPage } from './types';

// What the model proposed, in the words a reader would use. The validators write
// `code` (a stable enum) rather than a sentence, so this table — not a regex over
// Chinese error strings — owns the wording.
const ROLES: Record<string, string> = {
  body: '正文', heading: '标题', caption: '图表标题', source: '图表来源与单位', methodology: '方法说明',
  figure: '图形', table: '表格', asset: '图表', unknown: '拿不准的内容',
  author: '作者与联系方式', publication: '出版信息与页眉页脚', legal: '免责声明与披露', decoration: '装饰性文字',
};
const EXCLUDED = new Set(['author', 'publication', 'legal', 'decoration']);
const roleName = (role?: string) => ROLES[role || ''] || '非正文内容';
const quote = (text?: string) => (text || '').replace(/\s+/g, ' ').trim().slice(0, 90);

// Why a plan failed, said the way someone would explain it out loud. The
// validators raise terse, code-shaped errors (`p130 continues off-page`, region
// id lists); without this table the panel would print them at the reader.
const CAUSES: [RegExp, string][] = [
  [/continues?\s+off-page|off-page/i, 'AI 说这页的文字和上一页或下一页连着写，只看这一页切不准段落边界'],
  [/没有覆盖全部原文|覆盖页面上的全部文字|遗漏源块/, '这一版方案有文字没被分到任何段落，用下去就会漏字'],
  [/阅读顺序倒置|倒序|跨栏|跨越其他区域/, '同一栏里的段落被读成了倒序，或者一段跨到了另一栏'],
  [/左右栏|交替串接/, '左右两栏被交替着读，段落会串在一起'],
  [/截断原文|边界覆盖其他原文|文字保留校验失败/, '有一处边界没和原文对齐，切开就会丢字或者串行'],
  [/图表区域覆盖|图表框|图表边界|图题/, '图表和文字的分界没对上'],
  [/达到本次局部复核请求上限|达到本次预审新页上限/, '这一轮允许处理的页数已经用完'],
  [/同一配置下的方案此前已被独立检查否决/, '同样的版面、模型和设置下，这页的方案上次已经被否过'],
  [/预审待核对|仍有歧义/, 'AI 自己报告这页看不准，给了待核对提示'],
  [/文字层缺失|页面过密|缺少可校验的文字层/, '这页没有可用的文字层，可能是扫描件，程序无从校对'],
  [/请求未完成|超时|中断|接收失败|无效响应/, '这一轮请求没有正常跑完'],
];
function explain(reason?: string) {
  const value = (reason || '').trim();
  if (!value) return '程序没有写明具体原因。';
  for (const [pattern, text] of CAUSES) if (pattern.test(value)) return text;
  return '这一版方案没通过独立检查';
}

export interface DecisionEntry {
  key: string; source: 'preflight' | 'visual'; page: number; verdict: 'adopted' | 'refused';
  title: string; detail?: string; quote?: string; raw?: string;
  // Present when a person can overrule the refusal. `page` means the whole-page
  // plan that was refused is still on disk and can be applied as it stands.
  adopt?: { kind: 'exclusion' | 'page'; role?: string; ids?: string[]; region?: number };
  manualTitle?: string;
  manual?: DecisionAccept;
}
export interface UnsentPage { key: string; page: number; reason: string }
export interface DecisionReport { adopted: DecisionEntry[]; refused: DecisionEntry[]; unsent: UnsentPage[]; total: number }

// The same proposal must resolve to the same key across a rebuild, so a human
// decision survives it. Page, source, kind, role and the quoted text are the
// identity; the array index the validator happened to use is not.
export function acceptKey(parts: { source: string; page: number; kind: string; role?: string; text?: string }) {
  return `${parts.source}|${parts.page}|${parts.kind}|${parts.role || ''}|${(parts.text || '').replace(/\s+/g, ' ').trim().slice(0, 60)}`;
}

function plain(decision: AiDecision, source: 'preflight' | 'visual'): { title: string; detail?: string } {
  const role = roleName(decision.role);
  const adopted = decision.verdict === 'adopted';
  const note = quote(decision.text) ? `“${quote(decision.text)}”` : '';
  const cause = explain(decision.reason);
  if (decision.code === 'exclusion') {
    return adopted
      ? { title: `把${role}移出了正文`, detail: `AI 判这一块是${role}，独立检查也确认了，已经从正文移到附属信息。原文一个字没删，完整文字在核对面板的附属信息里，随时能恢复。` }
      : { title: `想把${role}从正文删掉，我没同意`, detail: `AI 说${note || '这块内容'}是${role}，建议从正文里去掉。程序没同意：这段既可能是署名，也可能夹着正文该用的字，删掉就找不回来。按规矩只有确认是${role}才移出正文，所以先留着。` };
  }
  if (decision.code === 'heading') {
    return adopted
      ? { title: decision.reason.includes('级') ? `把这一行认成了${decision.reason.replace(/^.*?第\s*(\d)\s*级.*$/, '$1 级')}标题` : '把这一行认成了标题', detail: `AI 判断${note || '这一行'}是标题而不是正文，已按标题排版。标题字更大、进大纲，导出 Markdown 也是标题。` }
      : { title: '想改这行的标题层级，我没同意', detail: `AI 觉得${note || '这一行'}该按另一种标题层级排版，程序没有采用，保持原样。` };
  }
  if (decision.code === 'graphic') {
    return { title: '把这一块认成了图表', detail: `AI 判断${note || '这块内容'}是图表，已保留为原页图像，正文里不再重复它的文字，避免和图里的字打架。` };
  }
  if (decision.code === 'order') {
    return { title: '段落顺序排错了，这一页没用它的', detail: `${source === 'visual' ? '视觉核对' : '结构预审'}时 AI 把段落排成跨栏或者倒序，程序拦下来了：${cause}。这一页现在还是程序按文字坐标自己排的样子。` };
  }
  if (decision.code === 'columns') {
    return { title: '左右两栏被串着读了，这一页没用它的', detail: `AI 把左右两栏交替着读，段落会串在一起。${cause}，这一页保留程序自己排的结果。` };
  }
  if (decision.code === 'coverage') {
    return { title: '方案会漏字，这一页没用它的', detail: `${cause}。用下去就会丢文字，所以整页方案作废，这一页保留程序自己排的结果。` };
  }
  if (decision.code === 'issues') {
    return { title: 'AI 自己说这页看不准', detail: `模型报告这页画面有歧义：${cause}。程序没有采用它的判断，保留了原来的阅读稿。遇到这种页，建议对照 PDF 原页看一遍。` };
  }
  if (decision.verdict === 'rejected') {
    return { title: '整页方案没过检查，这一页用程序自己排的', detail: `AI 重新排了这一页，但没通过独立检查：${cause}。现有正文没有被替换。` };
  }
  return { title: adopted ? '按 AI 的判断处理了' : '没采用 AI 的判断', detail: cause };
}

function pageRejected(page: number, reason: string, source: 'preflight' | 'visual'): DecisionEntry {
  const cause = explain(reason);
  const exhausted = /达到本次.*上限/.test(reason || '');
  const replay = /此前已被独立检查否决/.test(reason || '');
  const title = exhausted ? '这一轮页数用完了，这页没送给 AI' : replay ? '上次同样的方案已经被否，这次没花钱重试' : '整页方案没过检查，这一页用程序自己排的';
  const detail = exhausted
    ? `这一轮只允许处理有限几页，这页排在队尾。没有发出请求，也没有花钱。现在看到的是程序按文字坐标自己排的版面，通常够用；想让它再看一遍，去核对面板点重新核对复杂版面。`
    : replay
      ? `这份 PDF、模型和设置都没变过，同样的输入会得到同样的结论，所以这页直接跳过，省下一次请求。上次为什么没过，展开下面的技术原因能看到。`
      : `AI 给这页重排了一版，被独立检查拦下来了：${cause}。现有正文没有被替换，这一页仍是程序自己排的。`;
  return {
    key: `${source}-page-${page}`, source, page, verdict: 'refused', title, detail, raw: reason,
    adopt: exhausted || replay ? undefined : { kind: 'page' },
    manualTitle: '这一页用了 AI 的方案',
  };
}

// New documents carry an explicit decision list. Documents imported before this
// record existed are reconstructed from what was already stored, so opening an
// old report costs nothing and shows the same three answers.
function fromDecisions(list: AiDecision[] = [], page: number, source: 'preflight' | 'visual'): DecisionEntry[] {
  return list
    .filter(decision => decision.scope !== 'region' || decision.code !== 'body')
    .map((decision, index) => {
      const text = plain(decision, source);
      const excerpt = quote(decision.text);
      const refused = decision.verdict !== 'adopted';
      const kind = decision.code === 'exclusion' ? 'exclusion' : 'page';
      return {
        key: `${source}-${page}-${decision.code}-${decision.role || ''}-${index}`, source, page,
        verdict: refused ? 'refused' : 'adopted', title: text.title, detail: text.detail, quote: excerpt,
        raw: decision.reason,
        adopt: refused && ['exclusion', 'plan', 'order', 'columns', 'coverage', 'issues', 'rejected'].includes(decision.code)
          ? { kind, role: decision.role, ids: decision.ids, region: decision.region }
          : undefined,
        manualTitle: decision.code === 'exclusion'
          ? `把${roleName(decision.role)}移出正文`
          : '这一页用了 AI 的方案',
      } as DecisionEntry;
    });
}

function preflightFallback(page: PreflightPage): DecisionEntry[] {
  if (page.status !== 'accepted') return [];
  const entries: DecisionEntry[] = [];
  for (const [index, region] of (page.regions || []).entries()) {
    if (!EXCLUDED.has(region.role)) continue;
    entries.push({ key: `preflight-region-${page.page}-${index}`, source: 'preflight', page: page.page, verdict: 'adopted',
      title: `把${roleName(region.role)}移出了正文`, detail: `AI 认为“${quote(region.text)}”是${roleName(region.role)}，已移到附属信息。原文仍在 PDF 与附属信息里。`, quote: quote(region.text) });
  }
  for (const [index, note] of (page.notes || []).entries()) {
    entries.push({ key: `preflight-note-${page.page}-${index}`, source: 'preflight', page: page.page, verdict: 'refused',
      title: '想把一处内容移出正文，没同意', detail: `${note}。程序认为排除依据不足，内容已经保留在正文里。这条是旧记录，没有留下坐标，无法在这里直接采纳；需要的话请先重建阅读稿。` });
  }
  return entries;
}

function visualFallback(page: VisualPage): DecisionEntry[] {
  if (!['accepted', 'retained'].includes(page.status)) return [];
  return (page.removed || []).map((item, index) => ({
    key: `visual-removed-${page.page}-${index}`, source: 'visual' as const, page: page.page, verdict: 'adopted' as const,
    title: `把${roleName(item.role)}移出了正文`, detail: `视觉核对时 AI 按原页图确认“${quote(item.text)}”是${roleName(item.role)}，已移到附属信息。`, quote: quote(item.text),
  }));
}

const UNSUPPLIED: Record<string, string> = {
  protected: '这页你已经改过或有批注，AI 不动它',
  excluded: '整页是披露或人员附录，直接移到附属信息',
  skipped: '本地规则已经能判断，这一页没花 AI 的钱',
};

export function decisionReport(doc: Document): DecisionReport {
  const adopted: DecisionEntry[] = [], refused: DecisionEntry[] = [], unsent: UnsentPage[] = [];
  const accepts = new Map((doc.decisionAccepts || []).map(item => [item.key, item]));
  const seen = new Set<string>();
  const push = (entry: DecisionEntry) => {
    // The human verdict lives beside the audit, never inside it: the record the
    // validators wrote stays true, and this only changes how it is presented.
    // Only a proposal that can be adopted carries a decision key: the same page
    // may show another refusal later (budget, replay) that must not inherit it.
    const manual = entry.adopt
      ? accepts.get(acceptKey({ source: entry.source, page: entry.page, kind: entry.adopt.kind, role: entry.adopt.role, text: entry.quote }))
      : undefined;
    const value = manual ? { ...entry, verdict: 'adopted' as const, manual, title: entry.manualTitle || entry.title } : entry;
    const signature = `${value.source}-${value.page}-${value.verdict}-${value.title}-${value.quote || ''}`;
    if (seen.has(signature)) return;
    seen.add(signature);
    (value.verdict === 'adopted' ? adopted : refused).push(value);
  };
  for (const page of doc.preflightAudit?.pages || []) {
    const entries = page.decisions?.length ? fromDecisions(page.decisions, page.page, 'preflight') : preflightFallback(page);
    entries.forEach(push);
    if (!page.decisions?.some(decision => decision.verdict === 'rejected') && page.status === 'local' && page.reason) push(pageRejected(page.page, page.reason, 'preflight'));
    const unsentReason = UNSUPPLIED[page.status];
    if (unsentReason) unsent.push({ key: `preflight-unsent-${page.page}`, page: page.page, reason: unsentReason });
  }
  for (const page of doc.visualAudit?.pages || []) {
    const entries = page.decisions?.length ? fromDecisions(page.decisions, page.page, 'visual') : visualFallback(page);
    entries.forEach(push);
    if (!page.decisions?.some(decision => decision.verdict === 'rejected') && ['local', 'fallback'].includes(page.status) && page.reason) push(pageRejected(page.page, page.reason, 'visual'));
    const unsentReason = UNSUPPLIED[page.status];
    if (unsentReason) unsent.push({ key: `visual-unsent-${page.page}`, page: page.page, reason: unsentReason });
  }
  const byPage = (a: { page: number }, b: { page: number }) => a.page - b.page;
  adopted.sort(byPage); refused.sort(byPage);
  return { adopted, refused, unsent: unsent.sort(byPage), total: adopted.length + refused.length };
}

export function decisionCount(doc: Document | null): number {
  return doc ? decisionReport(doc).total : 0;
}

function Card({ entry, onSource, onAdopt, onUndo, busy }: {
  entry: DecisionEntry; onSource: (page: number) => void;
  onAdopt: (entry: DecisionEntry) => void; onUndo: (entry: DecisionEntry) => void; busy: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const adopted = entry.verdict === 'adopted';
  const isPage = entry.adopt?.kind === 'page';
  return <article className={`decision-card ${adopted ? 'adopted' : 'refused'}`}>
    <button className="decision-head" onClick={() => onSource(entry.page)} title="对照 PDF 原页">
      <span className="decision-page">第 {entry.page} 页</span>
      <strong>{entry.title}</strong>
      {entry.manual && <em className="decision-tag">人工采纳</em>}
      <ChevronRight size={13} />
    </button>
    {entry.detail && <p>{entry.detail}</p>}
    {entry.quote && <blockquote><span className="decision-quote-label">涉及的文字</span>{entry.quote}</blockquote>}
    {(entry.raw || entry.manual?.warnings?.length) && <details className="decision-tech">
      <summary>技术原因</summary>
      {entry.raw && <p>{entry.raw}</p>}
      {entry.manual?.warnings?.map((warning, index) => <p className="decision-tech-note" key={index}>{warning}</p>)}
    </details>}
    <div className="decision-actions">
      <button className="text-link" onClick={() => onSource(entry.page)}>对照原页</button>
      {entry.manual
        ? <button className="text-link" disabled={busy} onClick={() => onUndo(entry)}>撤回，恢复原样</button>
        : entry.adopt && (asking
          ? <>
            <span className="decision-confirm">{isPage
              ? '会按 AI 的方案重排这一页，可能漏字或串行；改完可以撤回。'
              : '移出后正文不再显示这段，文字仍留在附属信息里，随时能恢复。'}</span>
            <button className="text-link strong" disabled={busy} onClick={() => { setAsking(false); onAdopt(entry); }}>确认执行</button>
            <button className="text-link" disabled={busy} onClick={() => setAsking(false)}>取消</button>
          </>
          : <button className="text-link strong" disabled={busy} onClick={() => setAsking(true)}>
            {isPage ? '强行采用这一页的 AI 方案' : '采纳 AI 的意见，移出正文'}
          </button>)}
    </div>
  </article>;
}

export function AiDecisionPanel({ doc, onSource, onAdopt, onUndo, busy }: {
  doc: Document; onSource: (page: number) => void;
  onAdopt: (entry: DecisionEntry) => void; onUndo: (entry: DecisionEntry) => void; busy: boolean;
}) {
  const report = decisionReport(doc);
  const nothing = !report.total && !report.unsent.length;
  const manualCount = [...report.adopted].filter(entry => entry.manual).length;
  return <div className="inspector-content decision-panel">
    <div className="panel-heading"><h3><Sparkles size={15} /> AI 判断</h3>{report.total > 0 && <span className="review-badge">{report.total} 条</span>}</div>
    <p className="quality-intro">这里回答三件事：AI 提了什么建议、程序有没有采用、为什么没采用。每条都能展开「技术原因」查原始报错；是采纳还是否决，最终由你定。</p>

    {nothing && <div className="quality-card"><CheckCheck size={17} /><p>这一篇还没有预审或视觉核对记录。导入 PDF 时会自动做一次，也可以在「更多」里点「AI 整理」重跑。</p></div>}

    {report.total > 0 && <div className="decision-summary">
      <div><strong>{report.total}</strong><span>AI 提了这些建议</span></div>
      <div><strong>{report.adopted.length}</strong><span>已生效</span></div>
      <div><strong>{report.refused.length}</strong><span>程序没采纳</span></div>
    </div>}

    {manualCount > 0 && <p className="decision-note">其中 {manualCount} 条是你自己决定采纳的。这类改动不影响原本的检查记录，撤回后完全回到执行前的样子。</p>}

    {report.adopted.length > 0 && <section className="decision-group">
      <h4><span className="decision-dot adopted" /> 已生效 · {report.adopted.length}</h4>
      {report.adopted.map(entry => <Card key={entry.key} entry={entry} onSource={onSource} onAdopt={onAdopt} onUndo={onUndo} busy={busy} />)}
    </section>}

    {report.refused.length > 0 && <section className="decision-group">
      <h4><span className="decision-dot refused" /> 程序没采纳 · {report.refused.length}</h4>
      <p className="decision-note">AI 提了，但独立检查拦下来了，正文因此保持原样。你可以逐条看理由，也可以不管检查、按自己的判断采纳。</p>
      {report.refused.map(entry => <Card key={entry.key} entry={entry} onSource={onSource} onAdopt={onAdopt} onUndo={onUndo} busy={busy} />)}
    </section>}

    {report.unsent.length > 0 && <section className="decision-group">
      <h4><X size={12} /> 没让 AI 看的页 · {report.unsent.length}</h4>
      <p className="decision-note">这些页没有花钱请求，结果来自本地规则或你已有的修改。</p>
      <ul className="decision-unsent">{report.unsent.map(item => <li key={item.key}><button onClick={() => onSource(item.page)}>第 {item.page} 页</button>{item.reason}</li>)}</ul>
    </section>}

    <p className="decision-footnote">预审负责整页怎么切分、哪些不算正文；视觉核对负责拿原页图确认复杂版面。两者的结论都只在你打开阅读稿后生效，原文 PDF 始终保留。你采纳的改动在「核对」里也能撤回，或者从历史版本恢复。</p>
  </div>;
}
