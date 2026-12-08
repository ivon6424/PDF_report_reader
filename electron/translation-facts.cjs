// Typed facts are removed before the fallback number scan. Dates, clock times
// and multiplicative changes must not be compared as unrelated decimal digits.
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
// "Sept" is the usual four-letter abbreviation. Without it the three-letter
// branch matches "Sep" and the trailing "t" then defeats the (?![a-z-]) guard,
// so "5 Sept" silently loses its date identity and degrades to a bare "5".
const MONTH = MONTHS.map(m => m + '|' + (m === 'September' ? 'Sept|' : '') + m.slice(0, 3)).join('|');
const monthNumber = name => MONTHS.findIndex(m => m.toLowerCase().startsWith(name.toLowerCase())) + 1;

function typedQuantities(input) {
  let text = input;
  const facts = [];
  const keep = fact => { facts.push(fact); return ' '; };
  const date = (year, month, day) => keep(`date:${String(year).length === 2 ? '?' : ''}${Number(year)}:${Number(month)}:${Number(day)}`);
  text = text.replace(new RegExp('\\b(\\d{1,2})\\s+(' + MONTH + ')\\.?\\s+(\\d{4}|\\d{2})\\b', 'gi'), (_, d, m, y) => date(y, monthNumber(m), d))
    .replace(new RegExp('\\b(' + MONTH + ')\\.?\\s+(\\d{1,2}),?\\s+(\\d{4}|\\d{2})\\b', 'gi'), (_, m, d, y) => date(y, monthNumber(m), d))
    .replace(/(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日?/g, (_, y, m, d) => date(y, m, d));
  const dayMonth = (m, d) => keep(`day-month:${Number(m)}:${Number(d)}`);
  text = text.replace(new RegExp('\\b(\\d{1,2})\\s+(' + MONTH + ')\\.?(?![a-z-])', 'gi'), (_, d, m) => dayMonth(monthNumber(m), d))
    .replace(new RegExp('\\b(' + MONTH + ')\\.?\\s+(\\d{1,2})\\b', 'gi'), (_, m, d) => dayMonth(monthNumber(m), d))
    .replace(/(\d{1,2})月\s*(\d{1,2})日/g, (_, m, d) => dayMonth(m, d));
  const clock = (h, m, period) => {
    let hour = Number(h);
    if (/^(pm|下午|晚上)$/i.test(period) && hour < 12) hour += 12;
    if (/^(am|上午|凌晨)$/i.test(period) && hour === 12) hour = 0;
    return keep(`time:${hour}:${Number(m)}`);
  };
  text = text.replace(/\b(\d{1,2})[.:](\d{2})\s*(am|pm)\b/gi, (_, h, m, p) => clock(h, m, p))
    .replace(/(上午|下午|晚上|凌晨)?\s*(\d{1,2})[:时点](\d{2})(?:分)?/g, (all, p, h, m) => Number(h) <= 23 && Number(m) <= 59 ? clock(h, m, p || '') : all);
  // An hour with no minutes is still a clock time. "7pm" and "19:00" must meet
  // on the same fact; otherwise a correct conversion reads as a changed number.
  text = text.replace(/\b(\d{1,2})\s*(am|pm)\b/gi, (_, h, p) => clock(h, 0, p))
    .replace(/(上午|下午|晚上|凌晨)\s*(\d{1,2})\s*(?:点|时)(?![\d:])/g, (_, p, h) => clock(h, 0, p));
  // Compact half-year and quarter labels identify a period, not a quantity.
  // 2H -> 下半年 keeps that identity, while a wrong half or quarter still fails.
  const period = (unit, n) => keep(`period:${Number(n)}${unit}`);
  text = text.replace(/\bH\s?([12])\b/gi, (_, n) => period('H', n))
    .replace(/\b([12])\s?H\b/g, (_, n) => period('H', n))
    .replace(/\b(?:the\s+)?(first|second)\s+half\b/gi, (_, n) => period('H', /^first$/i.test(n) ? 1 : 2))
    .replace(/上半年/g, () => period('H', 1))
    .replace(/下半年/g, () => period('H', 2))
    .replace(/\bQ\s?([1-4])\b/gi, (_, n) => period('Q', n))
    .replace(/\b([1-4])\s?Q\b/g, (_, n) => period('Q', n))
    .replace(/([一二三四1-4])季度/g, (_, n) => period('Q', { 一: 1, 二: 2, 三: 3, 四: 4 }[n] || n))
    .replace(/\b(?:the\s+)?(first|second|third|fourth)\s+quarter\b/gi,
      (_, n) => period('Q', { first: 1, second: 2, third: 3, fourth: 4 }[n.toLowerCase()]));
  // PDF line breaks split a word with a hyphen ("Septem-ber"). Repair only when
  // the halves join into exactly a month name, so real compounds (bottom-up,
  // risk-off, end-November) keep their hyphen and their own handling.
  text = text.replace(/\b([A-Za-z]{2,8})\s*[-‑]\s*([a-z]{1,8})\b/g,
    (all, head, tail) => MONTHS.some(m => m.toLowerCase() === (head + tail).toLowerCase()) ? head + tail : all);
  // Preserve named month ranges before replacing individual names. Modal "may"
  // is never a month merely because the previous word is "this".
  text = text.replace(new RegExp('\\b(' + MONTH + ')\\s*[-–—]\\s*(' + MONTH + ')\\b', 'gi'), (_, a, b) => `${monthNumber(a)}月 至 ${monthNumber(b)}月`)
    .replace(/\b(January|February|March|April|June|July|August|September|October|November|December)\b/g, m => `${monthNumber(m)}月`)
    .replace(/\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\.?(?![a-z-])/g, m => `${monthNumber(m.replace('.', ''))}月`)
    .replace(/\b(in|of|during|until|since|from|through|by|before|after|last|next|this|previous)\s+May\b/g, '$1 5月');
  // A factor is a final multiple; "increase by one times" means double.
  text = text.replace(/\b(?:(more than|less than|at least|at most)\s+)?(doubl(?:e|es|ed|ing)|tripl(?:e|es|ed|ing)|quadrupl(?:e|es|ed|ing))\b(?![- ](?:digit|down|check))/gi,
    (_, comparison, m) => keep('factor:' + ({'more than':'>','less than':'<','at least':'>=','at most':'<='}[comparison?.toLowerCase()] || '') + (/^tripl/i.test(m) ? 3 : /^quadrupl/i.test(m) ? 4 : 2)))
    .replace(/\b(?:grew|grown|increased|rose)\s+(\d+)\s+times\b/gi, (_, n) => keep('factor:?' + n))
    .replace(/\b(\d+)\s+times\s+(?:a\s+)?(?:higher|greater|larger)\b/gi, (_, n) => keep('factor:?' + n))
    .replace(/\b(\d+(?:\.\d+)?)x\b|\b(\d+)\s+times\s+(?:the|as)\b/gi, (_, x, times) => keep('factor:' + (x || times)))
    .replace(/翻倍|翻(?:了)?(?:一|1)番/g, () => keep('factor:2'))
    .replace(/(?:提高|增加|增长|提升|扩大|高出)(?:了)?\s*(\d+)倍(以上|以下)?/g, (_, n, suffix) => keep('factor:' + (suffix === '以上' ? '>' : suffix ? '<' : '') + (BigInt(n) + 1n)))
    .replace(/(至少|至多|超过|不足)?(\d+)倍(以上|以下)?/g, (_, prefix, n, suffix) => keep('factor:' + ({至少:'>=',至多:'<=',超过:'>',不足:'<'}[prefix] || (suffix === '以上' ? '>' : suffix ? '<' : '')) + BigInt(n)));
  // Approximate bands keep their qualifier. Infer percent only in an explicit
  // rate context, never for ages, prices, temperatures or an isolated "low 4s".
  text = text.replace(/\b(low|mid|high)[ -]+(\d+)s\b/gi, (_, band, n, offset) => {
    const rateContext = /\b(?:unemployment|inflation|interest\s+rate|yield)\b[^.;:!?]{0,80}$/i.test(text.slice(Math.max(0, offset - 100), offset));
    return keep(`band:${band.toLowerCase()}:${n}:${rateContext ? '%' : '?'}`);
  })
    .replace(/(\d+)%\s*(出头|区间低位|左右的低位|区间中部|区间高位)/g, (_, n, b) => keep(`band:${/中部/.test(b) ? 'mid' : /高位/.test(b) ? 'high' : 'low'}:${n}:%`));
  return { text, facts };
}

function factMatch(expected, actual) {
  if (expected === actual) return { matches: true };
  // Two-digit years do not provide a century. Keep the Chinese translation but
  // expose the inference, rather than either guessing silently or regenerating.
  const short = expected.match(/^date:\?(\d+):(\d+):(\d+)$/);
  const full = actual.match(/^date:(\d{4}):(\d+):(\d+)$/);
  if (short && full && Number(full[1]) % 100 === Number(short[1]) && short[2] === full[2] && short[3] === full[3])
    return { matches: true, review: '原文使用两位年份，译文补全的世纪需结合报告日期确认。' };
  const band = expected.match(/^band:(low|mid|high):(\d+):\?$/);
  if (band && actual === `band:${band[1]}:${band[2]}:%`)
    return { matches: true, review: '原文省略近似区间的单位，译文使用百分比，需结合上下文确认。' };
  const approximate = expected.match(/^band:(low|mid|high):(\d+):(?:%|\?)$/);
  if (approximate && actual === approximate[2] + '%')
    return { matches: true, review: '译文保留了区间起始数值，但原文的低位／中部／高位近似限定需人工确认。' };
  const multiple = expected.match(/^factor:\?(\d+)$/);
  if (multiple && [multiple[1], String(BigInt(multiple[1]) + 1n)].some(n => actual === 'factor:' + n))
    return { matches: true, review: '原文倍数增长表述含糊，请确认指“增至几倍”还是“增加几倍”；译文已保留。' };
  return { matches: false };
}

module.exports = { typedQuantities, factMatch };
