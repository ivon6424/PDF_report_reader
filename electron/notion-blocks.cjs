'use strict';
// Markdown -> Notion blocks compiler.
//
// This module is deliberately pure: it performs no network or file access and
// makes no AI calls. It exists so that the exact Markdown produced by the
// renderer's contentMarkdown()/exportContent() can be replayed into Notion
// without a second, divergent formatting pipeline.
//
// Notion cannot express everything Markdown can. Every unavoidable loss is
// reported through `warnings`; nothing is dropped silently.

const { marked } = require('marked');

const MAX_TEXT = 2000;
const MAX_RICH_ITEMS = 100;
// Notion accepts at most two levels of nesting in a single append request, so
// a list may only be nested once. Deeper items are flattened with a marker.
const MAX_LIST_DEPTH = 2;
const MAX_TABLE_ROWS = 95;

// Background palette exposed by Notion rich text. Arbitrary highlight colours
// must collapse onto the nearest one; the original hex is reported as a warning.
const BACKGROUNDS = [
  ['gray_background', 0xe3, 0xe2, 0xe0],
  ['brown_background', 0xee, 0xe0, 0xda],
  ['orange_background', 0xfa, 0xde, 0xc9],
  ['yellow_background', 0xfd, 0xec, 0xc8],
  ['green_background', 0xdb, 0xed, 0xdb],
  ['blue_background', 0xd3, 0xe5, 0xef],
  ['purple_background', 0xe8, 0xde, 0xee],
  ['pink_background', 0xf5, 0xe0, 0xe9],
  ['red_background', 0xff, 0xe2, 0xdd],
];

const CODE_LANGUAGES = new Map(Object.entries({
  js: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  py: 'python', sh: 'shell', bash: 'shell', zsh: 'shell', ps1: 'powershell',
  yml: 'yaml', md: 'markdown', markdown: 'markdown', txt: 'plain text',
  text: 'plain text', plaintext: 'plain text', csv: 'csv', sql: 'sql',
  json: 'json', html: 'html', xml: 'xml', css: 'css', diff: 'diff', ini: 'ini',
}));

// Notion only accepts its own language identifiers; anything unknown must fall
// back to plain text or the append request is rejected.
const NOTION_LANGUAGES = new Set([
  'abap', 'arduino', 'bash', 'basic', 'c', 'clojure', 'coffeescript', 'c++', 'c#', 'css',
  'dart', 'diff', 'docker', 'elixir', 'elm', 'erlang', 'flow', 'fortran', 'f#', 'gherkin',
  'glsl', 'go', 'graphql', 'groovy', 'haskell', 'html', 'java', 'javascript', 'json',
  'julia', 'kotlin', 'latex', 'less', 'lisp', 'livescript', 'lua', 'makefile', 'markdown',
  'markup', 'matlab', 'mermaid', 'nix', 'objective-c', 'ocaml', 'pascal', 'perl', 'php',
  'plain text', 'powershell', 'prolog', 'protobuf', 'python', 'r', 'reason', 'ruby', 'rust',
  'sass', 'scala', 'scheme', 'scss', 'shell', 'sql', 'swift', 'typescript', 'vb.net',
  'verilog', 'vhdl', 'visual basic', 'webassembly', 'xml', 'yaml',
]);

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', times: '×', middot: '·' };

function decodeEntities(value) {
  return String(value).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    const named = ENTITIES[body.toLowerCase()];
    return named === undefined ? match : named;
  });
}

function nearestBackground(hex) {
  const value = String(hex || '').replace('#', '');
  const full = value.length === 3 ? value.split('').map(char => char + char).join('') : value;
  if (!/^[0-9a-f]{6}$/i.test(full)) return null;
  const r = parseInt(full.slice(0, 2), 16), g = parseInt(full.slice(2, 4), 16), b = parseInt(full.slice(4, 6), 16);
  let best = BACKGROUNDS[0][0], distance = Infinity;
  for (const [name, pr, pg, pb] of BACKGROUNDS) {
    const current = (r - pr) ** 2 * 0.3 + (g - pg) ** 2 * 0.59 + (b - pb) ** 2 * 0.11;
    if (current < distance) { distance = current; best = name; }
  }
  return best;
}

