'use strict';
// Display metadata derived from what the local import pipeline already
// separated. No model is called and nothing is invented: when a field cannot be
// read from the existing text it stays empty, and the UI shows nothing rather
// than a guess.

const ORG_KINDS = ['publisher-label', 'publication-header', 'publication-sidebar', 'publisher-logo'];
const MAX_TEXT = 60;

function firstLine(value) {
  const line = String(value || '')
    .split(/\r?\n/)
    .map(part => part.trim())
    .find(Boolean) || '';
  return line.replace(/\s+/g, ' ').trim();
}

function findDate(haystack) {
  const text = String(haystack || '');
  const separated = /(20\d{2})\s*[年./\-]\s*(0?[1-9]|1[0-2])/.exec(text);
  if (separated) return `${separated[1]}-${String(Number(separated[2])).padStart(2, '0')}`;
  // Compact form (20240515) is common in file names and report headers. Require
  // a plausible day so an arbitrary eight-digit number is not treated as a date.
  const compact = /(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])/.exec(text);
  if (compact) return `${compact[1]}-${compact[2]}`;
  return '';
}

function documentMeta(doc) {
  const auxiliary = Array.isArray(doc?.auxiliary) ? doc.auxiliary : [];
  let org = '', author = '';
  for (const item of auxiliary) {
    const text = firstLine(item?.text);
    if (!text || text.length > MAX_TEXT) continue;
    if (!org && ORG_KINDS.includes(item.kind)) org = text;
    if (!author && item.kind === 'author-block') author = text;
    if (org && author) break;
  }
  const haystack = [doc?.title, ...auxiliary.slice(0, 16).map(item => String(item?.text || ''))].join(' ');
  return { org, author, docDate: findDate(haystack) };
}

module.exports = { documentMeta, findDate, firstLine, ORG_KINDS, MAX_TEXT };
