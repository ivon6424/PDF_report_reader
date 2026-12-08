import { marked } from 'marked';
import { generateHTML, type JSONContent } from '@tiptap/core';
import { extensions } from './editor';

/**
 * Renders a language column straight from the saved document, so exporting
 * Chinese while the Chinese editor is not mounted (English reading mode)
 * still works. task() flushes first, so this is the latest saved content.
 */
export function contentHtml(content: JSONContent | null): string {
  return content ? generateHTML(content, extensions()) : '';
}

// Print rules are deliberately separate from the app's screen stylesheet. A
// printed report must not inherit the reading frame, editor chrome or theme;
// it only needs readable type, tidy tables and images that never split pages.
// Page margins are set by printToPDF (CSS @page margins and Chromium's custom
// margins conflict), so this stylesheet only declares the paper size.
const PRINT_CSS = `
@page { size: A4; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: "Microsoft YaHei", "PingFang SC", "Hiragino Sans GB", "SimSun", "Segoe UI", sans-serif;
  font-size: 11pt;
  line-height: 1.75;
  color: #1a1a1a;
  background: #fff;
  word-wrap: break-word;
  overflow-wrap: break-word;
}
h1, h2, h3, h4 { line-height: 1.4; color: #111; break-after: avoid; page-break-after: avoid; }
h1 { font-size: 19pt; margin: 0 0 10pt; padding-bottom: 7pt; border-bottom: 2px solid #2f5d8a; }
h2 { font-size: 14.5pt; margin: 16pt 0 7pt; }
h3 { font-size: 12.5pt; margin: 12pt 0 5pt; }
h4 { font-size: 11pt; margin: 10pt 0 4pt; }
p { margin: 0 0 8pt; }
blockquote {
  margin: 8pt 0 12pt; padding: 6pt 12pt;
  border-left: 3px solid #b9c9dc; background: #f6f8fb; color: #394a5c;
}
blockquote p { margin: 0 0 4pt; }
img {
  display: block; max-width: 100%; height: auto;
  margin: 10pt auto; break-inside: avoid; page-break-inside: avoid;
}
table {
  width: 100%; border-collapse: collapse; margin: 10pt 0; font-size: 9.5pt;
  break-inside: avoid; page-break-inside: avoid;
}
th, td { border: 1px solid #b8c3ce; padding: 5pt 7pt; vertical-align: top; text-align: left; }
th { background: #eef3f8; font-weight: 600; }
pre {
  white-space: pre-wrap; word-break: break-word;
  background: #f6f6f3; border: 1px solid #e1e1dc; padding: 8pt;
  break-inside: avoid; page-break-inside: avoid;
}
code { font-family: Consolas, "Courier New", monospace; font-size: 9.5pt; }
mark { background: #fff2a8; color: inherit; }
hr { border: 0; border-top: 1px solid #d8d8d8; margin: 14pt 0; }
a { color: #2f5d8a; text-decoration: none; }
ul, ol { margin: 0 0 8pt; padding-left: 22pt; }
li { margin: 0 0 3pt; }
`;

/**
 * Turns the exact Markdown that would be exported into a self-contained HTML
 * document. Images are left as local references here; the main process
 * replaces them with inline data URIs before printing, so the hidden print
 * window never needs the reader:// protocol or any file access.
 */
export function pdfHtml(markdown: string): string {
  const source = marked.parse(markdown, { async: false }) as string;
  const parsed = new DOMParser().parseFromString(source, 'text/html');
  parsed.querySelectorAll('script, style, iframe, object, embed, form').forEach(node => node.remove());
  parsed.querySelectorAll('*').forEach(element => {
    [...element.attributes].forEach(attr => {
      if (attr.name.startsWith('on') || attr.name === 'style') element.removeAttribute(attr.name);
      if (attr.name === 'href' && !/^(https?:\/\/|mailto:|#)/i.test(attr.value)) element.removeAttribute('href');
    });
  });
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>拾页导出</title><style>${PRINT_CSS}</style></head><body>${parsed.body.innerHTML}</body></html>`;
}
