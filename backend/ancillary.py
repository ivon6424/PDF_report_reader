"""Reversible ancillary classification using geometry and explicit content signals."""
import collections
import re

VERSION = 1
CONTACT = re.compile(r'[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:tel(?:ephone)?|phone|fax|contact|email|e-mail|电话|邮箱|联系方式)\s*[:：]|\+\d{1,3}[\s(]+\d', re.I)
PHONE = re.compile(r'^\+?[\d(][\d ()–-]{6,}\d$')
LEGAL = re.compile(r'copyright|all rights reserved|©|disclaimer|disclosures?|important legal|仅供参考|免责声明|版权所有|利益冲突', re.I)
NOTE = re.compile(r'^\s*(?:\d{1,3}[.)\s]|[*†‡]|notes?\s*[:：]|注\s*[:：]|附注|脚注)', re.I)
PROTECTED = re.compile(r'^\s*(?:sources?\s*[:：]|来源\s*[:：]|数据来源|单位\s*[:：]|units?\s*[:：]|figure\s+\d|table\s+\d|图\s*\d|表\s*\d)', re.I)
DATA_NOTE = re.compile(r'\b(?:units?|percent(?:age)?|basis points?|bps|seasonally adjusted|annualized|indexed to|base year|sample|survey|methodology|weighted|rebased|constant prices|real terms|nominal|forecast|estimate|shaded|dashed|axis|axes|series|calculations?)\b|单位|口径|样本|季调|年化|基期|基准|指数化|阴影|虚线|实线|坐标|预测|估算', re.I)

def is_phone(value):
    if not PHONE.fullmatch(value) or not 9 <= len(re.sub(r'\D', '', value)) <= 15 or len(re.findall(r'\d+',value))>5:
        return False
    if re.fullmatch(r'\d{4}[-/]\d{1,2}[-/]\d{1,2}', value):
        return False
    # A chart axis containing years is not a telephone number.
    if re.fullmatch(r'(?:\d{4}\s+){2,}\d{4}', value):
        return False
    return bool(re.search(r'[+()–-]', value) or re.match(r'^0\d{1,3}\s', value))

def classify_lines(lines, width, height, body_size, dividers=(), preferences=None):
    prefs = preferences or {}
    selected, active = [], None
    for line in sorted(lines, key=lambda row: (row['top'], row['x0'])):
        value = line['text'].strip()
        if not value or PROTECTED.search(value) or (NOTE.search(value) and DATA_NOTE.search(value)):
            active = None
            continue
        small = line.get('size', body_size) <= body_size * .92
        bottom = line['top'] >= height * .70
        divider = any(height * .62 < y < line['top'] and line['top'] - y < 90 for y in dividers)
        kind, reason = None, None
        telephone = is_phone(value)
        if prefs.get('ignoreContacts', True) and (CONTACT.search(value) or telephone) and (small or bottom or len(value) < 100):
            if len(value) < 160 or small:
                kind, reason = 'contact', '联系方式特征及字号／位置'
        if not kind and prefs.get('ignoreFootnotes', True):
            if LEGAL.search(value) and (bottom or small):
                kind, reason = 'legal', '版权／披露特征及字号／位置'
            elif bottom and small and (NOTE.search(value) or divider):
                kind, reason = 'footnote', '页底小字附注或分隔线下的附注'
            elif active and small and bottom and -1 <= line['top'] - active['bbox'][3] < body_size * 1.8 and abs(line['x0'] - active['bbox'][0]) < 20:
                kind, reason = active['kind'], active['reason']
        if not kind:
            active = None
            continue
        box = [line['x0'], line['top'], line['x1'], line['bottom']]
        if active and active['kind'] == kind and -1 <= box[1] - active['bbox'][3] < body_size * 1.8 and abs(box[0] - active['bbox'][0]) < 20:
            active['text'] += '\n' + value
            active['bbox'] = [min(active['bbox'][0], box[0]), active['bbox'][1], max(active['bbox'][2], box[2]), box[3]]
        else:
            active = dict(kind=kind, text=value, bbox=box, reason=reason, confidence='high')
            selected.append(active)
    return selected

