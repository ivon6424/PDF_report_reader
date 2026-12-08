import { useEffect, useState } from 'react';
import { AlertCircle, Cloud, FileText, HardDrive, LoaderCircle, X } from 'lucide-react';
import type { DocumentInfo, UsageStat } from './types';
import { formatBytes, formatDateTime, formatMoney, formatTokens } from './format';

const api = window.reader;

const usageLabels: { key: 'preflight' | 'visual' | 'organization' | 'translation'; label: string }[] = [
  { key: 'preflight', label: '结构预审' },
  { key: 'visual', label: '视觉核对' },
  { key: 'organization', label: 'AI 整理' },
  { key: 'translation', label: '翻译' },
];

function languageLabel(value: string): string {
  return value === 'chinese' ? '译文' : value === 'both' ? '原文+译文' : '原文';
}

function usageTotal(usage: DocumentInfo['usage']): { prompt: number; completion: number; cost: number; priced: boolean } {
  let prompt = 0, completion = 0, cost = 0, priced = false;
  for (const row of usageLabels) {
    const value: UsageStat | null = usage[row.key];
    if (!value) continue;
    prompt += value.prompt_tokens || 0;
    completion += value.completion_tokens || 0;
    if (value.cost?.priced) { cost += value.cost.total; priced = true; }
  }
  return { prompt, completion, cost, priced };
}

// Tokens without a single request cannot come from a priced run: the record was
// written before each task kept its own slot, so the price was overwritten and
// the number is gone. Say so instead of claiming the model has no price.
function usagePrice(value: UsageStat): string {
  if (value.cost?.priced) return `¥${formatMoney(value.cost.total)}`;
  if (!value.cost?.unpriced && !value.requests && (value.prompt_tokens || 0) > 0) return '记录不完整';
  return '未定价';
}

// A read-only summary of what the application knows about one document. Every
// number comes from data already stored on the document; opening this panel
// performs no processing and no model call.
export function DocumentInfoDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const [info, setInfo] = useState<DocumentInfo | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    void api.documentInfo(id).then(value => { if (live) setInfo(value); }).catch((reason: Error) => { if (live) setError(reason.message); });
    return () => { live = false; };
  }, [id]);

  useEffect(() => {
    const handle = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', handle);
    return () => document.removeEventListener('keydown', handle);
  }, [onClose]);

  const total = info ? usageTotal(info.usage) : null;

  return <div className="modal-backdrop" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="modal info-modal" role="dialog" aria-modal="true" aria-labelledby="info-title">
      <div className="modal-header"><h2 id="info-title">文档信息</h2><button aria-label="关闭文档信息" onClick={onClose}><X size={19}/></button></div>
      {error && <p className="notion-error"><AlertCircle size={15}/> {error}</p>}
      {!info && !error && <p className="settings-help"><LoaderCircle size={15} className="spin"/> 正在读取本地记录…</p>}
      {info && <>
        <div className="info-title"><FileText size={16}/><strong>{info.title}</strong><span>{info.sourceType === 'pdf' ? 'PDF' : info.sourceType === 'web' ? '网页' : 'Markdown'}</span></div>
        {info.webUrl && <p className="info-source">原文地址：<code>{info.webUrl}</code></p>}

        <div className="info-grid">
          <div><span>导入</span><strong>{formatDateTime(info.createdAt)}</strong></div>
          <div><span>最近修改</span><strong>{formatDateTime(info.updatedAt)}</strong></div>
          <div><span>最近阅读</span><strong>{formatDateTime(info.lastOpenedAt)}</strong></div>
          <div><span>转换引擎</span><strong>{info.engine || '—'}</strong></div>
        </div>

        <h3 className="info-heading">内容规模</h3>
        <div className="info-grid">
          <div><span>原页</span><strong>{info.pages}</strong></div>
          <div><span>表格</span><strong>{info.tables}</strong></div>
          <div><span>图形</span><strong>{info.figures}</strong></div>
          <div><span>OCR 页</span><strong>{info.ocrPages}</strong></div>
          <div><span>字数</span><strong>{formatTokens(info.characters)}</strong></div>
          <div><span>核对提示</span><strong>{info.warnings}</strong></div>
          <div><span>批注</span><strong>{info.comments}</strong></div>
          <div><span>历史版本</span><strong>{info.versions}</strong></div>
        </div>

        <h3 className="info-heading">翻译与整理</h3>
        {info.translation ? <div className="info-lines">
          <p>译文由 {info.translation.engine} 生成{info.translation.model ? ` · ${info.translation.model}` : ''} · {formatDateTime(info.translation.at)}</p>
          <p>共 {info.translation.segments} 段 · 自动通过 {info.translation.translated ?? '—'} 段 · 人工采纳 {info.translation.manual} 段 · 待核对 {info.translation.review} 段 · 未处理 {info.translation.pending} 段</p>
          {info.translation.stale && <p className="info-note">译文对应较早的原文版本，按各自保存的内容保留。</p>}
        </div> : <p className="settings-help">尚未翻译。</p>}
        {info.organization && <p className="settings-help">最近一次 AI 整理：{info.organization.engine}{info.organization.model ? ` · ${info.organization.model}` : ''} · {formatDateTime(info.organization.at)}</p>}

        {total && (total.prompt || total.completion) > 0 && <>
          <h3 className="info-heading">用量与费用（最近一次各任务）</h3>
          {usageLabels.map(row => {
            const value = info.usage[row.key];
            if (!value || (!value.prompt_tokens && !value.completion_tokens)) return null;
            return <div className="usage-row" key={row.key}><span>{row.label}</span><span title={`输入 ${value.prompt_tokens} · 输出 ${value.completion_tokens} tokens`}>{formatTokens(value.prompt_tokens)} in / {formatTokens(value.completion_tokens)} out</span><strong title={usagePrice(value) === '记录不完整' ? '该记录写于费用按任务分开记帐之前，请求数与价格已被覆盖，token 数仍然真实' : undefined}>{usagePrice(value)}</strong></div>;
          })}
          <div className="usage-row total"><span>合计</span><span>{formatTokens(total.prompt)} in / {formatTokens(total.completion)} out</span><strong>{total.priced ? `¥${formatMoney(total.cost)}` : '—'}</strong></div>
          <p className="usage-note">按 DeepSeek 官方价目估算，规则与核对面板一致。</p>
        </>}

        <h3 className="info-heading"><Cloud size={13}/> Notion 发布</h3>
        {info.publishes.length ? info.publishes.map(item => <div className="info-publish" key={item.id}>
          <span>{formatDateTime(item.at)} · {item.mode === 'subpage' ? '子页' : '追加'} · {languageLabel(item.language)} · {item.blocks} 块</span>
          <a href={item.url} onClick={event => { event.preventDefault(); void api.openNotionPage(item.url); }}>{item.url}</a>
        </div>) : <p className="settings-help">尚未发布到 Notion。</p>}

        <h3 className="info-heading"><HardDrive size={13}/> 存储</h3>
        <div className="info-grid">
          <div><span>文档目录</span><strong>{formatBytes(info.bytes)}</strong></div>
          <div><span>原始 PDF</span><strong>{formatBytes(info.pdfBytes)}</strong></div>
        </div>
        {info.tags.length > 0 && <p className="settings-help">标签：{info.tags.join(' · ')}</p>}
      </>}
    </div>
  </div>;
}
