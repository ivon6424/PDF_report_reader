import { useState } from 'react';
import { Check, LoaderCircle, Languages } from 'lucide-react';
import type { AiSettings, AiSettingsInput, ReasoningEffort } from './types';

// OpenCode Zen routes each model family to a different wire format, and this
// application only implements OpenAI-compatible /chat/completions. The list is
// therefore limited to the DeepSeek models served on that plane; GPT and Claude
// families are reached through /responses and /messages and are not supported.
//
// The address points at the Go subscription plane. The sibling /zen/v1 endpoint
// is pay-as-you-go and draws from a prepaid balance, which reports an empty
// balance to a subscriber who never put money there — the subscription credit
// lives on this plane only, so this is the one the application targets.
const XAI_BASE = 'https://api.x.ai/v1';
const XAI_PRESET = 'grok-4.3';
const OPENCODE_BASE = 'https://opencode.ai/zen/go/v1';
const OPENCODE_PRESET = 'deepseek-v4.1-flash';
const PRESETS: Record<string, { id: string; label: string }[]> = {
  deepseek: [{ id: 'deepseek-flash', label: 'Flash · deepseek-flash' }, { id: 'deepseek-v4-pro', label: 'V4 Pro · deepseek-v4-pro' }],
  xai: [{ id: XAI_PRESET, label: 'Grok 4.3 · 快速多模态 (1M)' }, { id: 'grok-4.7', label: 'Grok 4.7 · 旗舰多模态' }],
  opencode: [{ id: OPENCODE_PRESET, label: 'DeepSeek V4.1 Flash · 快' }, { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro · 强' }],
  custom: [],
};

export function AiSettingsForm({ config, onSaved }: { config: AiSettings | null; onSaved: (value: AiSettings) => void }) {
  const [draft, setDraft] = useState<AiSettingsInput>(() => ({
    enabled: config?.enabled ?? true, provider: config?.provider || 'deepseek',
    baseUrl: config?.baseUrl || 'https://api.deepseek.com', model: config?.model || 'deepseek-flash',
    visionMode:config?.visionMode??'auto',visionModel:config?.visionModel??'',visionMaxPages:config?.visionMaxPages??40,
    reasoningEffort: config?.reasoningEffort ?? (config?.provider === 'custom' ? 'default' : 'none'), maxTokens: config?.maxTokens ?? 8192, timeoutSeconds: config?.timeoutSeconds ?? 180,
    formatInstructions: config?.formatInstructions ?? '', translationInstructions: config?.translationInstructions ?? '', glossary: config?.glossary ?? '', strictValidation: config?.strictValidation ?? true, structuredOutput: config?.structuredOutput ?? 'json', lineHeight: config?.lineHeight ?? 1.8, paragraphSpacing: config?.paragraphSpacing ?? 1,
    translationThinking: config?.translationThinking ?? 'follow'
  }));
  const [customModel, setCustomModel] = useState(() => {
    const presets = PRESETS[config?.provider || 'deepseek'] || [];
    return !presets.some(preset => preset.id === (config?.model || 'deepseek-flash'));
  });
  const [key, setKey] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  async function save(test: boolean|'vision' = false) {
    setPending(true); setMessage(''); setFailed(false);
    try {
      const value = await window.reader.saveAiSettings({ ...draft, apiKey: key });
      setKey(''); setDraft(value); onSaved(value);
      if (test) {
        const result = await (test==='vision'?window.reader.testVision():window.reader.testAi());
        setMessage(result.message + ' · ' + result.model);
      } else setMessage(value.enabled ? 'AI 设置已保存。导入 PDF 时自动整理，翻译使用当前模型。' : '已切换为本地离线模式。');
    } catch (error) { setFailed(true); setMessage((error as Error).message); }
    finally { setPending(false); }
  }
  async function clearKey() {
    setPending(true); setMessage(''); setFailed(false);
    try {
      const value = await window.reader.saveAiSettings({ ...draft, enabled: false, clearKey: true });
      setKey(''); setDraft({ ...draft, enabled: false }); onSaved(value); setMessage('密钥已清除，已切换为本地离线模式。');
    } catch (error) { setFailed(true); setMessage((error as Error).message); }
    finally { setPending(false); }
  }
  return <form className="settings-section ai-settings" onSubmit={event => { event.preventDefault(); void save(); }}>
    <h3><Languages size={17}/> AI 整理与翻译</h3>
    <label className="ai-field">处理方式<select aria-label="处理方式" value={draft.enabled ? 'ai' : 'local'} disabled={pending} onChange={event => setDraft({ ...draft, enabled: event.target.value === 'ai' })}>
      <option value="ai">AI API · 自动整理 PDF 与英译中</option><option value="local">本地离线 · 规则排版与免费翻译</option>
    </select></label>
    <label className="ai-field">服务商<select aria-label="AI 服务商" disabled={pending} value={draft.provider} onChange={event => {
      const provider = event.target.value as 'deepseek' | 'xai' | 'opencode' | 'custom';
      setCustomModel(provider === 'custom');
      // Each provider starts from a combination this application can actually
      // serve: DeepSeek defaults to no deliberation (cheapest and required by
      // its own endpoint), xAI/OpenCode default to "not specified" so each
      // model uses its native reasoning behavior unless explicitly overridden.
      setDraft({ ...draft, provider, reasoningEffort: provider === 'deepseek' ? 'none' : 'default', ...(provider === 'deepseek' ? { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' } : {}), ...(provider === 'xai' ? { baseUrl: XAI_BASE, model: XAI_PRESET } : {}), ...(provider === 'opencode' ? { baseUrl: OPENCODE_BASE, model: OPENCODE_PRESET } : {}) });
    }}>
      <option value="deepseek">DeepSeek 官方 API</option><option value="xai">xAI 官方 API · Grok</option><option value="opencode">OpenCode Zen · DeepSeek</option><option value="custom">其他 OpenAI 兼容 API</option>
    </select></label>
    <label className="ai-field">API 地址<input aria-label="API 地址" type="url" value={draft.baseUrl} disabled={pending || draft.provider === 'opencode'} spellCheck={false} onChange={event => setDraft({ ...draft, baseUrl: event.target.value })} placeholder="https://api.deepseek.com"/></label>
    {draft.provider === 'opencode' && <p className="settings-help">OpenCode 的地址由程序固定为 Go 订阅线路的网关根地址：密钥与网关绑定，换地址必然失效，因此不开放编辑。需要其他地址请改选“其他 OpenAI 兼容 API”。</p>}
    <label className="ai-field">选择模型<select aria-label="选择模型" value={customModel ? '__custom' : draft.model} disabled={pending} onChange={event => {
      const custom = event.target.value === '__custom'; setCustomModel(custom);
      if (!custom) setDraft({ ...draft, model: event.target.value });
    }}>
      {(PRESETS[draft.provider] || []).map(preset => <option key={preset.id} value={preset.id}>{preset.label}</option>)}
      <option value="__custom">自定义模型名称…</option>
    </select></label>
    {draft.provider === 'xai' && <p className="settings-help">xAI Grok 4.3 与 Grok 4.7 原生支持文本与 PDF 原页图像输入，下方“视觉模型”留空即可沿用当前所选模型。“服务默认”沿用各模型原生推理行为（注意：grok-4.7 不支持“关闭思考 / none”）。密钥可在 console.x.ai 获取。</p>}
    {draft.provider === 'opencode' && <p className="settings-help">OpenCode Zen 是网关：GPT 与 Claude 系模型走各自的原生线路，本应用只实现 OpenAI 兼容的 /chat/completions，因此清单里只有该线路上的 DeepSeek 模型。此处固定使用 Go 订阅线路（/zen/go/v1），扣会员额度，不走控制台的预充值余额；若仍提示余额不足，多半是订阅到期或该模型不在订阅范围内。带 -free 后缀的模型仅供 OpenCode 客户端使用，第三方 API 调用会直接被拒绝。</p>}
    {customModel && <label className="ai-field">模型名称<input aria-label="模型名称" value={draft.model} disabled={pending} spellCheck={false} onChange={event => setDraft({ ...draft, model: event.target.value })} placeholder="填写服务商的模型 ID"/></label>}
    <div className="ai-options">
      <label className="ai-field">思考强度<select aria-label="思考强度" value={draft.reasoningEffort} disabled={pending || !draft.enabled} onChange={event => {
        const reasoningEffort = event.target.value as ReasoningEffort;
        setDraft({ ...draft, reasoningEffort, ...(!['none', 'default'].includes(reasoningEffort) && (draft.maxTokens || 8192) < 32768 ? { maxTokens: 32768 } : {}) });
      }}>
        {draft.provider !== 'deepseek' && <option value="default">服务默认 · 不指定强度</option>}
        <option value="none">关闭思考 · 更快</option>
        {draft.provider !== 'deepseek' && <option value="minimal">最低 · minimal</option>}
        <option value="low">低 · low</option>
        {draft.provider !== 'deepseek' && <option value="medium">中 · medium</option>}
        <option value="high">高 · high</option>
        {draft.provider !== 'deepseek' && <option value="xhigh">很高 · xhigh</option>}
        <option value="max">最高 · max</option>
      </select></label>
      <label className="ai-field">翻译思考<select aria-label="翻译思考" value={draft.translationThinking ?? 'follow'} disabled={pending || !draft.enabled} onChange={event => setDraft({ ...draft, translationThinking: event.target.value as 'follow' | 'off' })}>
        <option value="follow">跟随上方思考强度</option>
        <option value="off">关闭 · 更快更省（校验不变）</option>
      </select></label>
      <label className="ai-field">输出长度上限<input aria-label="输出长度上限" type="number" min={1024} max={131072} step={1} value={draft.maxTokens} disabled={pending || !draft.enabled} onChange={event => setDraft({ ...draft, maxTokens: Number(event.target.value) })}/></label>
      <label className="ai-field">请求等待时间（秒）<input aria-label="请求等待时间" type="number" min={30} max={900} step={1} value={draft.timeoutSeconds} disabled={pending || !draft.enabled} onChange={event => setDraft({ ...draft, timeoutSeconds: Number(event.target.value) })}/></label>
    </div>
    <p className="settings-help">较高思考强度通常需要更久、消耗更多额度。启用思考时自动将输出上限提高到至少 32768 token，可再手动调整；上限是每批预算，包含服务商计入的思考文字，不会要求模型缩写文章。第三方服务（含 OpenCode Zen）由程序原样发送所选强度，网关是否透传给上游模型、可用档位及上限均以服务商为准；不确定时选“服务默认”，该档位不发送思考强度字段。</p>
    <p className="settings-help">翻译思考可单独关闭：翻译是受约束任务，数字、币种、术语、结构与片段对应仍由本机逐条校验，不合格片段进入核对面板而非直接写入正文。关闭后单篇翻译通常快 2-3 倍、消耗显著下降，语义判断留给模型一次成型；若你要求最高语义稳妥度，保持“跟随上方思考强度”。该选项只影响翻译，不影响 PDF 结构预审与 AI 整理。</p>
    <p className="settings-help">翻译直接使用当前英文阅读稿，不再请求模型重新整理段落。版面调整请单独使用“AI 整理”。翻译会复用通过校验的片段缓存；网络暂时不可用时保存进度并显示继续入口。术语、翻译要求和数字校验继续生效。</p>

    <details className="ai-format-settings" open>
      <summary>PDF 结构预审与版面核对</summary>
      <label className="ai-field">原页核对<select aria-label="原页核对" value={draft.visionMode} disabled={pending} onChange={e=>setDraft({...draft,visionMode:e.target.value as 'auto'|'off'})}><option value="auto">自动 · 全篇结构预审</option><option value="off">关闭 · 仅使用本地版面判断</option></select></label>
      <label className="ai-field">视觉模型<input aria-label="视觉模型" value={draft.visionModel} disabled={pending} onChange={e=>setDraft({...draft,visionModel:e.target.value})} placeholder={draft.provider==='deepseek'?'留空使用 deepseek-flash':draft.provider==='xai'?'留空沿用当前 Grok 多模态模型':'填写该线路确实支持图片输入的模型名称'}/></label>
      <label className="ai-field">每次预审新页上限<input aria-label="每次预审新页上限" type="number" min={1} max={200} value={draft.visionMaxPages} disabled={pending} onChange={e=>setDraft({...draft,visionMaxPages:Number(e.target.value)})}/></label>
      <p className="settings-help">沿用上方 API 地址和密钥。只把程序自己拿不准的页送审：首页、检测到两栏的页、页顶带作者联系方式的页；同一版面签名已被独立采纳两次的页不再送审。分批预审结构，再由程序按原文字坐标重建；确认的非正文区域跳过后续处理，方法、数据和图表说明保留。通过页面复用缓存，未通过页面保留本地阅读稿；通过后该页不再进入原页视觉复核，额外视觉复核为 2–3 次请求。DeepSeek 预审使用低推理强度减少开销。视觉模型留空即不启用本项，仅使用本地版面判断；填写前请先点下方「保存并测试图片识别」，确认这条线路确实接受图片输入。已有编辑和批注的页面保留当前内容。</p>
      <button className="button secondary" type="button" disabled={pending||!draft.enabled||draft.visionMode==='off'||!(key.trim()||config?.keyConfigured)} onClick={()=>void save('vision')}>保存并测试图片识别</button>
    </details>
    <details className="ai-format-settings" open>
      <summary>格式、术语与校验</summary>
      <p className="settings-help">完整翻译、原文覆盖和表格结构始终受保护。补充要求用于指导模型，自动校验负责下述可检查规则；已有文档需再次整理或翻译才会应用新规则。</p>
      <label className="ai-field">整理补充要求<textarea aria-label="整理补充要求" rows={3} maxLength={6000} value={draft.formatInstructions} disabled={pending} onChange={event => setDraft({ ...draft, formatInstructions: event.target.value })} placeholder="例如：保留独立图题和来源行，只有章节标题使用标题层级。"/></label>
      <label className="ai-field">翻译补充要求<textarea aria-label="翻译补充要求" rows={3} maxLength={6000} value={draft.translationInstructions} disabled={pending} onChange={event => setDraft({ ...draft, translationInstructions: event.target.value })} placeholder="例如：使用严谨的研究报告语气，保留机构名称的英文。"/></label>
      <label className="ai-field">术语表<textarea aria-label="术语表" rows={4} maxLength={12000} value={draft.glossary} disabled={pending} onChange={event => setDraft({ ...draft, glossary: event.target.value })} placeholder={'yield = 收益率\nbasis point = 基点'}/></label>
      <p className="settings-help">每行“英文术语 = 指定译法”，最多 100 条。普通写法为必选译法；在行首加“? ”可设为偏好，例如“? yield = 收益率”，未采用时仅提示、不重译。多义词请使用更具体的短语。</p>
      <label className="ai-field">数字与标识校验<select aria-label="数字与标识校验" value={draft.strictValidation ? 'strict' : 'warn'} disabled={pending} onChange={event => setDraft({ ...draft, strictValidation: event.target.value === 'strict' })}>
        <option value="strict">严格 · 异常阻止保存（推荐）</option><option value="warn">提示 · 保存译文并列出异常</option>
      </select></label>
      <label className="ai-field">输出约束<select aria-label="输出约束" value={draft.structuredOutput} disabled={pending} onChange={event => setDraft({ ...draft, structuredOutput: event.target.value as 'json' | 'schema' })}>
        <option value="json">兼容 JSON · 程序校验</option><option value="schema">严格结构化 · 服务商须支持 JSON Schema</option>
      </select></label>
      <p className="settings-help">自动纠错已关闭：外观问题本机处理；存疑译文保留并提示；明确检查失败的段落保留英文，并保存候选供核对。只有点击“重新翻译此段”才会再请求一次，网络或输出异常也不会自动重复请求。仅样式片段无法对应时可使用普通文字，段落、表格和链接边界仍受保护。严格结构化不被服务商支持时会报错。自动检查不能证明语义完全正确。</p>
      <div className="ai-options">
        <label className="ai-field">正文行距<input aria-label="正文行距" type="number" min={1.3} max={2.6} step={0.1} value={draft.lineHeight} disabled={pending} onChange={event => setDraft({ ...draft, lineHeight: Number(event.target.value) })}/></label>
        <label className="ai-field">段间距（倍字号）<input aria-label="段间距" type="number" min={0} max={2} step={0.1} value={draft.paragraphSpacing} disabled={pending} onChange={event => setDraft({ ...draft, paragraphSpacing: Number(event.target.value) })}/></label>
      </div>
      <p className="settings-help">显示参数保存后立即生效，不触发 API 调用，不改变 Markdown 结构；导出的 .md 在其他阅读器中使用其自身样式。</p>
    </details>
    <label className="ai-field">API 密钥<input aria-label="API 密钥" type="password" autoComplete="off" spellCheck={false} value={key} disabled={pending} onChange={event => setKey(event.target.value)} placeholder={config?.keyConfigured && draft.baseUrl === config.baseUrl ? '已加密保存；留空保留现有密钥' : '粘贴服务商提供的 API Key'}/></label>
    <p className="settings-help">API 模式会发送文档文字、表格文字及排版位置；启用原页核对时还会发送所选复杂页图片（可能含作者信息）。费用按服务商规则计收。图表仍以原图呈现。密钥通过 Windows 系统加密保存，不包含在文档导出或备份中。更换 API 地址需重新填写密钥。</p>
    <div className="settings-buttons ai-buttons"><button className="button primary" type="submit" disabled={pending}>{pending ? <LoaderCircle size={14} className="spin"/> : <Check size={14}/>} 保存 AI 设置</button>
      <button className="button secondary" type="button" disabled={pending || !(key.trim() || config?.keyConfigured)} onClick={() => void save(true)}>保存并测试连接</button>
      {config?.keyConfigured && <button className="button secondary" type="button" disabled={pending} onClick={() => void clearKey()}>清除密钥</button>}
      {pending && <button className="text-button" type="button" onClick={() => void window.reader.cancelAi()}>取消测试</button>}
    </div>
    {message && <p className={failed ? 'inline-alert' : 'ai-success'} role="status">{message}</p>}
  </form>;
}
