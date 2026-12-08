"""An independent, lossless word ledger for visual layout review.

This runs before publication regions are removed. Chart/table text remains in
the ledger but is represented by its immutable asset in the review plan.
"""
import hashlib
import re

VERSION = 1


def capture(page):
    from page_cache import capture_words
    return capture_words(page)


def evidence(page, words, blocks, auxiliary, nodes, warnings):
    number = page['number']
    objects = [b for b in blocks if b['page'] == number and b['kind'] in ('figure', 'vector', 'table')]
    node_map = {n.get('attrs', {}).get('blockId'): n for n in nodes}
    raw, units, risks = [], [], []
    def owner(w):
        x, y = (w['x0']+w['x1'])/2, (w['top']+w['bottom'])/2
        return next((b['id'] for b in objects if b['bbox'][0] <= x <= b['bbox'][2] and b['bbox'][1] <= y <= b['bbox'][3]), None)
    lines = []
    for index, w in enumerate(sorted(words, key=lambda w: (w['top'], w['x0']))):
        w = dict(w, id=f'v{VERSION}-p{number}-w{index}', representedBy=owner(w))
        raw.append(w)
        if w['representedBy']:
            continue
        row = next((r for r in reversed(lines[-6:]) if abs(r[0]['top']-w['top']) < 2.5), None)
        if row is None:
            row = []
            lines.append(row)
        row.append(w)
    for row in lines:
        fragments = [[]]
        for w in sorted(row, key=lambda w: w['x0']):
            if fragments[-1] and w['x0']-fragments[-1][-1]['x1'] > max(16, w['size']*1.6):
                fragments.append([])
            fragments[-1].append(w)
        for fragment in fragments:
            box = [min(w['x0'] for w in fragment), min(w['top'] for w in fragment), max(w['x1'] for w in fragment), max(w['bottom'] for w in fragment)]
            content = []
            for i, w in enumerate(fragment):
                value = w['text']
                if re.search('wingdings|zapfdingbats|symbol', w['fontname'], re.I) and value in ('n', 'l', '\uf06e', '\uf0b7'):
                    value = '•'
                n = {'type': 'text', 'text': (' ' if i else '') + value}
                if 'bold' in w['fontname'].lower():
                    n['marks'] = [{'type': 'bold'}]
                content.append(n)
            text = ''.join(n['text'] for n in content)
            ident = f'v{VERSION}-p{number}-l-' + hashlib.sha256('|'.join(w['id'] for w in fragment).encode()).hexdigest()[:12]
            hints = [a['kind'] for a in auxiliary if a['page'] == number and a.get('bbox') and a['bbox'][0]-2 <= box[0] and a['bbox'][2]+2 >= box[2] and a['bbox'][1]-2 <= box[1] and a['bbox'][3]+2 >= box[3]]
            source = next((b for b in blocks if b['page']==number and b['kind'] in ('text','ocr') and b['bbox'][0]-2 <= box[0] and b['bbox'][2]+2 >= box[2] and b['bbox'][1]-2 <= box[1] and b['bbox'][3]+2 >= box[3]), None)
            units.append({'id':ident, 'page':number, 'kind':'text', 'text':text, 'bbox':box, 'font':{'size':max(w['size'] for w in fragment),'bold':any(n.get('marks') for n in content)},
                          'wordIds':[w['id'] for w in fragment], 'excludedHints':hints, 'required':bool(source and source.get('role') in ('body','title','caption','source','list')),
                          'roleHint':source.get('role') if source else None,
                          'node':{'type':'paragraph','attrs':{'page':number,'blockId':ident,'sourceIds':[ident]},'content':content}})
    for b in objects:
        if b['id'] not in node_map:
            risks.append('missing-asset-node')
            continue
        units.append({**b, 'required':True, 'wordIds':[w['id'] for w in raw if w['representedBy']==b['id']], 'node':node_map[b['id']]})
    if any(b.get('columns', 1)>1 for b in blocks if b['page']==number):
        risks.append('multiple-columns')
    if any(u['kind']=='text' and not u['required'] and len(u['text'])>65 for u in units):
        risks.append('excluded-text-review')
    if any(u['kind']=='text' and not u['required'] and not u['excludedHints'] and page['height']*.1<u['bbox'][1]<page['height']*.9 and len(u['text'])>12 for u in units):
        risks.append('unassigned-content')
    if any(w['kind'] in ('table-layout','empty','ocr','low-confidence','vector') for w in warnings if w['page']==number):
        risks.append('extraction-review')
    if number == 1 and auxiliary:
        risks.append('cover-with-metadata')
    if not words:
        risks.append('no-text-layer')
    represented = [i for u in units for i in u.get('wordIds',[])]
    if len(represented)!=len(raw) or len(set(represented))!=len(raw):
        risks.append('word-coverage')
    return {'page':number, 'width':page['width'], 'height':page['height'], 'image':page['image'], 'words':raw, 'units':units, 'risks':sorted(set(risks))}
