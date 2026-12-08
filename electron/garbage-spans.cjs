// Deterministic detection of text that a PDF extraction left behind as garbage.
//
// Three tiers, and the tier decides who is allowed to act:
//   1. certain  — replacement / control / zero-width / private-use characters.
//      They belong to no script, so the program deletes them itself. Compare
//      semantics have always ignored them, which is why this is not a content
//      change and needs no model.
//   2. mojibake — mis-decoded UTF-8 that has an exact inverse ("â€™" -> "’").
//      The program repairs it; repairing is equally neutral for comparison.
//   3. unknown  — runs that merely look corrupt (Latin-1 Cyrillic runs, 锟斤拷,
//      "????" and box glyphs). They cannot be mapped back, so they are only
//      announced to the model and the validator permits deleting them.
//
// Nothing here rewrites meaningful characters; every function is a pure
// transformation of the input string.

// U+FFFD replacement, C0/C1 controls except tab/LF/CR, zero-width and bidi
// controls, word joiner, BOM, soft hyphen, noncharacters and the private-use
// area. None of these can appear in a faithful reading text.
const CERTAIN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\ufffd\ufff0-\uffff\ue000-\uf8ff]/g;

// Exact inverses of the common UTF-8-as-Latin-1 mis-decode. Applied before the
// certain-character sweep, because some of these sequences contain C1 controls.
const REPAIR = [
  [/â€™/g, '’'], [/â€˜/g, '‘'], [/â€œ/g, '“'], [/â€\u009d/g, '”'], [/â€\u0093/g, '“'], [/â€\u0094/g, '”'],
  [/â€“/g, '–'], [/â€”/g, '—'], [/â€¦/g, '…'], [/â€\u00a6/g, '…'], [/â€¢/g, '•'],
  [/Â\u00a0/g, ' '], [/Â /g, ' '], [/Ã©/g, 'é'], [/Ã¨/g, 'è'], [/Ã¢/g, 'â'], [/Ã´/g, 'ô'],
  [/Ã§/g, 'ç'], [/Ã¼/g, 'ü'], [/Ã¶/g, 'ö'], [/Ã¤/g, 'ä'], [/Ã±/g, 'ñ'], [/Ã‰/g, 'É'], [/Ã–/g, 'Ö'],
];

// Corrupt *runs* that cannot be mapped back. Every pattern needs the global
// flag; matches are merged so one run is reported once.
const UNKNOWN = [
  /锟斤拷+/g,
  /[烫屯]{3,}/g,
  // Four or more literal question marks stand in for unrepresentable glyphs.
  /\?{4,}/g,
  // Box-drawing placeholders that PDF viewers emit for missing glyphs.
  /[□▯◼◻▢■]{2,}/g,
  /[ÿþ]{2,}/g,
  // A lead byte followed by high-byte runs: "ÐŸÑ€Ð¸Ð²ÐµÑ‚" and friends.
  /(?:(?:Ã|Â|Ð|Ñ|â)[\u0080-\u00bf\u0152-\u017e\u0192\u02c6\u02dc\u2013-\u203a\u20ac\u2122]){2,}/g,
  // Six or more accented Latin-1 letters in a row never occur in real prose.
  /[\u00c0-\u00ff]{6,}/g,
];

function mergeRuns(runs, kind) {
  const sorted = runs.map(run => ({ ...run, kind: run.kind || kind })).sort((a, b) => a.from - b.from || a.to - b.to);
  const merged = [];
  for (const run of sorted) {
    const last = merged.at(-1);
    if (last && run.from <= last.to) last.to = Math.max(last.to, run.to);
    else merged.push({ ...run });
  }
  return merged;
}

function certainRuns(text) {
  const value = String(text ?? ''), runs = [];
  for (const match of value.matchAll(CERTAIN)) runs.push({ from: match.index, to: match.index + match[0].length });
  return mergeRuns(runs, 'certain');
}

// Tier 1 + 2: what the program may do without a model.
function sanitize(text) {
  let value = String(text ?? '');
  for (const [pattern, replacement] of REPAIR) value = value.replace(pattern, replacement);
  return value.replace(CERTAIN, '').normalize('NFC');
}

function unknownRuns(text) {
  const value = String(text ?? ''), found = [];
  for (const pattern of UNKNOWN) {
    for (const match of value.matchAll(pattern)) {
      found.push({ from: match.index, to: match.index + match[0].length, kind: /[ÃÂÐÑâ]/.test(match[0]) ? 'mojibake' : 'garbage' });
    }
  }
  return mergeRuns(found, 'garbage');
}

// Tier 3 spans, with offsets in the sanitized string the model receives.
function garbageSpans(text) {
  return unknownRuns(sanitize(text));
}

function withoutRuns(value, runs) {
  let out = '', at = 0;
  for (const run of runs) { out += value.slice(at, run.from); at = run.to; }
  return out + value.slice(at);
}

// Tier 1 + 2 + 3 removed: the text a garbage-tolerant comparison expects.
function stripGarbage(text) {
  const value = sanitize(text);
  return withoutRuns(value, unknownRuns(value));
}

// A hyphen printed only because the line broke is not punctuation: "econo-\nmy"
// reads "economy" once the wrap is repaired. Only cross-line hyphens qualify, so
// a genuine compound ("mid-term") keeps its mark.
const dehyphen = text => text.replace(/([A-Za-z])-\s*\n\s*(?=[A-Za-z])/g, '$1');

// Comparison forms. `exact` allows only what the program itself does (tier 1+2);
// `tolerant` additionally allows deleting tier 3 garbage, which is the one edit
// the model is permitted to make. Whitespace is ignored in both, because the
// whole point of the pass is repairing spaces and physical line wraps.
function canon(text) { return dehyphen(sanitize(text)).replace(/\s/gu, ''); }
function plain(text) { return dehyphen(stripGarbage(text)).replace(/\s/gu, ''); }
// Same cleaning, but keeping whitespace, for checks that read numbers and units.
function clean(text, tolerant = false) { return tolerant ? stripGarbage(text) : sanitize(text); }

function words(text, tolerant = false) {
  return JSON.stringify(dehyphen(clean(text, tolerant)).match(/[A-Za-z]+/g) || []);
}

// Repaired sequences count as cleaned text too, even though the repair keeps the
// character that was meant to be there.
function repairCount(text) {
  const value = String(text ?? '');
  let count = 0;
  for (const [pattern] of REPAIR) count += (value.match(pattern) || []).length;
  return count;
}

function countGarbage(text) {
  return repairCount(text) + certainRuns(text).length + garbageSpans(text).length;
}

module.exports = { CERTAIN, REPAIR, UNKNOWN, sanitize, garbageSpans, stripGarbage, canon, plain, clean, words, countGarbage, repairCount, certainRuns, unknownRuns };
