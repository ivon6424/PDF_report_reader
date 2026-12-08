import { useEffect, useRef, useState } from 'react';
import { Send, Sparkles, Trash2, Check, Undo2, MessageSquare, BookmarkPlus } from 'lucide-react';
import type { ChatMessage, ChatScope, ChatCitation, Language, LineMergePreview, SelectionContext } from './types';
export function ChatPanel({messages,selection,language,busy,processing,configured,onAsk,onApply,onUndo,onClear,onLocate,onSaveNote,onSettings,onMergePreview,onMergeApply,onInform}: {
  messages:ChatMessage[];selection:SelectionContext;language:Language;busy:boolean;processing:boolean;configured:boolean;
  onAsk:(message:string,scope:ChatScope,action:'ask'|'edit',language:Language)=>void;
  onApply:(message:ChatMessage,ids:string[])=>void;onUndo:(message:ChatMessage)=>void;onClear:()=>void;
  onLocate:(citation:ChatCitation,language:Language)=>void;onSaveNote:(message:ChatMessage)=>void;onSettings:()=>void;
  onMergePreview:(language:Language)=>Promise<LineMergePreview>;
  onMergeApply:(language:Language,sourceHash:string)=>void;
  onInform:(message:string)=>void;
}) {
  const [input,setInput]=useState(''),[scope,setScope]=useState<ChatScope>('document'),[action,setAction]=useState<'ask'|'edit'>('ask');
  const [chosen,setChosen]=useState<Record<string,string[]>>({});
  const [merge,setMerge]=useState<LineMergePreview|null>(null),[readingMerge,setReadingMerge]=useState(false);
  const end=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(selection.quote){setScope('selection');}},[selection.quote]);
  useEffect(()=>{end.current?.scrollIntoView({block:'nearest'});},[messages.length]);
  function submit() { if(!input.trim()||processing)return;onAsk(input.trim(),scope,action,scope==='selection'?selection.language:language);setInput(''); }
  async function planMerge() {
    if(readingMerge)return;
    setReadingMerge(true);
    try {
      const value=await onMergePreview(language);
      if(!value.paragraphs.length) { setMerge(null); onInform('没有可以按标点确定的句中断行；其余交给 AI 判断。'); return; }
      setMerge(value);
    } catch(error) { onInform((error as Error).message); }
    finally { setReadingMerge(false); }
  }
  const column=language==='english'?'原文':'译文';
  // A rewrite replaces the words themselves, so it starts unticked: the reader
  // has to tick it once before that paragraph can be overwritten.
  const chosenFor=(message:ChatMessage)=>chosen[message.id]??message.edits!.filter(edit=>edit.kind!=='rewrite').map(edit=>edit.id);
  return <div className="chat-panel">
    <div className="panel-heading"><h3><Sparkles size={16}/> 文档助手</h3><button className="icon-button" aria-label="清空对话" disabled={busy||!messages.length} onClick={onClear}><Trash2 size={15}/></button></div>
    <div className="chat-messages" aria-live="polite">
      {!messages.length&&<div className="chat-welcome"><MessageSquare size={28}/><h4>边读，边问</h4><p>理解观点、解释段落，或提出修改。回答带原文引用，修改先预览。</p>{['总结这篇文档的主要观点','作者的核心论据是什么？'].map(text=><button className="chat-suggestion" key={text} disabled={busy} onClick={()=>{setInput(text);setScope('document');setAction('ask');}}>{text}</button>)}</div>}
      {messages.map(message=><article key={message.id} className={'chat-message '+message.role}>
        <div className="chat-meta">{message.role==='user'?'你':'文档助手'} <span>{message.language==='english'?'原文':'译文'}{message.model?' · '+message.model:''}</span></div>
        <div className="chat-text">{message.text}</div>
        {message.coverage&&<p className="chat-coverage">{message.coverage.method} · {message.coverage.includedBlocks}/{message.coverage.selectedBlocks} 个文字块{message.coverage.truncated?' · 仅检索相关段落':''}{message.coverage.failed?' · 第 '+(message.coverage.failedParts||[]).join('、')+' 部分未生成修改':''}{message.coverage.hasImages?' · 图片内文字未读取':''}</p>}
        {!!message.citations?.length&&<div className="chat-citations">{message.citations.map((citation,i)=><button key={i} title={citation.quote} onClick={()=>onLocate(citation,message.language)}>第 {citation.page} 页 · 引用 {i+1}</button>)}</div>}
        {message.selectionFormat && <div className="chat-edits"><strong>{message.undone ? '选区整理已撤销' : message.appliedIds?.length ? '选区整理已应用' : '选区无需修改'}</strong>{message.edits?.map(edit => <details className="edit-preview" key={edit.id}><summary>{edit.reason}</summary><div className="edit-before"><small>修改前</small>{edit.before}</div><div className="edit-after"><small>修改后</small>{edit.after}</div></details>)}{!!message.appliedIds?.length && !message.undone && <button className="button secondary" disabled={busy} onClick={() => onUndo(message)}><Undo2 size={14}/> 撤销本次整理</button>}</div>}
        {!message.selectionFormat && !!message.edits?.length&&<div className="chat-edits"><strong>{message.appliedIds?.length?'修改已应用':message.undone?'修改已撤销':'修改预览 · '+message.edits.length+' 处'}</strong>{message.edits.map(edit=><details className={'edit-preview'+(edit.kind==='rewrite'?' needs-confirm':'')} key={edit.id} open>
          <summary><input type="checkbox" aria-label={'选择修改 '+edit.id} disabled={busy||!!message.appliedIds?.length} checked={chosenFor(message).includes(edit.id)} onClick={e=>e.stopPropagation()} onChange={e=>{const next=e.target.checked?[...chosenFor(message),edit.id]:chosenFor(message).filter(id=>id!==edit.id);setChosen({...chosen,[message.id]:next});}}/>{edit.structure&&<em className="edit-structure">{edit.structure}</em>}{edit.reason}</summary>
          {!!edit.warnings?.length&&<p className="edit-warning">需核对：{edit.warnings.map(item=>item.message).join('；')}</p>}
          <div className="edit-before"><small>修改前</small>{edit.before}</div><div className="edit-after"><small>{edit.structure?'调整后':'修改后'}</small>{edit.after}</div></details>)}
          {!!message.mirrorSkipped?.length&&<p className="edit-warning">译文侧未同步：{message.mirrorSkipped.join('；')}。可在中文栏单独调整。</p>}
          {!message.appliedIds?.length?<button className="button primary" disabled={busy||!chosenFor(message).length} onClick={()=>onApply(message,chosenFor(message))}><Check size={14}/> {message.edits.some(e=>e.kind==='rewrite')?'确认并应用（含文字改写）':message.edits.some(e=>e.structure)?'同意并应用格式调整':'应用所选修改'}</button>:<button className="button secondary" disabled={busy} onClick={()=>onUndo(message)}><Undo2 size={14}/> 撤销本次修改</button>}
        </div>}
        {message.role==='assistant'&&<button className="text-button save-answer" disabled={busy} onClick={()=>onSaveNote(message)}><BookmarkPlus size={13}/> 保存为备注</button>}
      </article>)}<div ref={end}/>
    </div>
    <form className="chat-composer" onSubmit={e=>{e.preventDefault();submit();}}>
      {!configured&&<div className="chat-config"><span>配置 AI API 后即可提问和修改</span><button type="button" className="text-link" onClick={onSettings}>打开设置</button></div>}
      {scope==='selection'&&<div className="selection-quote">{selection.quote?selection.quote.slice(0,160):'请先在正文中选中文字'}</div>}
      {merge&&<div className="merge-confirm">
        <p>将合并 {merge.paragraphs.length} 处句中断行：{merge.paragraphsBefore} 段 → {merge.paragraphsAfter} 段。只处理标点能确定的换行，应用前会保存版本。</p>
        <div className="merge-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={()=>setMerge(null)}>取消</button>
          <button type="button" className="button primary" disabled={busy} onClick={()=>{const plan=merge;setMerge(null);onMergeApply(language,plan.sourceHash);}}><Check size={14}/> 合并{column}断行</button>
        </div>
      </div>}
      <div className="chat-options"><select aria-label="对话范围" value={scope} onChange={e=>setScope(e.target.value as ChatScope)}><option value="selection">选中文字</option><option value="chapter">当前章节</option><option value="document">整篇文档</option></select><select aria-label="对话操作" value={action} onChange={e=>setAction(e.target.value as 'ask'|'edit')}><option value="ask">内容问答</option><option value="edit">提出修改</option></select><span>{(scope==='selection'?selection.language:language)==='english'?'英文原文':'中文译文'}</span></div>
      <textarea aria-label="AI 对话输入" placeholder={action==='edit'?'描述你希望修改的内容…':'对这份文档有什么疑问？'} maxLength={6000} value={input} onChange={e=>setInput(e.target.value)} disabled={busy} onKeyDown={e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();submit();}}}/>
      <div className="chat-send"><span>Ctrl + Enter 发送 · 对话保存在本地</span><button className="button primary" type="submit" disabled={processing||!configured||!input.trim()||scope==='selection'&&!selection.quote}><Send size={14}/> {processing?'处理中':'发送'}</button></div>
      <button type="button" className="text-button line-merge-trigger" disabled={busy||readingMerge} onClick={()=>void planMerge()}>{readingMerge?'正在分析断行…':'合并'+column+'断行（本地，不调用 AI）'}</button>
    </form>
  </div>;
}
