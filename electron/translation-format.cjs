// Cosmetic cleanup never interprets returned text as HTML or changes facts.
const COSMETIC = new Set(['bold', 'italic', 'underline', 'strike', 'highlight', 'textStyle']);
function cleanInline(text, source = '') {
  let value = text;
  // Strip only paired, known presentation wrappers; retain unknown markup as text.
  for (const pattern of [/\*\*([^*]+)\*\*/g, /__([^_]+)__/g, /(?<!\*)\*([^*\n]+)\*(?!\*)/g, /~~([^~]+)~~/g]) {
    value = value.replace(pattern, (match, inner) => source.includes(match) ? match : inner);
  }
  value = value.replace(/<\/?(?:b|strong|i|em|u|s|strike)>/gi, match => source.includes(match) ? match : '');
  value = value.replace(/<br\s*\/?\s*>/gi, ' ');
  // Drop fence syntax only. Never discard the enclosed words or numbers.
  value = value.replace(/^\s*```(?:[a-z]+)?\s*\n([\s\S]*?)\n\s*```\s*$/i, '$1');
  value = value.replace(/^\s*#{1,6}\s+/gm, match => source.includes(match) ? match : '');
  // Added numbered labels may contain facts: leave them for numeric validation.
  value = value.replace(/^\s*[-*+>]\s+(?=[A-Za-z\u3400-\u9fff])/gm, match => source.includes(match.trim()) ? match : '');
  value = value.replace(/([^\r\n\u2028\u2029]*)[\r\n\u2028\u2029]+(?=([^\r\n\u2028\u2029]*))/g,
    (_, left, right) => left + ((/[\u3400-\u9fff]$/.test(left) && /^[\u3400-\u9fff]/.test(right)) || /\s$/.test(left) || /^\s/.test(right) ? '' : ' '));
  return value;
}
function normalizeEntry(original, entry, refs) {
  if (!entry || entry.id !== original.id || !Array.isArray(entry.spans) || !entry.spans.length ||
      entry.spans.some(s => typeof s !== 'string' || s.length > 60000) || entry.spans.join('').length > 60000)
    throw new Error('AI 译文片段不完整或对应关系错误，结果未保存。');
  const spans = entry.spans.map((s, i) => cleanInline(s, original.spans[i] || original.spans.join('')));
  if (!spans.join('').trim()) throw new Error('AI 译文为空，结果未保存。');
  const fallback = entry.plainFallback === true || spans.length !== original.spans.length || spans.some(s => !s.trim());
  if (fallback && (!refs?.length || refs.some(n => (n.marks || []).some(m => !COSMETIC.has(m.type)))))
    throw new Error('AI 译文片段与链接或其他受保护标记无法对应，结果未保存。');
  return { spans, fallback, repaired: JSON.stringify(spans) !== JSON.stringify(entry.spans) };
}
function finishPlainFallbacks(content, nodes) {
  function walk(node) {
    if (nodes.has(node) && node.marks) node.marks = node.marks.filter(mark => !COSMETIC.has(mark.type));
    if (node.content) {
      node.content = node.content.filter(child => !(nodes.has(child) && child.type === 'text' && !child.text));
      node.content.forEach(walk);
    }
  }
  walk(content);
}
module.exports = { cleanInline, normalizeEntry, finishPlainFallbacks };
