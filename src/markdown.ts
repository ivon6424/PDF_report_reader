import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import { marked } from 'marked';
import type { Document, Language } from './types';

export function markdownHtml(markdown: string): string {
  const source = marked.parse(markdown, { async: false }) as string;
  const parsed = new DOMParser().parseFromString(source, 'text/html');
  parsed.querySelectorAll('script, style, iframe, object, embed, form').forEach(node => node.remove());
  parsed.querySelectorAll('*').forEach(element => {
    [...element.attributes].forEach(attr => { if (attr.name.startsWith('on') || attr.name === 'style') element.removeAttribute(attr.name); });
    if (element.tagName === 'IMG') {
      const src = element.getAttribute('src') || '';
      if (!src.startsWith('reader://document/') && !src.startsWith('assets/')) element.remove();
    }
    if (element.tagName === 'A') {
      const href = element.getAttribute('href') || '';
      if (!/^(?:https?:\/\/|mailto:|#)/i.test(href) || /[\u0000-\u0020]/.test(href)) element.removeAttribute('href');
    }
  });
  return parsed.body.innerHTML;
}

export function initialHtml(doc: Document): string {
  const html = doc.html ? doc.html : markdownHtml(doc.markdown || '');
  return html.replace(/src="assets\//g, `src="${doc.assetBase}assets/`);
}

export function contentMarkdown(html: string, doc: Document): string {
  const service = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
  service.use(gfm);
  // Rich-text cells contain paragraphs and hard breaks; GFM cells must stay on
  // one physical line. Preserve intentional breaks as <br> inside that cell.
  service.addRule('tableParagraph', { filter: node => node.nodeName === 'P' && !!node.closest('td,th'), replacement: content => content + '<br>' });
  service.addRule('tableCell', { filter: ['th', 'td'], replacement: (content, node) => {
    const cell = node as HTMLTableCellElement;
    const value = content.replace(/\s*\n\s*/g, ' ').replace(/(?:<br>)+$/g, '').trim().replace(/(?<!\\)\|/g, '\\|');
    return (cell.cellIndex === 0 ? '| ' : ' ') + value + ' |';
  } });
  service.addRule('highlight', { filter: 'mark', replacement: (content, node) => {
    const color = (node as HTMLElement).getAttribute('data-color') || '#fff2a8';
    return `<mark style="background-color:${/^#[0-9a-f]{3,8}$/i.test(color) ? color : '#fff2a8'}">${content}</mark>`;
  } });
  service.addRule('annotation', { filter: node => node.nodeName === 'SPAN' && node.hasAttribute('data-note-id'), replacement: (content, node) => {
    const id = (node as HTMLElement).getAttribute('data-note-id');
    const index = doc.comments.findIndex(note => note.id === id);
    return content + (index >= 0 ? ` [备注 ${index+1}]` : '');
  } });

  service.addRule('structuralTable', { filter: node => node.nodeName === 'TABLE' && (Array.from((node as HTMLTableElement).rows[0]?.cells || []).some(cell => cell.tagName !== 'TH') || Array.from(node.querySelectorAll('td,th')).some(cell => Number(cell.getAttribute('colspan') || 1) > 1 || Number(cell.getAttribute('rowspan') || 1) > 1)), replacement: (_content, node) => {
    // GFM pipe tables cannot represent merged cells or a missing header row.
    const table = node.cloneNode(true) as HTMLElement;
    table.querySelectorAll('colgroup').forEach(element => element.remove());
    table.querySelectorAll('[data-note-id]').forEach(element => {
      const index = doc.comments.findIndex(note => note.id === element.getAttribute('data-note-id'));
      if (index >= 0) element.append(document.createTextNode(' [备注 ' + (index + 1) + ']'));
    });
    [table, ...table.querySelectorAll('*')].forEach(element => {
      for (const attr of [...element.attributes]) {
        if (!['colspan', 'rowspan', 'href', 'src', 'alt', 'title'].includes(attr.name) && !(element.tagName === 'MARK' && attr.name === 'style')) element.removeAttribute(attr.name);
      }
    });
    return '\n\n' + table.outerHTML + '\n\n';
  } });
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  // Tiptap emits a layout-only colgroup before tbody. Removing it allows the
  // GFM converter to recognize the real header row and emit a Markdown table.
  parsed.querySelectorAll('table colgroup').forEach(node => node.remove());
  return service.turndown(parsed.body.innerHTML);
}

export function clipboardHtml(markdown: string): string {
  const parsed = new DOMParser().parseFromString(marked.parse(markdown, { async: false }) as string, 'text/html');
  parsed.querySelectorAll('script, style, iframe, object, embed, form, link, meta, base').forEach(node => node.remove());
  parsed.querySelectorAll('*').forEach(element => {
    [...element.attributes].forEach(attr => {
      // Inline event handlers would travel with the paste. Styles do not: the
      // highlight colour and the table borders are ours and must survive.
      if (/^on/i.test(attr.name)) element.removeAttribute(attr.name);
      else if (attr.name === 'src' && !/^(assets\/|data:|https?:)/i.test(attr.value)) element.removeAttribute('src');
      else if (attr.name === 'href' && !/^(https?:\/\/|mailto:|#)/i.test(attr.value)) element.removeAttribute('href');
    });
    // Rich-text targets start from their own defaults, so the frame that makes
    // a pasted table readable has to be inline rather than in a stylesheet.
    if (element.tagName === 'TABLE') element.setAttribute('style', 'border-collapse:collapse;width:100%;margin:10px 0');
    else if (element.tagName === 'TD' || element.tagName === 'TH') element.setAttribute('style', 'border:1px solid #d8dee4;padding:6px 8px;vertical-align:top');
    else if (element.tagName === 'IMG') element.setAttribute('style', 'max-width:100%;height:auto');
  });
  const frame = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft YaHei',sans-serif;font-size:15px;line-height:1.75;color:#1f2328;max-width:820px";
  return `<div style="${frame}">${parsed.body.innerHTML}</div>`;
}

export function exportContent(html: string, doc: Document, language: Language, options: { includeCommentsList?: boolean } = {}): string {
  // 网页导入的文档必须带着来源地址出去：导出的 Markdown 离开应用后，这张纸
  // 是唯一还能说明"这段话出自哪里"的东西。
  const source = doc.webUrl ? ` · 原文 ${doc.webUrl}` : '';
  let output = `# ${doc.title}\n\n> ${language === 'english' ? '英文版本' : '中文译文'} · 转换与翻译结果需对照原文核对。${source}\n\n` + contentMarkdown(html, doc);
  // Notion publishing can carry the annotations as real comments instead; the
  // in-text [备注 N] markers stay either way so a comment still has an anchor.
  if (options.includeCommentsList !== false && doc.comments.length) {
    output += '\n\n## 备注\n\n';
    output += doc.comments.map((note, index) => `### 备注 ${index+1} · 第 ${note.page} 页 · ${note.language === 'english' ? '英文' : '中文'}${note.orphaned ? ' · 待重新关联' : ''}\n\n${note.quote ? `> ${note.quote.replaceAll('\n', '\n> ')}\n\n` : ''}${note.body}`).join('\n\n');
  }
  if (doc.notes) output += '\n\n## 阅读笔记\n\n' + doc.notes;
  return output + '\n';
}