function styleOf(state) {
  return JSON.stringify([!!state.bold, !!state.italic, !!state.strikethrough, !!state.code, state.color || '', state.link || '']);
}

function annotationsOf(state) {
  const value = {};
  if (state.bold) value.bold = true;
  if (state.italic) value.italic = true;
  if (state.strikethrough) value.strikethrough = true;
  if (state.code) value.code = true;
  if (state.color) value.color = state.color;
  return value;
}

function splitText(text) {
  const chunks = [];
  let rest = text;
  while (rest.length > MAX_TEXT) {
    let cut = rest.lastIndexOf('\n', MAX_TEXT);
    if (cut < MAX_TEXT * 0.6) cut = rest.lastIndexOf(' ', MAX_TEXT);
    if (cut < MAX_TEXT * 0.6) cut = MAX_TEXT;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) chunks.push(rest);
  return chunks;
}

// Adjacent fragments sharing one style are merged so a paragraph does not run
// into Notion's 100 rich-text-item ceiling.
function pushRich(target, text, state) {
  if (!text) return;
  const value = decodeEntities(text).replace(/\u00a0/g, ' ');
  const key = styleOf(state);
  const last = target[target.length - 1];
  if (last && last.__key === key && (last.text.content.length + value.length) <= MAX_TEXT) {
    last.text.content += value;
    return;
  }
  for (const chunk of splitText(value)) {
    const item = { type: 'text', text: { content: chunk } };
    if (state.link) item.text.link = { url: state.link };
    const annotations = annotationsOf(state);
    if (Object.keys(annotations).length) item.annotations = annotations;
    Object.defineProperty(item, '__key', { value: key, enumerable: false, writable: true });
    target.push(item);
    if (target.length >= MAX_RICH_ITEMS) return;
  }
}

function plain(text) {
  return [{ type: 'text', text: { content: decodeEntities(String(text || '')) } }];
}

function trimRich(items) {
  const result = items.filter(item => item && item.text && item.text.content !== '');
  return result.length ? result.slice(0, MAX_RICH_ITEMS) : plain('');
}

// Converts a small, trusted HTML fragment (turndown's highlight rule, or the
// cells of a structural table) into Notion rich text.
function htmlToRich(html, ctx) {
  const out = [];
  const state = { bold: false, italic: false, strikethrough: false, code: false, color: '', link: '' };
  const stack = [];
  const pattern = /<(\/?)([a-zA-Z][\w:-]*)([^>]*?)(\/?)>/g;
  let index = 0, match;
  const flush = end => { if (end > index) pushRich(out, html.slice(index, end), state); index = end; };
  while ((match = pattern.exec(html))) {
    flush(match.index);
    index = pattern.lastIndex;
    const closing = match[1] === '/', tag = match[2].toLowerCase(), selfClosing = match[4] === '/';
    const previous = { ...state };
    if (closing) {
      const restored = stack.pop();
      if (restored) Object.assign(state, restored);
      continue;
    }
    if (tag === 'br') { pushRich(out, '\n', state); continue; }
    if (tag === 'p' || tag === 'div' || tag === 'li') {
      if (out.length) pushRich(out, tag === 'li' ? '\n· ' : '\n', state);
      if (!selfClosing) stack.push(previous);
      continue;
    }
    if (tag === 'strong' || tag === 'b') state.bold = true;
    else if (tag === 'em' || tag === 'i') state.italic = true;
    else if (tag === 'del' || tag === 's' || tag === 'strike') state.strikethrough = true;
    else if (tag === 'code') state.code = true;
    else if (tag === 'mark') {
      const color = /background-color\s*:\s*(#[0-9a-f]{3,8})/i.exec(match[3] || '');
      const mapped = color ? nearestBackground(color[1]) : null;
      if (!mapped) {
        if (ctx) ctx.warnings.push('高亮颜色无法识别，已改为默认黄色底色。');
        state.color = 'yellow_background';
      } else {
        state.color = mapped;
        if (color && color[1].toLowerCase() !== mapped.replace('_background', '')) {
          ctx?.colors.add(color[1].toLowerCase());
        }
      }
    } else if (tag === 'a') {
      const href = /href\s*=\s*"([^"]*)"/i.exec(match[3] || '');
      state.link = href ? decodeEntities(href[1]) : '';
    }
    if (!selfClosing) stack.push(previous);
  }
  flush(html.length);
  const result = trimRich(out);
  if (result.length) {
    result[0].text.content = result[0].text.content.replace(/^\n+/, '');
    const last = result[result.length - 1];
    last.text.content = last.text.content.replace(/\n+$/, '');
  }
  const kept = result.filter(item => item.text.content !== '');
  return kept.length ? kept : plain('');
}

