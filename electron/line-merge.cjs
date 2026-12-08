'use strict';
// Deterministic line merge. A printed line break is not a paragraph boundary,
// but only a model can read intent — so this handles the cases punctuation
// settles conclusively, locally and for free: a line that cannot end a
// sentence, followed by a line that cannot start one. Everything else stays
// for the AI chat, which can be asked explicitly.
const crypto = require('node:crypto');
const { joinSeparator, textOf } = require('./inline-join.cjs');

// Characters that can legitimately end a paragraph.
const TERMINAL = /[。．.！!？?；;：:…）)】」』”’"'》〉%]$/;
// A new point, not a continuation.
const BULLET = /^\s*(?:[•●▪◦·*]|\d{1,3}\s*[.)、]|[（(]\s*\d{1,3}\s*[）)]|[一二三四五六七八九十]{1,3}\s*、|[①-⑳]|第\s*[一二三四五六七八九十\d]{1,4}\s*[章节条部分])/;
// Captions and source lines belong to a figure/table, never to the paragraph above.
const ANCILLARY = /^(?:sources?|notes?|unit|units|exhibit|figure|table|chart|data|series|shaded|dashed)\b\s*[:：\d]|^(?:来源|资料来源|数据来源|注|附注|图|表|图表|单位|阴影|虚线|实线)\s*[：:\d]/i;
// Metadata rows must not be swallowed by the line above them.
const METADATA = /^(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}\s*年\s*\d{1,2}\s*月|\d+\s*(?:min|minutes?|分钟|页|pages?)\b)/i;

function hasAnnotation(node) {
  let found = false;
  const walk = item => {
    for (const mark of item?.marks || []) if (mark?.type === 'annotation') found = true;
    (item?.content || []).forEach(walk);
  };
  walk(node);
  return found;
}
function hasHardBreak(node) {
  let found = false;
  const walk = item => { if (item?.type === 'hardBreak') found = true; (item?.content || []).forEach(walk); };
  walk(node);
  return found;
}
function blockIds(node) {
  return [...(node.attrs?.sourceIds || [node.attrs?.blockId]).filter(Boolean)];
}
function eligible(left, right) {
  if (!left || !right) return false;
  if (left.type !== 'paragraph' || right.type !== 'paragraph') return false;
  if (hasAnnotation(left) || hasAnnotation(right)) return false;
  if (hasHardBreak(left) || hasHardBreak(right)) return false;
  const a = textOf(left).trim(), b = textOf(right).trim();
  if (!a || !b) return false;
  if (TERMINAL.test(a)) return false;
  // A bullet, a numbered item, a date row or a source line stands on its own:
  // it does not continue into whatever is printed below it.
  if (BULLET.test(a) || METADATA.test(a) || ANCILLARY.test(a)) return false;
  if (BULLET.test(b) || ANCILLARY.test(b) || METADATA.test(b)) return false;
  // A very short line is a label, a name or a running head; leave it alone
  // unless it clearly hands over with a comma or a hyphen.
  if (a.length < 8 && !/[,，、\-–—]$/.test(a)) return false;
  // "MACRO SIGNPOSTS" style labels never continue into the body text below.
  if (a.length <= 40 && a === a.toUpperCase() && /[A-Z]{2}/.test(a)) return false;
  const pageA = left.attrs?.page ?? right.attrs?.page ?? 1;
  const pageB = right.attrs?.page ?? pageA;
  return Math.abs(pageB - pageA) <= 1;
}
function plan(nodes) {
  const merges = [];
  for (let index = 0; index < nodes.length - 1; index++) if (eligible(nodes[index], nodes[index + 1])) merges.push(index);
  return merges;
}
function mergeAt(nodes, index) {
  const node = nodes[index], next = nodes[index + 1];
  if (!node || !next) return false;
  const separator = joinSeparator(textOf(node), textOf(next));
  node.content = [...(node.content || []), ...(separator ? [{ type: 'text', text: separator }] : []), ...(next.content || [])];
  node.attrs = { ...node.attrs, sourceIds: [...new Set([...blockIds(node), ...blockIds(next)])] };
  nodes.splice(index + 1, 1);
  return true;
}
function preview(doc, language) {
  const nodes = doc?.[language]?.content || [];
  const merges = plan(nodes), paragraphs = [];
  for (const index of merges) {
    const before = textOf(nodes[index]).trim(), next = textOf(nodes[index + 1]).trim();
    paragraphs.push({ page: nodes[index].attrs?.page || 1, before, next, after: (before + joinSeparator(before, next) + next).slice(0, 400) });
  }
  return { sourceHash: crypto.createHash('sha256').update(JSON.stringify(doc?.[language] || null)).digest('hex'), merges, paragraphs,
    paragraphsBefore: nodes.filter(node => node.type === 'paragraph').length,
    paragraphsAfter: nodes.filter(node => node.type === 'paragraph').length - merges.length };
}
function apply(doc, language, sourceHash) {
  const copy = structuredClone(doc);
  if (sourceHash !== crypto.createHash('sha256').update(JSON.stringify(doc?.[language] || null)).digest('hex')) throw new Error('正文在合并前发生变化，请重新生成预览。');
  const nodes = copy[language].content, merges = plan(nodes);
  let removed = 0;
  // Bottom-up, so a chain of printed lines collapses into one paragraph and the
  // separator is computed against the text already joined below.
  for (const index of [...merges].sort((a, b) => b - a)) if (mergeAt(nodes, index)) removed++;
  if (language === 'english' && copy.chinese) copy.chineseStale = true;
  return { doc: copy, merged: removed, paragraphs: nodes.filter(node => node.type === 'paragraph').length };
}
module.exports = { plan, preview, apply, eligible, TERMINAL, BULLET, ANCILLARY, METADATA };
