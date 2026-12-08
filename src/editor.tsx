import { useEffect, useRef } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import { Extension, Mark, mergeAttributes, generateJSON, type Editor, type JSONContent } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table';
import type { Language, SelectionOrganizationRequest } from './types';
import { BilingualFocus } from './bilingual-highlight';

const Source = Extension.create({
  name: 'source',
  addGlobalAttributes() {
    return [{ types: ['paragraph', 'heading', 'image', 'table'], attributes: {
      page: { default: null, parseHTML: element => Number(element.getAttribute('data-page')) || null,
        renderHTML: attributes => attributes.page ? { 'data-page': attributes.page } : {} },
      sourceIds: { default: null, rendered: false },
      readingRole: { default:null, parseHTML:element=>element.getAttribute('data-reading-role'), renderHTML:attributes=>attributes.readingRole?{'data-reading-role':attributes.readingRole}:{} },
      sourceHeading: { default:false, parseHTML:element=>element.getAttribute('data-source-heading')==='true', renderHTML:attributes=>attributes.sourceHeading?{'data-source-heading':'true'}:{} },
      blockId: { default: null, parseHTML: element => element.getAttribute('data-block-id'),
        renderHTML: attributes => attributes.blockId ? { 'data-block-id': attributes.blockId } : {} }
    } }];
  }
});
const Annotation = Mark.create({
  name: 'annotation', inclusive: false,
  addAttributes() { return { id: { default: null, parseHTML: element => element.getAttribute('data-note-id') } }; },
  parseHTML() { return [{ tag: 'span[data-note-id]' }]; },
  renderHTML({ HTMLAttributes }) { return ['span', mergeAttributes({ class: 'annotation', 'data-note-id': HTMLAttributes.id }, { title: '关联备注' }), 0]; }
});

export const extensions = () => [StarterKit.configure({ link: { openOnClick: false } }), Source, Annotation, Highlight.configure({ multicolor: true }), Image, Table.configure({ resizable: false, renderWrapper: true, cellMinWidth: 80 }), TableRow, TableCell, TableHeader, BilingualFocus];
export function parseRichContent(html: string): JSONContent { return generateJSON(html, extensions()); }

export function selectedOrganization(editor: Editor, language: Language): SelectionOrganizationRequest {
  const blocks: SelectionOrganizationRequest['blocks'] = [];
  const ranges = editor.state.selection.ranges;
  function walk(node: typeof editor.state.doc, pos: number, path: number[]) {
    if (node.isTextblock) {
      const selected = ranges.map(range => ({ start: Math.max(0, range.$from.pos - pos - 1), end: Math.min(node.content.size, range.$to.pos - pos - 1) })).filter(range => range.start < range.end);
      if (selected.length) {
        const start = Math.min(...selected.map(range => range.start)), end = Math.max(...selected.map(range => range.end));
        let source = '';
        node.forEach(child => { source += child.isText ? child.text || '' : child.type.name === 'hardBreak' ? '\n' : '\ufffc'; });
        blocks.push({ path, start, end, source });
      }
      return;
    }
    node.forEach((child, offset, index) => walk(child, pos + (node.type.name === 'doc' ? 0 : 1) + offset, [...path, index]));
  }
  if (!editor.state.selection.empty) walk(editor.state.doc, 0, []);
  return { language, blocks };
}

export function noteIds(content: JSONContent): Set<string> {
  const ids = new Set<string>();
  const visit = (node: JSONContent) => {
    node.marks?.forEach(mark => { if (mark.type === 'annotation' && mark.attrs?.id) ids.add(mark.attrs.id); });
    node.content?.forEach(visit);
  };
  visit(content);
  return ids;
}

export function ReaderEditor({ content, language, editable, onReady, onChange, onPage, onNoteClick, onImage, onError }: {
  content: JSONContent | string; language: Language; editable: boolean;
  onReady: (editor: Editor | null, language: Language) => void;
  onChange: (content: JSONContent, language: Language) => void;
  onPage: (page: number) => void; onNoteClick: (id: string) => void;
  onImage: (image: HTMLImageElement, language: Language) => void;
  onError: (message: string) => void;
}) {
  const invalid = useRef(false);
  const editor = useEditor({
    extensions: extensions(),
    // Strict JSON validation protects saved documents. The HTML catch-all
    // checker also flags transparent table wrappers such as tbody, so imported
    // (already sanitized) HTML must use normal schema parsing instead.
    content, editable, enableContentCheck: typeof content !== 'string',
    onContentError: ({ error }) => { invalid.current = true; onError(`文档载入失败，保存数据已保留：${error.message}`); },
    editorProps: {
      attributes: { class: 'reader-prose', 'aria-label': language === 'english' ? '英文文档编辑器' : '中文文档编辑器', spellcheck: 'false' },
      handleClick: (view, _pos, event) => {
        const element = event.target as HTMLElement;
        // Figures are opened only in reading mode: while editing, a click on an
        // image must select it instead of covering the editor with a lightbox.
        if (!view.editable && element.tagName === 'IMG') { onImage(element as HTMLImageElement, language); return false; }
        const note = element.closest('[data-note-id]')?.getAttribute('data-note-id');
        if (note) onNoteClick(note);
        const page = Number(element.closest('[data-page]')?.getAttribute('data-page'));
        if (page) onPage(page);
        return false;
      }
    },
    onUpdate: ({ editor }) => { if (!invalid.current) onChange(editor.getJSON(), language); },
    onFocus: ({ editor }) => { if (!invalid.current) onReady(editor, language); },
    onSelectionUpdate: ({ editor }) => {
      if (invalid.current) return;
      onReady(editor, language);
      const pos = editor.state.selection.$from;
      for (let depth = pos.depth; depth > 0; depth--) {
        if (pos.node(depth).attrs.page) { onPage(pos.node(depth).attrs.page); break; }
      }
    }
  });
  useEffect(() => { if (editor && !invalid.current) onReady(editor, language); return () => onReady(null, language); }, [editor]);
  useEffect(() => { editor?.setEditable(editable && !invalid.current, false); }, [editor, editable]);
  useEffect(()=>{
    if(!editor)return;
    const decorate=()=>{editor.view.dom.querySelectorAll('td').forEach(cell=>{(cell as HTMLElement).dataset.numeric=/^[\s\d.,+\-−()%$€£¥/]+$/.test(cell.textContent||'')?'true':'false';});};
    decorate();editor.on('update',decorate);return()=>{editor.off('update',decorate);};
  },[editor]);
  return <EditorContent editor={editor} />;
}