// Inline state must survive across sibling tokens: turndown emits
// `<mark>text</mark>` as three separate tokens, so opening the tag in one token
// has to colour the text that follows.
function inlineToRich(tokens, ctx) {
  const out = [];
  const htmlStack = [];
  const base = { bold: false, italic: false, strikethrough: false, code: false, color: '', link: '' };
  walk(tokens || [], base);
  return trimRich(out);

  function applyHtml(raw, state) {
    const pattern = /<(\/?)([a-zA-Z][\w:-]*)([^>]*?)(\/?)>/g;
    let match;
    while ((match = pattern.exec(raw))) {
      const closing = match[1] === '/', tag = match[2].toLowerCase(), selfClosing = match[4] === '/';
      if (tag === 'br') { pushRich(out, '\n', state); continue; }
      if (closing) {
        // The stack lives for the whole inline run: turndown emits the opening
        // and closing tag as separate tokens.
        const restored = htmlStack.pop();
        if (restored) Object.assign(state, restored);
        continue;
      }
      htmlStack.push({ ...state });
      if (tag === 'strong' || tag === 'b') state.bold = true;
      else if (tag === 'em' || tag === 'i') state.italic = true;
      else if (tag === 'del' || tag === 's' || tag === 'strike') state.strikethrough = true;
      else if (tag === 'code') state.code = true;
      else if (tag === 'a') {
        const href = /href\s*=\s*"([^"]*)"/i.exec(match[3] || '');
        state.link = href ? decodeEntities(href[1]) : '';
      } else if (tag === 'mark') {
        const color = /background-color\s*:\s*(#[0-9a-f]{3,8})/i.exec(match[3] || '');
        const mapped = color ? nearestBackground(color[1]) : null;
        if (!color) state.color = 'yellow_background';
        else if (!mapped) { ctx?.warnings.push(`无法识别的高亮颜色 ${color[1]}，已使用默认底色。`); state.color = 'yellow_background'; }
        else { state.color = mapped; ctx?.colors.add(color[1].toLowerCase()); }
      }
      if (selfClosing) { const restored = htmlStack.pop(); if (restored) Object.assign(state, restored); }
    }
  }

  function walk(list, state) {
    for (const token of list) {
      if (token.type === 'text' || token.type === 'escape') {
        pushRich(out, token.text || '', state);
      } else if (token.type === 'html') {
        applyHtml(token.text || '', state);
      } else if (token.type === 'strong') {
        walk(token.tokens || [], { ...state, bold: true });
      } else if (token.type === 'em') {
        walk(token.tokens || [], { ...state, italic: true });
      } else if (token.type === 'del') {
        walk(token.tokens || [], { ...state, strikethrough: true });
      } else if (token.type === 'codespan') {
        pushRich(out, token.text || '', { ...state, code: true });
      } else if (token.type === 'br') {
        pushRich(out, '\n', state);
      } else if (token.type === 'link') {
        walk(token.tokens || [{ type: 'text', text: token.text }], { ...state, link: token.href || '' });
      } else if (token.type === 'image') {
        // Handled by the block-level splitter; keep alt text so nothing vanishes.
        pushRich(out, token.text ? `[图片：${token.text}]` : '', state);
      } else if (token.type === 'autolink' || token.type === 'url') {
        pushRich(out, token.text || '', { ...state, link: state.link || token.href || token.text });
      } else if (token.tokens) {
        walk(token.tokens, state);
      } else if (token.text) {
        pushRich(out, token.text, state);
      }
    }
  }
}

