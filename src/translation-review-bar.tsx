import { useEffect, useRef, useState } from 'react';
import { Check, CheckCheck, ChevronLeft, ChevronRight, X } from 'lucide-react';
import type { TranslationReview } from './types';

export function TranslationReviewBar({ reviews, processing, canRetry, onAccept, onRetry, onSource, onAcceptAll, onDismiss }: {
  reviews: TranslationReview[]; processing: boolean; canRetry: boolean;
  onAccept: (id: string) => void; onRetry: (id: string) => void; onSource: (page: number) => void;
  onAcceptAll: () => void; onDismiss: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [bulk, setBulk] = useState(false);
  const [selected, setSelected] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const entryButton = useRef<HTMLButtonElement>(null);
  const previousIndex = useRef(0);
  const found = reviews.findIndex(item => item.id === selected);
  const index = found >= 0 ? found : Math.min(previousIndex.current, Math.max(0, reviews.length - 1));
  const item = reviews[index];
  useEffect(() => { previousIndex.current = index; }, [index]);
  useEffect(() => { if (open && item) dialog.current?.querySelector('.translation-review-dialog-body')?.scrollTo(0, 0); }, [open, item?.id]);
  useEffect(() => {
    if (open) dialog.current?.showModal();
    else if (dialog.current?.open) dialog.current.close();
  }, [open]);
  useEffect(() => { if (open && !reviews.length) setOpen(false); }, [open, reviews.length]);
  // A confirmation that outlives the list it describes would be misleading.
  useEffect(() => { if (!reviews.length) setBulk(false); }, [reviews.length]);
  const close = () => { setOpen(false); entryButton.current?.focus(); };
  return <>
    {!!reviews.length && <div className="translation-review-bar">
      <span><strong>待人工核对 {reviews.length} 段</strong><small>对照原文后，逐段采纳候选译文</small></span>
      <div className="translation-review-actions">
        {bulk ? <>
          <small className="bulk-warning">全部采纳不做逐段核对，采纳后仍建议对照原文检查数字与术语。</small>
          <button className="button secondary" disabled={processing} onClick={() => setBulk(false)}>取消</button>
          <button className="button primary" disabled={processing} onClick={() => { setBulk(false); onAcceptAll(); }}><CheckCheck size={15}/> 确认采纳 {reviews.length} 段</button>
        </> : <>
          <button className="text-link" disabled={processing} title="一次采纳列表中所有能采纳的候选译文" onClick={() => setBulk(true)}><CheckCheck size={14}/> 全部采纳</button>
          <button ref={entryButton} className="button primary" onClick={() => setOpen(true)}><Check size={15}/> 人工采纳</button>
        </>}
        <button className="banner-dismiss" aria-label="关闭待核对提示" title="关闭提示；右侧「核对」里仍可逐段处理" onClick={onDismiss}><X size={15}/></button>
      </div>
    </div>}
    <dialog ref={dialog} className="translation-review-dialog" aria-labelledby="translation-review-title" onCancel={event => { event.preventDefault(); close(); }} onClose={() => setOpen(false)}>
      <div className="translation-review-dialog-head"><h2 id="translation-review-title">人工核对译文</h2><button className="icon-button" aria-label="关闭人工核对" onClick={close}><X size={18}/></button></div>
      {item && <>
        <div className="translation-review-navigation">
          <button className="icon-button" aria-label="上一待核对段落" disabled={index === 0 || processing} onClick={() => setSelected(reviews[index - 1].id)}><ChevronLeft size={18}/></button>
          <select aria-label="选择待核对段落" value={item.id} disabled={processing} onChange={event => setSelected(event.target.value)}>{reviews.map((entry, i) => <option key={entry.id} value={entry.id}>{i + 1} / {reviews.length} · 第 {entry.page} 页 · {entry.id}</option>)}</select>
          <button className="icon-button" aria-label="下一待核对段落" disabled={index === reviews.length - 1 || processing} onClick={() => setSelected(reviews[index + 1].id)}><ChevronRight size={18}/></button>
        </div>
        <div className="translation-review-dialog-body">
          <p className="translation-review-notice">{item.reason}</p>
          <div className="translation-review-comparison"><section><h3>英文原文</h3><p>{item.source?.join('') || '未记录原文。'}</p></section><section><h3>候选译文</h3><p>{item.draft?.length ? item.draft.join('') : '未获得可用的完整候选译文，可手动重新翻译此段。'}</p></section></div>
        </div>
        <div className="translation-review-dialog-actions">
          <button className="text-link" onClick={() => { close(); onSource(item.page); }}>查看 PDF 原页</button>
          <button className="button secondary" disabled={processing || !canRetry} onClick={() => onRetry(item.id)}>重新翻译此段</button>
          <button className="button primary" disabled={processing || !item.draft?.length} onClick={() => onAccept(item.id)}><Check size={15}/> 采用此译文</button>
          <small>采纳后自动显示下一段；仅记录人工确认。</small>
        </div>
      </>}
    </dialog>
  </>;
}
