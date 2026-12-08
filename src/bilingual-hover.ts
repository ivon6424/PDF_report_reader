import { useEffect, type RefObject } from 'react';
import type { Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { blocks, markFocus, markMirror, pairBlocks, structure, type Block } from './bilingual-highlight';
import { mirrorRanges } from './mark-sync';
import type { Language } from './types';

// Bilingual reading keeps two independent scroll areas. The pointer says which
// paragraph is being read; the other column answers with the same paragraph
// framed, and a selected sentence tints its counterpart. Everything here is
// visual: no edit is made, and scrolling is only ever nudged when the partner
// paragraph is not already readable.
export function useBilingualHighlight(editors: RefObject<Partial<Record<Language, Editor>>>, enabled: boolean, documentId: string | undefined, revision: number) {
  useEffect(() => {
    if (!enabled) return;
    const root = document.querySelector<HTMLElement>('.reading-columns');
    if (!root) return;
    const panels = Array.from(root.querySelectorAll<HTMLElement>('.reading-paper'));

    let pair: [Block, Block] | undefined;
    let shown: (Block | undefined)[] = [];
    let cachedDocs: ProseMirrorNode[] = [];
    let cachedEditors: Editor[] = [];
    let pairs = new Map<HTMLElement, [Block, Block]>();
    let pointer: { x: number; y: number } | undefined;
    let pending: { x: number; y: number } | undefined;
    let dragging = false;
    let frame = 0;
    let alignTimer = 0;
    let mirrorTimer = 0;
    let programmatic = 0;
    let lastMirror = '';
    const bound: Editor[] = [];

    // Replacing a range overwrites the previous decoration, so moving from
    // paragraph A to B never blanks both columns on the way. That blank frame —
    // clearing in one transaction and repainting in the next — was the flicker.
    const show = (next: [Block, Block] | undefined) => {
      const wanted: (Block | undefined)[] = next ? [next[0], next[1]] : [undefined, undefined];
      if (shown[0] === wanted[0] && shown[1] === wanted[1]) return;
      shown = wanted;
      cachedEditors.forEach((editor, index) => markFocus(editor, wanted[index]));
    };

    const stamp = (editor: Editor) => `${editor.state.doc.content.size}:${editor.state.selection.from}:${editor.state.selection.to}`;
    const refreshMirror = () => {
      const english = editors.current.english, chinese = editors.current.chinese;
      if (!english || !chinese || english.isDestroyed || chinese.isDestroyed) return;
      const source = !english.state.selection.empty ? english : !chinese.state.selection.empty ? chinese : null;
      const target = source === english ? chinese : source === chinese ? english : null;
      if (!source || !target) {
        if (!lastMirror) return;
        lastMirror = '';
        markMirror(english, []); markMirror(chinese, []);
        return;
      }
      const key = stamp(source);
      if (key === lastMirror) return;
      lastMirror = key;
      markMirror(source, []);
      markMirror(target, mirrorRanges(source, target));
    };
    // Selection updates fire on every mouse step while dragging, and mapping a
    // whole document each time would drop frames. The mirror is computed once
    // the hand stops, which is also when it becomes useful.
    const scheduleMirror = () => {
      clearTimeout(mirrorTimer);
      mirrorTimer = window.setTimeout(refreshMirror, 60);
    };
    const onSelection = () => { if (!dragging) scheduleMirror(); };

    const bind = (editor: Editor) => {
      if (bound.includes(editor)) return;
      bound.push(editor);
      editor.on('selectionUpdate', onSelection);
    };
    const ensure = () => {
      const english = editors.current.english, chinese = editors.current.chinese;
      if (!english || !chinese || english.isDestroyed || chinese.isDestroyed) return false;
      if (cachedDocs[0] !== english.state.doc || cachedDocs[1] !== chinese.state.doc) {
        cachedEditors = [english, chinese];
        cachedDocs = [english.state.doc, chinese.state.doc];
        pairs = pairBlocks(blocks(english), blocks(chinese),
          JSON.stringify(structure(english.state.doc)) === JSON.stringify(structure(chinese.state.doc)));
        shown = [];
        pair = undefined;
      }
      bind(english); bind(chinese);
      return true;
    };

    const nearestPair = (start: Element | null): Block | undefined => {
      let node: Element | null = start;
      while (node && node !== root) {
        const hit = pairs.get(node as HTMLElement);
        if (hit) return hit.find(block => block.element === node);
        node = node.parentElement;
      }
      return undefined;
    };
    const panelAt = (x: number, y: number) => panels.find(panel => {
      const box = panel.getBoundingClientRect();
      return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    });
    // Resolve the paragraph the pointer means, not the element it happens to be
    // inside. Paragraph margins, the paper's side padding and the gutter between
    // the columns belong to no paragraph, yet a reader's hand rests there all the
    // time — dropping the highlight on every gap was what made it strobe.
    const resolve = (x: number, y: number): Block | undefined => {
      const element = document.elementFromPoint(x, y);
      if (element && element.closest('.paper-heading, .paper-end')) return undefined;
      const direct = nearestPair(element);
      if (direct) return direct;
      const panel = panelAt(x, y);
      if (!panel) return undefined;
      const prose = panel.querySelector('.reader-prose');
      if (!prose) return undefined;
      const box = prose.getBoundingClientRect();
      const caret = (document as Document & { caretRangeFromPoint?: (left: number, top: number) => Range | null })
        .caretRangeFromPoint?.(Math.min(Math.max(x, box.left + 1), box.right - 1), y);
      const host = caret?.startContainer;
      const line = host instanceof Element ? host : host?.parentElement ?? null;
      return nearestPair(line);
    };

    // Bring the partner paragraph into view only when it is not already
    // readable, and line it up with the height the source occupies. The columns
    // differ in length, so forcing alignment on every hover made the panes trade
    // hundred-pixel jumps even when both paragraphs were already on screen.
    const follow = (target: [Block, Block], source: Block) => {
      const other = target[0] === source ? target[1] : target[0];
      const sourcePanel = source.element.closest<HTMLElement>('.reading-paper');
      const otherPanel = other.element.closest<HTMLElement>('.reading-paper');
      if (!sourcePanel || !otherPanel) return;
      const panelBox = otherPanel.getBoundingClientRect();
      const box = other.element.getBoundingClientRect();
      const padding = 32;
      const above = box.top - panelBox.top - otherPanel.clientTop;
      const below = panelBox.bottom - box.bottom;
      if (above >= padding && (below >= padding || box.height >= otherPanel.clientHeight - padding * 2)) return;
      const sourceOffset = source.element.getBoundingClientRect().top - sourcePanel.getBoundingClientRect().top - sourcePanel.clientTop;
      const want = Math.max(padding, Math.min(sourceOffset, otherPanel.clientHeight - Math.min(box.height, otherPanel.clientHeight - padding * 2) - padding));
      const top = Math.max(0, Math.min(otherPanel.scrollHeight - otherPanel.clientHeight, otherPanel.scrollTop + above - want));
      if (Math.abs(top - otherPanel.scrollTop) < 4) return;
      programmatic = performance.now();
      otherPanel.scrollTo({ top, behavior: 'instant' });
    };

    const apply = () => {
      frame = 0;
      const point = pending;
      pending = undefined;
      if (!point || dragging) return;
      if (!ensure()) return;
      // A hover recompute caused by scrolling arrives with the pointer unmoved.
      // It must not choose a new pair under a stationary hand.
      if (pointer && Math.abs(pointer.x - point.x) < 1 && Math.abs(pointer.y - point.y) < 1) return;
      pointer = { x: point.x, y: point.y };

      const source = resolve(point.x, point.y);
      if (!source) return;
      const found = pairs.get(source.element);
      if (!found) { show(undefined); pair = undefined; clearTimeout(alignTimer); return; }
      // While a sentence is selected, the selection owns its own paragraph:
      // hovering it must not paint a second frame over the same words.
      const owner = found[0] === source ? cachedEditors[0] : cachedEditors[1];
      const selection = owner.state.selection;
      if (!selection.empty && source.pos < selection.to && source.pos + source.node.nodeSize > selection.from) return;
      if (found === pair) return;
      pair = found;
      show(found);
      clearTimeout(alignTimer);
      // Only after the hand rests does the other column follow. Sweeping the page
      // while looking for something must not pull it along.
      alignTimer = window.setTimeout(() => { if (pair === found) follow(found, source); }, 260);
    };

    const move = (event: Event) => {
      const position = event as PointerEvent;
      if (position.buttons || dragging) return;
      pending = { x: position.clientX, y: position.clientY };
      if (!frame) frame = requestAnimationFrame(apply);
    };
    const down = () => { dragging = true; clearTimeout(alignTimer); };
    const up = () => { if (!dragging) return; dragging = false; scheduleMirror(); };
    const leave = () => {
      show(undefined);
      pair = undefined;
      pointer = undefined;
      pending = undefined;
      clearTimeout(alignTimer);
    };
    const onInput = () => { show(undefined); pair = undefined; };
    // Scrolling cancels a follow that has not happened yet; it says nothing about
    // the highlight, which used to be wiped on every wheel notch — and then came
    // back on the next jitter of the pointer, which is what read as strobing.
    const scroll = () => {
      if (performance.now() - programmatic < 250) return;
      clearTimeout(alignTimer);
    };

    root.addEventListener('pointermove', move);
    root.addEventListener('pointerleave', leave);
    root.addEventListener('pointerdown', down);
    root.addEventListener('input', onInput);
    root.addEventListener('wheel', scroll, { passive: true });
    root.addEventListener('scroll', scroll, true);
    window.addEventListener('pointerup', up);

    let tries = 0;
    let ready = 0;
    const attach = () => {
      const english = editors.current.english, chinese = editors.current.chinese;
      if (english && chinese && !english.isDestroyed && !chinese.isDestroyed) { bind(english); bind(chinese); refreshMirror(); return; }
      if (tries++ < 30) ready = requestAnimationFrame(attach);
    };
    ready = requestAnimationFrame(attach);

    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(ready);
      clearTimeout(alignTimer);
      clearTimeout(mirrorTimer);
      bound.forEach(editor => { if (!editor.isDestroyed) editor.off('selectionUpdate', onSelection); });
      show(undefined);
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerleave', leave);
      root.removeEventListener('pointerdown', down);
      root.removeEventListener('input', onInput);
      root.removeEventListener('wheel', scroll);
      root.removeEventListener('scroll', scroll, true);
      window.removeEventListener('pointerup', up);
    };
  }, [editors, enabled, documentId, revision]);
}
