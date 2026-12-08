import { Extension, type Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

const focusKey = new PluginKey<DecorationSet>('bilingualFocus');
const mirrorKey = new PluginKey<DecorationSet>('bilingualMirror');

// Two visual layers, neither of which is written to a document. Focus frames
// the partner paragraph of whatever the pointer rests on; mirror tints the
// sentences a selection maps to in the other column. Both are replaced in one
// transaction each, so switching paragraphs never blanks a column on the way.
export const BilingualFocus = Extension.create({
  name: 'bilingualFocus',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: focusKey,
        state: {
          init: () => DecorationSet.empty,
          apply(transaction, previous) {
            const range = transaction.getMeta(focusKey) as { from: number; to: number } | null | undefined;
            if (range !== undefined) return range ? DecorationSet.create(transaction.doc, [
              Decoration.node(range.from, range.to, { class: 'bilingual-focus' })
            ]) : DecorationSet.empty;
            return transaction.docChanged ? DecorationSet.empty : previous;
          }
        },
        props: { decorations: state => focusKey.getState(state) }
      }),
      new Plugin({
        key: mirrorKey,
        state: {
          init: () => DecorationSet.empty,
          apply(transaction, previous) {
            const ranges = transaction.getMeta(mirrorKey) as [number, number][] | null | undefined;
            if (ranges !== undefined) return ranges && ranges.length ? DecorationSet.create(transaction.doc,
              ranges.map(([from, to]) => Decoration.inline(from, to, { class: 'bilingual-mirror' }))
            ) : DecorationSet.empty;
            return transaction.docChanged ? DecorationSet.empty : previous;
          }
        },
        props: { decorations: state => mirrorKey.getState(state) }
      })
    ];
  }
});

export interface Block { node: ProseMirrorNode; pos: number; path: string; identity: string; element: HTMLElement }

// Painting is a transaction on each column; nothing here touches the document.
export function markFocus(editor: Editor, block?: Block) {
  if (editor.isDestroyed) return;
  editor.view.dispatch(editor.state.tr
    .setMeta(focusKey, block ? { from: block.pos, to: block.pos + block.node.nodeSize } : null)
    .setMeta('addToHistory', false));
}
export function markMirror(editor: Editor, ranges: [number, number][]) {
  if (editor.isDestroyed) return;
  // A translation that lost its span alignment yields no ranges; anything that
  // does arrive is clamped so a stale position can never throw inside a plugin.
  const limit = editor.state.doc.content.size;
  const safe = ranges
    .map(([from, to]) => [Math.max(0, Math.min(from, limit)), Math.max(0, Math.min(to, limit))] as [number, number])
    .filter(([from, to]) => to > from);
  editor.view.dispatch(editor.state.tr.setMeta(mirrorKey, safe).setMeta('addToHistory', false));
}

export function blocks(editor: Editor): Block[] {
  const result: Block[] = [];
  function walk(node: ProseMirrorNode, pos: number, path: number[], anchor = '', relative: number[] = []) {
    const ids = node.attrs.sourceIds;
    const own = node.attrs.blockId ? `block:${node.attrs.blockId}` : Array.isArray(ids) && ids.length ? `source:${JSON.stringify(ids)}` : '';
    if (own) { anchor = own; relative = []; }
    if (node.isTextblock) {
      const element = editor.view.nodeDOM(pos);
      if (element instanceof HTMLElement) result.push({ node, pos, path: path.join('.'), identity: anchor ? `${anchor}/${relative.join('.')}` : '', element });
    }
    if (!node.isTextblock) node.forEach((child, offset, index) => walk(child, pos + (node.type.name === 'doc' ? 0 : 1) + offset, [...path, index], anchor, [...relative, index]));
  }
  walk(editor.state.doc, 0, []);
  return result;
}
// Ignore inline style/length differences, but require the complete block tree to
// agree before using positions for older documents without source identifiers.
export function structure(node: ProseMirrorNode): unknown {
  return [node.type.name, node.attrs.colspan, node.attrs.rowspan,
    node.isTextblock ? null : Array.from({ length: node.childCount }, (_, i) => structure(node.child(i)))];
}
export function pairBlocks(left: Block[], right: Block[], sameStructure: boolean): Map<HTMLElement, [Block, Block]> {
  const pairs = new Map<HTMLElement, [Block, Block]>();
  const index = (items: Block[]) => {
    const result = new Map<string, Block[]>();
    items.forEach(item => { if (item.identity) result.set(item.identity, [...(result.get(item.identity) || []), item]); });
    return result;
  };
  const leftIds = index(left), rightIds = index(right);
  const rightPaths = new Map(right.map(item => [item.path, item]));
  for (const item of left) {
    let other: Block | undefined;
    if (item.identity && leftIds.get(item.identity)?.length === 1 && rightIds.get(item.identity)?.length === 1) other = rightIds.get(item.identity)![0];
    if (!other && sameStructure) {
      const candidate = rightPaths.get(item.path);
      if (candidate && !item.identity && !candidate.identity) other = candidate;
    }
    if (other && item.node.type.name === other.node.type.name) {
      pairs.set(item.element, [item, other]);
      pairs.set(other.element, [item, other]);
    }
  }
  return pairs;
}
