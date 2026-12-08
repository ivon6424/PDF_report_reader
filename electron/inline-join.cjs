'use strict';
// One place decides how two printed lines are joined. Both the AI chat
// (mergeNext) and the deterministic line merge use it, so a hyphenated word
// split and a Chinese line break never produce a stray space or a lost hyphen.

const CJK_CHAR = /[\u3400-\u9fff]/;
// Full-width punctuation and CJK brackets behave like Chinese characters here.
const CJK_TOKEN = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef\u2018\u2019\u201c\u201d]/;

function joinSeparator(left, right) {
  const a = left || '', b = right || '';
  if (!a || !b) return '';
  if (a.endsWith('\u00ad')) return '';
  // Chinese runs without spaces, so a CJK character on the left hands the line
  // over directly — including to a figure, a date or a Latin word.
  if (CJK_CHAR.test(a.slice(-1))) return '';
  if (CJK_TOKEN.test(a.slice(-1)) && CJK_TOKEN.test(b.slice(0, 1))) return '';
  if (CJK_TOKEN.test(b.slice(0, 1))) return '';
  if (/^[.,;:!?%)\]}'\u201d\u2019]/.test(b)) return '';
  // A line ending in a hyphen splits a real word ("50-basis-" + "point").
  if (/-$/.test(a) && /^[a-z]/.test(b)) return '';
  return ' ';
}

function leaves(node) { return node.type === 'text' ? [node] : (node.content || []).flatMap(leaves); }
function textOf(node) {
  if (!node) return '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'text') return node.text || '';
  return (node.content || []).map(textOf).join('');
}
function lastText(node) { return leaves(node).filter(item => item.text).at(-1)?.text || ''; }
function firstText(node) { return leaves(node).find(item => item.text)?.text || ''; }

module.exports = { joinSeparator, leaves, textOf, lastText, firstText };