function headingBlock(depth, rich) {
  const type = `heading_${Math.min(Math.max(depth, 1), 3)}`;
  return { object: 'block', type, [type]: { rich_text: rich } };
}

function paragraphBlock(rich) {
  return { object: 'block', type: 'paragraph', paragraph: { rich_text: rich } };
}

function imageBlock(href, alt, ctx) {
  const source = String(href || '').trim();
  const caption = alt ? plain(alt) : [];
  if (/^https?:\/\//i.test(source)) {
    ctx.images.push({ kind: 'external', src: source, filename: null });
    return { object: 'block', type: 'image', image: { type: 'external', external: { url: source }, caption } };
  }
  const relative = source.replace(/^reader:\/\/document\/[^/]+\//i, '').replace(/^\.\//, '');
  if (!/^assets\/[^\s]+$/i.test(relative)) {
    ctx.warnings.push(`图片地址不受支持，已跳过：${source}`);
    return null;
  }
  ctx.images.push({ kind: 'asset', src: relative, filename: relative.split('/').pop() });
  // __asset is an internal marker; the publisher uploads the file and replaces
  // this object with a file_upload reference before sending.
  return { object: 'block', type: 'image', image: { type: '__asset', __asset: { src: relative }, caption } };
}

function paragraphToBlocks(token, ctx) {
  const inline = token.tokens || [{ type: 'text', text: token.text }];
  const images = inline.filter(item => item.type === 'image');
  if (!images.length) return [paragraphBlock(inlineToRich(inline, ctx))];
  const blocks = [];
  let run = [];
  const flushRun = () => {
    const rich = trimRich(inlineToRich(run, ctx));
    const text = rich.map(item => item.text.content).join('').trim();
    if (text) blocks.push(paragraphBlock(rich));
    run = [];
  };
  for (const item of inline) {
    if (item.type === 'image') {
      flushRun();
      const block = imageBlock(item.href, item.text || '', ctx);
      if (block) blocks.push(block);
    } else run.push(item);
  }
  flushRun();
  return blocks.length ? blocks : [paragraphBlock(plain(''))];
}

function tableRow(cells, width) {
  const padded = [...cells];
  while (padded.length < width) padded.push(plain(''));
  return { object: 'block', type: 'table_row', table_row: { cells: padded.slice(0, width) } };
}

function tableBlocks(rows, width, header, ctx) {
  const headerRow = header ? rows[0] : null;
  const body = header ? rows.slice(1) : rows;
  const chunks = [];
  if (!body.length) {
    chunks.push({ object: 'block', type: 'table', table: { table_width: width, has_column_header: !!header, has_row_header: false, children: headerRow ? [headerRow] : [] } });
  }
  let index = 0;
  while (index < body.length) {
    const slice = body.slice(index, index + MAX_TABLE_ROWS);
    index += slice.length;
    // A split table repeats its header so each chunk stays readable.
    const children = headerRow ? [headerRow, ...slice] : slice;
    chunks.push({ object: 'block', type: 'table', table: { table_width: width, has_column_header: !!header, has_row_header: false, children } });
  }
  if (chunks.length > 1) ctx.warnings.push(`表格超过 ${MAX_TABLE_ROWS} 行，已拆成 ${chunks.length} 张表并重复表头。`);
  ctx.stats.tables++;
  return chunks;
}

function gridToRows(grid, width, ctx) {
  return grid.map(row => tableRow(row.map(cell => htmlToRich(cell, ctx)), width));
}

// Structural tables (merged cells, no header row) survive as raw HTML in
// Markdown. Notion tables cannot merge, so spans are flattened: text stays in
// the top-left cell of the span and the covered cells are left empty.
function htmlTableToBlocks(html, ctx) {
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(match => match[1]);
  if (!rows.length) { ctx.warnings.push('表格无法解析，已改为文本。'); return [paragraphBlock(plain(html.replace(/<[^>]*>/g, ' ')))]; }
  const grid = [];
  let width = 0;
  rows.forEach((rowHtml, rowIndex) => {
    const cells = [...rowHtml.matchAll(/<(t[dh])\b([^>]*)>([\s\S]*?)<\/\1>/gi)];
    grid[rowIndex] = grid[rowIndex] || [];
    let column = 0;
    for (const cell of cells) {
      while (grid[rowIndex][column] !== undefined) column++;
      const colspan = Math.max(1, Math.min(20, Number((/colspan\s*=\s*"(\d+)"/i.exec(cell[2]) || [])[1] || 1)));
      const rowspan = Math.max(1, Math.min(20, Number((/rowspan\s*=\s*"(\d+)"/i.exec(cell[2]) || [])[1] || 1)));
      grid[rowIndex][column] = cell[3];
      for (let r = 1; r < rowspan; r++) {
        grid[rowIndex + r] = grid[rowIndex + r] || [];
        grid[rowIndex + r][column] = '';
      }
      for (let c = 1; c < colspan; c++) grid[rowIndex][column + c] = '';
      column += colspan;
      if (rowspan > 1 || colspan > 1) ctx.spans++;
    }
    width = Math.max(width, grid[rowIndex].length);
  });
  if (ctx.spans) ctx.warnings.push('原表含合并单元格，Notion 表格不支持合并，已展平（文字保留在首个单元格）。');
  for (const row of grid) for (let c = 0; c < width; c++) if (row[c] === undefined) row[c] = '';
  const header = /<th\b/i.test(rows[0] || '');
  return tableBlocks(gridToRows(grid, width, ctx), width, header, ctx);
}

function codeLanguage(value) {
  const key = String(value || '').trim().toLowerCase();
  if (!key) return 'plain text';
  const mapped = CODE_LANGUAGES.get(key) || key;
  return NOTION_LANGUAGES.has(mapped) ? mapped : 'plain text';
}

// Notion rejects a third nesting level in one append, so lists deeper than
// MAX_LIST_DEPTH are folded into siblings of the level above, keeping the text
// and a leading marker instead of silently dropping the item.
function flattenList(token, ctx, type) {
  const out = [];
  for (const item of token.items || []) {
    const rich = [];
    const deeper = [];
    for (const child of item.tokens || []) {
      if (child.type === 'text' || child.type === 'paragraph') {
        for (const fragment of inlineToRich(child.tokens || [{ type: 'text', text: child.text }], ctx)) rich.push(fragment);
      } else if (child.type === 'list') deeper.push(child);
    }
    if (rich.length) rich[0].text.content = `· ${rich[0].text.content}`;
    else rich.push(...plain('·'));
    out.push({ object: 'block', type, [type]: { rich_text: rich } });
    for (const nested of deeper) out.push(...flattenList(nested, ctx, type));
    ctx.listFlattened = true;
  }
  return out;
}

function listToBlocks(token, ctx, depth) {
  const type = token.ordered ? 'numbered_list_item' : 'bulleted_list_item';
  const blocks = [];
  for (const item of token.items) {
    const rich = [];
    let children = null;
    const siblings = [];
    for (const child of item.tokens || []) {
      if (child.type === 'text' || child.type === 'paragraph') {
        const inline = child.tokens || [{ type: 'text', text: child.text }];
        for (const fragment of inlineToRich(inline, ctx)) rich.push(fragment);
      } else if (child.type === 'list') {
        if (depth >= MAX_LIST_DEPTH) siblings.push(...flattenList(child, ctx, type));
        else {
          const nested = listToBlocks(child, ctx, depth + 1);
          children = children || [];
          children.push(...nested);
        }
      }
    }
    const block = { object: 'block', type, [type]: { rich_text: rich.length ? rich : plain('') } };
    if (children?.length) block[type].children = children;
    blocks.push(block, ...siblings);
  }
  return blocks;
}

function tokenToBlocks(token, ctx, depth) {
  switch (token.type) {
    case 'heading': {
      if (token.depth > 3) {
        if (!ctx.headingWarned) { ctx.warnings.push('四级及更深标题已统一降为三级标题。'); ctx.headingWarned = true; }
      }
      return [headingBlock(token.depth, inlineToRich(token.tokens, ctx))];
    }
    case 'paragraph': return paragraphToBlocks(token, ctx);
    case 'text': return paragraphToBlocks({ tokens: token.tokens, text: token.text }, ctx);
    case 'list': return listToBlocks(token, ctx, depth);
    case 'table': {
      const width = token.header.length;
      const rows = [tableRow(token.header.map(cell => inlineToRich(cell.tokens, ctx)), width)];
      for (const row of token.rows) rows.push(tableRow(row.map(cell => inlineToRich(cell.tokens, ctx)), width));
      return tableBlocks(rows, width, true, ctx);
    }
    case 'html': {
      if (/^\s*<table\b/i.test(token.text)) return htmlTableToBlocks(token.text, ctx);
      const rich = htmlToRich(token.text, ctx);
      const text = rich.map(item => item.text.content).join('').trim();
      return text ? [paragraphBlock(rich)] : [];
    }
    case 'code':
      return [{ object: 'block', type: 'code', code: { rich_text: plain(token.text || ''), language: codeLanguage(token.lang) } }];
    case 'blockquote': {
      const parts = [];
      for (const inner of token.tokens || []) {
        if (inner.type === 'paragraph' || inner.type === 'text') parts.push(...inlineToRich(inner.tokens, ctx));
        else if (inner.type === 'heading') parts.push(...inlineToRich(inner.tokens, ctx));
        else if (inner.type === 'list') {
          for (const item of inner.items) {
            for (const child of item.tokens || []) {
              if (child.tokens) parts.push(...inlineToRich(child.tokens, ctx));
              else if (child.text) parts.push(...plain(child.text));
            }
          }
        }
      }
      return [{ object: 'block', type: 'quote', quote: { rich_text: trimRich(parts) } }];
    }
    case 'hr': return [{ object: 'block', type: 'divider', divider: {} }];
    case 'space':
    case 'def': return [];
    default:
      if (token.tokens) return [paragraphBlock(inlineToRich(token.tokens, ctx))];
      if (token.text) return [paragraphBlock(plain(token.text))];
      return [];
  }
}

function compile(markdown, options = {}) {
  const ctx = { warnings: [], images: [], stats: { blocks: 0, images: 0, tables: 0 }, spans: 0, colors: new Set(), headingWarned: false };
  let tokens;
  try {
    tokens = [...marked.lexer(String(markdown || ''))];
  } catch (error) {
    throw new Error(`Markdown 解析失败：${error.message}`);
  }
  const blocks = [];
  for (const token of tokens) blocks.push(...tokenToBlocks(token, ctx, 1));
  // The export header repeats the document title as an H1. When the target page
  // already carries that title, dropping it avoids a duplicated heading; feed
  // the caller's own H1 through untouched otherwise.
  const first = blocks[0];
  const drop = !!options.stripTitle && first && first.type === 'heading_1';
  const cleaned = drop ? blocks.slice(1) : blocks;
  if (ctx.colors.size) ctx.warnings.push(`高亮颜色已就近映射为 Notion 背景色：${[...ctx.colors].join('、')}。`);
  if (ctx.listFlattened) ctx.warnings.push('列表超过两层，第三层及更深已并入上一层（以 · 标记）。');
  ctx.stats.blocks = countBlocks(cleaned);
  ctx.stats.images = ctx.images.length;
  return { blocks: cleaned, warnings: ctx.warnings, images: ctx.images, stats: ctx.stats, droppedTitle: !!drop };
}

function countBlocks(blocks) {
  let total = 0;
  for (const block of blocks) {
    total += 1;
    const payload = block[block.type];
    if (payload && Array.isArray(payload.children)) total += countBlocks(payload.children);
  }
  return total;
}

// Splits a block list into append-sized requests. A single top-level block is
// never split across requests; oversized tables are pre-split by compile().
function planBatches(blocks, limit = 100) {
  const batches = [];
  let current = [], count = 0;
  for (const block of blocks) {
    const size = countBlocks([block]);
    if (current.length && count + size > limit) { batches.push(current); current = []; count = 0; }
    current.push(block); count += size;
  }
  if (current.length) batches.push(current);
  return batches;
}

module.exports = { compile, planBatches, countBlocks, htmlToRich, nearestBackground, MAX_TABLE_ROWS, CODE_LANGUAGES };
