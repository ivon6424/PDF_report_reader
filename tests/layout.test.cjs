const { test } = require('node:test');
const assert = require('node:assert/strict');
const { reflow, text } = require('../electron/layout.cjs');
const p = (id, value, marks) => ({ type: 'heading', attrs: { blockId: id, page: 1, level: 3 }, content: [{ type: 'text', text: value, ...(marks ? { marks } : {}) }] });

test('PDF line wraps merge while user words, highlights and note anchors survive', () => {
  const marks = [{ type: 'annotation', attrs: { id: 'saved-note' } }, { type: 'highlight' }];
  const source = { type: 'doc', content: [p('p1', '第 1 页'),
    { type: 'image', attrs: { blockId: 'p1-vector-1', src: 'assets/old.png' } },
    p('p1-text-1', 'A wrapped'), p('p1-text-2', 'title', marks),
    p('p1-text-3', 'Edited summary'), p('p1-text-4', 'continues here.'),
    p('p1-table-0-label', '原表影像'),
    { type: 'image', attrs: { blockId: 'p1-table-0-image', src: 'assets/table.png' } }] };
  const result = reflow(source, { remove: ['p1-vector-1'], groups: [
    { ids: ['p1-text-1', 'p1-text-2'], tag: 'heading', level: 1 },
    { ids: ['p1-text-3', 'p1-text-4'], tag: 'paragraph' }] }, 'english');
  assert.equal(result.content.length, 2);
  assert.equal(result.content[0].attrs.level, 1);
  assert.equal(text(result.content[0]), 'A wrapped title');
  assert.deepEqual(result.content[0].content.at(-1).marks, marks);
  assert.equal(text(result.content[1]), 'Edited summary continues here.');
  assert.equal(source.content.length, 8, 'migration must not modify its input');
});

test('Chinese paragraphs reflow without inserted spaces and bullet notes stay attached', () => {
  const source = { type: 'doc', content: [p('a', '• 保留译文'), p('b', '及备注。', [{ type: 'annotation', attrs: { id: 'zh' } }])] };
  const result = reflow(source, { groups: [{ ids: ['a', 'b'], tag: 'paragraph', bullet: true }] }, 'chinese');
  assert.equal(result.content[0].type, 'bulletList');
  assert.equal(text(result), '保留译文及备注。');
  assert.equal(result.content[0].content[0].content[0].content.at(-1).marks[0].attrs.id, 'zh');
});

test('Removing a standalone bullet never leaves an invalid empty text leaf', () => {
  const source = { type: 'doc', content: [{ type: 'paragraph', attrs: { blockId: 'bullet' }, content: [
    { type: 'text', text: '• ' }, { type: 'text', text: 'Keep this sentence', marks: [{ type: 'bold' }] }
  ] }] };
  const result = reflow(source, { groups: [{ ids: ['bullet'], tag: 'paragraph', bullet: true }] }, 'english');
  const paragraph = result.content[0].content[0].content[0];
  assert.equal(paragraph.content.length, 1);
  assert.equal(paragraph.content[0].text, 'Keep this sentence');
});


test('TOC migration archives only unchanged sidebar blocks and preserves edited or annotated material', () => {
  const { separateAuxiliary } = require('../electron/layout.cjs');
  const source = { layoutVersion: 2, blocks: ['body','toc','edited','marked'].map(id => ({ id, kind: 'text', text: id })),
    english: { type: 'doc', content: [p('body','body'),p('toc','toc'),p('edited','User revision'),p('marked','marked',[{ type: 'annotation', attrs: { id: 'note' } }])] },
    chinese: { type: 'doc', content: [p('body','正文'),p('toc','目录')] }, comments: [{ id: 'note' }] };
  const before = structuredClone(source);
  const result = separateAuxiliary(source, { ids: ['toc','edited','marked'], regions: [{ page: 1, kind: 'toc-sidebar' }], version: 3 });
  assert.deepEqual(source, before);
  assert.deepEqual(result.english.content.map(n => n.attrs.blockId), ['body','edited','marked']);
  assert.equal(result.chinese.content.length, 1);
  assert.equal(result.auxiliary[0].savedContent.english[0].attrs.blockId, 'toc');
  assert.equal(result.auxiliary[0].savedContent.chinese[0].content[0].text, '目录');
  assert.deepEqual(result.comments, source.comments);
  assert.equal(result.layoutVersion, 3);
  assert.ok(result.warnings.some(w => w.kind === 'auxiliary-edited'));
});