def digital_regions(page, preferences=None):
    from layout import split_columns, body_font, publication_fragments
    rows = []
    for word in sorted(page.extract_words(x_tolerance=2, y_tolerance=3, extra_attrs=['size']), key=lambda w: (w['top'], w['x0'])):
        row = next((r for r in reversed(rows[-5:]) if abs(r['top'] - word['top']) < 3), None)
        if row is None:
            row = dict(top=word['top'], bottom=word['bottom'], x0=word['x0'], x1=word['x1'], words=[])
            rows.append(row)
        row['words'].append(word)
        row['x1'] = max(row['x1'], word['x1'])
        row['bottom'] = max(row['bottom'], word['bottom'])
    groups, _ = split_columns(rows, page.width, body_font(page))
    groups = publication_fragments(groups)
    rows = [dict(words=g, top=min(w['top'] for w in g), bottom=max(w['bottom'] for w in g), x0=min(w['x0'] for w in g), x1=max(w['x1'] for w in g)) for g in groups]
    for row in rows:
        row['text'] = ' '.join(w['text'] for w in row['words'])
        row['size'] = sum(w['size'] * len(w['text']) for w in row['words']) / max(1, sum(len(w['text']) for w in row['words']))
    sizes = collections.Counter(round(c['size'], 1) for c in page.chars if c.get('text', '').strip())
    body = sizes.most_common(1)[0][0] if sizes else 11
    dividers = [line['top'] for line in page.lines if abs(line['top'] - line['bottom']) < 2 and line['x1'] - line['x0'] > 40]
    try:
        tables = [t.bbox for t in page.find_tables() if len(t.rows) >= 2 and len(t.rows[0].cells) >= 2]
    except Exception:
        tables = []
    rows = [r for r in rows if not any(r['x0'] < b[2] and r['x1'] > b[0] and r['top'] < b[3] and r['bottom'] > b[1] for b in tables)]
    margins = [c for c in page.chars if not c.get('upright', True) and (c['x1'] < page.width*.035 or c['x0'] > page.width*.965)]
    margin_regions = []
    for side in (False, True):
        chars = [c for c in margins if (c['x0'] > page.width*.5) == side]
        if chars:
            margin_regions.append(dict(kind='margin-art', text=''.join(c['text'] for c in chars), bbox=[min(c['x0'] for c in chars), min(c['top'] for c in chars), max(c['x1'] for c in chars), max(c['bottom'] for c in chars)], reason='页面外侧旋转标识，独立于正文栏', confidence='high'))
    return classify_lines(rows, page.width, page.height, body, dividers, preferences) + margin_regions

def ocr_regions(results, width, height, page_width, page_height, preferences=None):
    sx, sy = page_width / width, page_height / height
    lines = []
    for box, text, score in results or []:
        xs, ys = [point[0] * sx for point in box], [point[1] * sy for point in box]
        lines.append(dict(text=text, x0=min(xs), x1=max(xs), top=min(ys), bottom=max(ys), size=max(ys)-min(ys), score=score))
    heights = sorted(line['size'] for line in lines)
    body = heights[len(heights)//2] if heights else 11
    return classify_lines([line for line in lines if line['score'] >= .90], page_width, page_height, body, preferences=preferences)

def cleanup_plan(args):
    import pdfplumber
    from layout import font_info, body_font
    regions, headings = [], []
    with pdfplumber.open(args['source']) as pdf:
        for number, page in enumerate(pdf.pages, 1):
            regions.extend({**region, 'page': number} for region in digital_regions(page, args.get('preferences')))
            typical = body_font(page)
            for block in args.get('blocks', []):
                if block.get('page') != number or block.get('kind') != 'text' or not block.get('bbox'):
                    continue
                size, bold, _ = font_info(page, block['bbox'])
                value = block.get('text', '')
                if size / max(typical, 1) >= 1.28 and len(value) < 180 and block['bbox'][3]-block['bbox'][1] < size*1.7 and not PROTECTED.search(value):
                    headings.append(dict(id=block['id'], level=1 if size>=typical*2.2 else 2 if size>=typical*1.6 else 3))
    return {'regions': regions, 'headings': headings, 'version': VERSION}
