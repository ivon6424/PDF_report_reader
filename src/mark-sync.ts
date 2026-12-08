import type { Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { blocks, pairBlocks, structure } from './bilingual-highlight';

// Formatting is the one edit the two columns can share. Text stays independent
// by design (a translation is not a mirror of the English tree), but a bold run
// or a highlight marks the same thought in both languages, so it is mirrored.
// Insertions and deletions are never mirrored: the two columns already differ in
// length, and copying a deletion would destroy the other version.

export interface MirrorResult { synced: number; skipped: number; attempted: number }
export interface Leaf { start: number; end: number; text: string }

// Position of each inline child inside the textblock's content, in characters.
// A hardBreak counts as one position and carries no text.
export function leaves(node: ProseMirrorNode): Leaf[] {
  const result: Leaf[] = [];
  let at = 0;
  node.forEach(child => {
    const size = child.isText ? (child.text || '').length : 1;
    result.push({ start: at, end: at + size, text: child.isText ? child.text || '' : '' });
    at += size;
  });
  return result;
}

// Which ranges of the counterpart paragraph a selection maps to, as offsets
// inside that paragraph. Kept pure and separate from ProseMirror so the mapping
// can be reasoned about (and tested) on its own:
//   - a span count mismatch means the translation fell back to plain text, and
//     guessing would put the mark on the wrong words: no ranges at all
//   - a fully selected span maps to the whole counterpart span
//   - a partial selection maps proportionally inside that span, because a
//     translated span is not word-aligned with the English one
export function mapRanges(sourceLeaves: Leaf[], targetLeaves: Leaf[], base: number, cap: number): [number, number][] {
  if (!sourceLeaves.length || sourceLeaves.length !== targetLeaves.length) return [];
  const ranges: [number, number][] = [];
  sourceLeaves.forEach((leaf, index) => {
    if (leaf.end <= base || leaf.start >= cap) return;
    const counterpart = targetLeaves[index];
    if (!counterpart.text) return;
    const prefix = Math.max(0, base - leaf.start), suffix = Math.min(leaf.end, cap) - leaf.start;
    let start = 0, stop = counterpart.text.length;
    if (prefix > 0 || suffix < leaf.text.length) {
      start = Math.floor(prefix * counterpart.text.length / Math.max(1, leaf.text.length));
      stop = Math.ceil(suffix * counterpart.text.length / Math.max(1, leaf.text.length));
      if (stop <= start) stop = Math.min(counterpart.text.length, start + 1);
    }
    if (stop <= start) return;
    ranges.push([counterpart.start + start, counterpart.start + stop]);
  });
  return ranges;
}

// Paragraphs are paired by source identity (blockId / sourceIds) — the same
// rule the bilingual hover uses — and the selection is mapped span by span
// inside them. One function feeds both mirrors so a sentence located by
// hovering and the same sentence located by selecting it land on the same words,
// and so the two can never disagree about what "the counterpart" means.
function mapSelection(source: Editor, target: Editor): MirrorResult & { ranges: [number, number][] } {
  const result: MirrorResult & { ranges: [number, number][] } = { synced: 0, skipped: 0, attempted: 0, ranges: [] };
  const { from, to } = source.state.selection;
  if (from >= to) return result;
  const left = blocks(source), right = blocks(target);
  const pairs = pairBlocks(left, right, JSON.stringify(structure(source.state.doc)) === JSON.stringify(structure(target.state.doc)));
  for (const block of left) {
    if (block.pos + block.node.nodeSize <= from || block.pos >= to) continue;
    const pair = pairs.get(block.element);
    if (!pair) { result.skipped++; continue; }
    const other = pair[0] === block ? pair[1] : pair[0];
    result.attempted++;
    // Textblock content starts one position after the node itself.
    const mapped = mapRanges(leaves(block.node), leaves(other.node), Math.max(0, from - block.pos - 1), Math.min(block.node.content.size, to - block.pos - 1));
    if (!mapped.length) { result.skipped++; continue; }
    const origin = other.pos + 1;
    for (const [start, stop] of mapped) result.ranges.push([origin + start, origin + stop]);
    result.synced++;
  }
  return result;
}

// The counterpart ranges alone: used by the selection mirror, which paints them
// as a decoration instead of writing a mark into the document.
export function mirrorRanges(source: Editor, target: Editor): [number, number][] {
  if (source.isDestroyed || target.isDestroyed) return [];
  return mapSelection(source, target).ranges;
}

// The same "toggle" the toolbar had, made explicit so the mirrored operation can
// be known exactly: remove only when every selected character already has it.
export function toggleMark(editor: Editor, name: string, attrs?: Record<string, unknown>): 'add' | 'remove' | null {
  const { from, to } = editor.state.selection;
  if (from >= to) return null;
  const type = editor.schema.marks[name];
  if (!type) return null;
  const mark = type.create(attrs);
  let present = true;
  editor.state.doc.nodesBetween(from, to, node => { if (present && node.isText && !mark.isInSet(node.marks)) present = false; });
  const tr = editor.state.tr;
  // Removing first gives highlight replace semantics: a red highlight becomes
  // the chosen colour instead of stacking two marks on the same range.
  tr.removeMark(from, to, type);
  if (!present) tr.addMark(from, to, mark);
  editor.view.dispatch(tr);
  return present ? 'remove' : 'add';
}

// Mirror one mark operation from the focused column to the other.
export function mirrorMark(source: Editor, target: Editor, name: string, attrs: Record<string, unknown> | undefined, mode: 'add' | 'remove'): MirrorResult {
  const result: MirrorResult = { synced: 0, skipped: 0, attempted: 0 };
  if (source.isDestroyed || target.isDestroyed) return result;
  const type = target.schema.marks[name];
  if (!type) return result;
  const mapping = mapSelection(source, target);
  result.synced = mapping.synced; result.skipped = mapping.skipped; result.attempted = mapping.attempted;
  if (!mapping.ranges.length) return result;
  const mark = type.create(attrs);
  const tr = target.state.tr;
  for (const [start, stop] of mapping.ranges) mode === 'add' ? tr.addMark(start, stop, mark) : tr.removeMark(start, stop, type);
  target.view.dispatch(tr);
  return result;
}
