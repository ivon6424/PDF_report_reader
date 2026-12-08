"""Document-wide reading model: publication zones, article flow, and source audit.

Decisions are made from the entire PDF (repeated objects/lines and section context),
before extracting paragraphs or graphics. No publisher names or report IDs are used.
"""
import collections
import hashlib
import re
from html.parser import HTMLParser

from ancillary import CONTACT, LEGAL, PROTECTED, DATA_NOTE, digital_regions, is_phone
from captions import CAPTION
from layout import auxiliary_regions, body_font, caption_figures, captioned_figures, split_columns, table_fallbacks, publication_fragments
from tables import table_regions, table_grid

# 7 drops printed edge strips from the page before any block is built, so the
# reading text no longer carries margin control codes.
VERSION = 7
ROLE = re.compile(r'\b(?:analyst|strategist|economist|research associate|head of|chief (?:investment|operating|financial)|research director|author|written by)\b|分析师|研究员|作者|联系人|执业证书', re.I)
LEGAL_HEADING = re.compile(r'^(?:(?:important|research|regulatory|required)(?: research)? disclosures?|disclosures?(?: appendix)?|analyst certification|(?:[\w&.-]+\s+){0,5}disclaimers?|legal (?:notice|information)|免责声明|重要声明|分析师声明|信息披露|风险声明)\b', re.I)
LEGAL_PHRASES = re.compile(r'\b(?:this (?:report|material|research|publication)|not (?:be |a |an )?(?:construed|investment advice|offer)|conflicts? of interest|analyst certification|regulatory (?:disclosures?|authority)|all rights reserved|past performance|investment (?:banking|recommendation)|securities and exchange|registered (?:office|with)|distribution of this|professional (?:clients|investors)|financial (?:conduct|services) authority|without (?:prior )?written|terms and conditions|no (?:representation|warranty)|copyright|disclaimers?|disclosures?)\b|本报告|本研究|未经.*许可|不构成.*建议|版权所有|法律声明|免责|利益冲突', re.I)
CAPTION = CAPTION  # re-exported: worker and layout share one caption vocabulary
SUITABILITY = re.compile(r'\b(?:not suitable for all|investors should have experience|financial resources to absorb (?:any )?losses)\b', re.I)
DIRECTORY_RANK = re.compile(r'\b(?:MD|ED|VP|Associate|Managing Director|Executive Director|Vice President)\b')
DATE = re.compile(r'^(?:date|日期|\d{1,2}\s+[A-Za-z]+\s+20\d{2}|[A-Za-z]+\s+\d{1,2},?\s+20\d{2}|20\d{2}[-/.年]\d{1,2}[-/.月]\d{1,2}日?)$', re.I)
PANEL_LABEL = re.compile(r'^(?:table of contents|contents|disclosur|important disclosures?|analyst certification|glossary|see team page|team page|corrected)\b', re.I)
SENTENCE_END = re.compile(r'[.!?。！？;；]$')
# Regions that describe how the report was published. A table rectangle that
# happens to cover one of them must not veto it: that was how a cover-page
# author strip ended up in the article as an image of a table.
PUBLICATION_KINDS = {'author-block', 'publication-sidebar', 'toc-sidebar'}


def contains(box, region, tolerance=1):
    return region[0]-tolerance <= (box[0]+box[2])/2 <= region[2]+tolerance and region[1]-tolerance <= (box[1]+box[3])/2 <= region[3]+tolerance


def overlaps(a, b):
    return a[0] < b[2] and a[2] > b[0] and a[1] < b[3] and a[3] > b[1]


def major_overlap(box, panel, ratio=.5):
    """Most of this box lies inside the panel."""
    width = max(0, min(box[2], panel[2]) - max(box[0], panel[0]))
    height = max(0, min(box[3], panel[3]) - max(box[1], panel[1]))
    return width * height > max(1, (box[2] - box[0]) * (box[3] - box[1])) * ratio


def lines_for(page, with_gutter=False):
    upright = page.filter(lambda o: o.get('object_type') != 'char' or o.get('upright', True))
    words = upright.extract_words(x_tolerance=2, y_tolerance=3, extra_attrs=['size', 'fontname'])
    rows = []
    for word in sorted(words, key=lambda w: (round(w['top']/3)*3, w['x0'])):
        row = next((r for r in reversed(rows[-6:]) if abs(r['top']-word['top']) < 3), None)
        if row is None:
            row = dict(top=word['top'], bottom=word['bottom'], x0=word['x0'], x1=word['x1'], words=[])
            rows.append(row)
        row['words'].append(word)
        row['x1'] = max(row['x1'], word['x1'])
        row['bottom'] = max(row['bottom'], word['bottom'])
    groups, gutter = split_columns(rows, page.width, body_font(page))
    groups = publication_fragments(groups)
    rows = [dict(words=g, top=min(w['top'] for w in g), bottom=max(w['bottom'] for w in g), x0=min(w['x0'] for w in g), x1=max(w['x1'] for w in g)) for g in groups]
    for row in rows:
        row['text'] = ' '.join(w['text'] for w in row['words'])
        sizes = collections.Counter()
        for w in row['words']:
            sizes[round(w['size'], 1)] += len(w['text'])
        row['size'] = sizes.most_common(1)[0][0]
        row['bbox'] = [row[k] for k in ('x0', 'top', 'x1', 'bottom')]
    return (rows,gutter) if with_gutter else rows


def canonical(text):
    # Normalize a changing page number, but never normalize analytical values.
    text = re.sub(r'\b(?:page|页)\s*\d+|\d+\s*/\s*\d+', '#', text, flags=re.I)
    text = re.sub(r'^\d{1,4}\s+(?=[A-Za-z])|(?<=[A-Za-z])\s+\d{1,4}$', '', text)
    return re.sub(r'\s+', ' ', text).strip().lower()


def region(kind, box, text, reason):
    return dict(kind=kind, bbox=list(box), text=text, reason=reason, confidence='high')


def author_regions(rows, page, typical, protected_boxes=()):
    """Locate contact panels by either left or right alignment, before page roles."""
    output = []
    for anchor in rows:
        value = anchor['text']
        if any(overlaps(anchor['bbox'], box) for box in protected_boxes):
            continue
        if not (CONTACT.search(value) or is_phone(value) or (ROLE.search(value) and len(value)<100)):
            continue
        if anchor['x1']-anchor['x0']>page.width*.4 or len(value)>140:
            continue
        peers = [r for r in rows if min(abs(r['x0']-anchor['x0']),abs(r['x1']-anchor['x1']))<12
                 and r['x1']-r['x0']<page.width*.4 and len(r['text'])<120 and r['size']<=typical*1.15
                 and not PROTECTED.search(r['text']) and not CAPTION.search(r['text'])
                 and not any(overlaps(r['bbox'],box) for box in protected_boxes)
                 and not re.search(r'[!?。！？]$|(?<!\bplc)(?<!\bInc)(?<!\bLtd)\.$',r['text'])]
        selected = [anchor]
        for direction in (-1,1):
            edge = anchor['top'] if direction<0 else anchor['bottom']
            candidates = [r for r in peers if (r['top']<anchor['top'] if direction<0 else r['top']>anchor['top'])]
            for row in sorted(candidates,key=lambda r:r['top'],reverse=direction<0):
                gap = edge-row['bottom'] if direction<0 else row['top']-edge
                if gap>16 or abs(row['top']-anchor['top'])>75:break
                selected.append(row);edge=row['top'] if direction<0 else row['bottom']
        output.append(region('author-block',[min(r['x0'] for r in selected),min(r['top'] for r in selected),max(r['x1'] for r in selected),max(r['bottom'] for r in selected)],'\n'.join(r['text'] for r in sorted(selected,key=lambda r:r['top'])),'独立作者栏中的姓名、职位及联系方式（支持左右对齐）'))
    # Union rectangles from adjacent staff entries must not leave a punctuation
    # fragment of an intervening affiliation line at the edge of the panel.
    for r in rows:
        if r['size']>=typical*.85 or r['x1']-r['x0']>page.width*.4 or len(r['text'])>140:
            continue
        if not re.search(r'\b(?:bank|securities|limited|broking|branch|ltd)\b',r['text'],re.I):
            continue
        if any(a['bbox'][1]<=r['top']<=a['bbox'][3] and abs(r['x0']-a['bbox'][0])<4 for a in output):
            output.append(region('author-block',r['bbox'],r['text'],'作者栏内的小字机构名称'))
    return output


def merge_overlaps(regions, gap=16):
    """One panel, not one box per contact line.

    ``author_regions`` starts from every row that looks like a name or a
    contact detail, so a three-author cover produced seven overlapping boxes.
    Overlapping boxes then multiply the exclusion list and cannot be extended
    as a single column.
    """
    merged = []
    for item in sorted(regions, key=lambda r: r['bbox'][1]):
        box = list(item['bbox'])
        for other in merged:
            if (box[0] <= other['bbox'][2] + 2 and box[2] >= other['bbox'][0] - 2
                    and box[1] <= other['bbox'][3] + gap and box[3] >= other['bbox'][1] - gap):
                other['bbox'] = [min(other['bbox'][0], box[0]), min(other['bbox'][1], box[1]),
                                 max(other['bbox'][2], box[2]), max(other['bbox'][3], box[3])]
                for line in item['text'].split('\n'):
                    if line and line not in other['text'].split('\n'):
                        other['text'] += '\n' + line
                break
        else:
            merged.append({**item, 'bbox': box})
    return merged


def extend_panel(panel, rows, typical):
    """A glossary and its labels sit just below the last contact line.

    They belong to the same publishing column. Only short, unpunctuated rows in
    that column are absorbed, so running prose is never pulled in.
    """
    box = list(panel['bbox'])
    text = panel['text']
    for row in sorted([r for r in rows if r['top'] >= box[3] - 1 and abs(r['x0'] - box[0]) < 12],
                      key=lambda r: r['top']):
        if row['top'] - box[3] > max(24, row['size'] * 4):
            break
        if len(row['text'].split()) > 8 or SENTENCE_END.search(row['text']) or row['size'] > typical * 1.2:
            break
        box[2], box[3] = max(box[2], row['x1']), row['bottom']
        text += '\n' + row['text']
    return {**panel, 'bbox': box, 'text': text}


def publication_panels(page, rows, gutter=None):
    """A framed panel in the page margin that carries publishing metadata.

    A cover page lists its date, series, authors, contact details and glossary
    inside a real rectangle. The panel heading is not always extractable text,
    so the keyword anchor in ``layout.auxiliary_regions`` misses it, and the
    table model then claims the strip as a data table - which is how an
    unrelated information column reached the article as a cropped image.
    Evidence is geometric and content-based, never publisher-specific.
    """
    panels = []
    for rect in page.rects:
        box = [rect['x0'], rect['top'], rect['x1'], rect['bottom']]
        width, height = box[2] - box[0], box[3] - box[1]
        if not (.10 * page.width <= width <= .50 * page.width and .15 * page.height <= height <= .60 * page.height):
            continue
        if not (box[0] > page.width * .60 or box[2] < page.width * .40):
            continue
        if gutter is not None:
            right = box[0] > page.width * .5
            if right and box[0] < gutter + 6:
                continue
            if not right and box[2] > gutter - 6:
                continue
        inside = [r for r in rows if r['x0'] >= box[0] - 2 and r['x1'] <= box[2] + 3
                  and r['top'] >= box[1] - 2 and r['bottom'] <= box[3] + 2]
        if len(inside) < 3:
            continue
        # A caption or a data source line belongs to the article body.
        if any(CAPTION.search(r['text']) or re.match(r'^\s*(?:source|note|来源|注)\s*[:：]', r['text'], re.I)
               for r in inside):
            continue
        if not any(CONTACT.search(r['text']) or ROLE.search(r['text']) or PANEL_LABEL.search(r['text'])
                   for r in inside):
            continue
        # A framed aside with real prose is a body column, not publishing matter.
        if any(len(r['text'].split()) >= 9 and SENTENCE_END.search(r['text']) for r in inside):
            continue
        area = max(1, width * height)
        if any(max(0, min(box[2], i['x1']) - max(box[0], i['x0']))
               * max(0, min(box[3], i['bottom']) - max(box[1], i['top'])) > area * .15 for i in page.images):
            continue
        if any(r['bbox'] == box for r in panels):
            continue
        panels.append(region('publication-sidebar', box, '\n'.join(r['text'] for r in inside),
                             '页边带外框的出版信息栏（日期／署名／术语表／目录），不含正文'))
    return panels


def contact_strip(item):
    """A short block of names, e-mails or job titles is not a one-row table.

    A two-author strip repeats its left and right alignment exactly like a grid,
    so the alignment detector reports it as a table and the reader gets a table
    of names. Contact evidence plus a shallow box is the distinguishing signal;
    a real data table of this height carries numbers, not addresses.
    """
    box = item['bbox']
    if box[3] - box[1] > 60:
        return False
    lines = [line for line in str(item.get('text') or '').split('\n') if line.strip()]
    if not lines or len(lines) > 5:
        return False
    hits = sum(bool(CONTACT.search(line) or is_phone(line) or ROLE.search(line)) for line in lines)
    return hits >= 1


def rotated_labels(page, box):
    """Rotated glyphs inside a box mean chart category labels, not a data table.

    A plot's rotated axis and category labels repeat at column starts, which is
    the very evidence the alignment detector looks for. Catching a sentence of
    the article inside such a "table" turned it into an image of a table.
    """
    inside = [c for c in page.chars if c.get('text', '').strip()
              and box[0] - 1 <= c['x0'] and c['x1'] <= box[2] + 1
              and box[1] - 1 <= c['top'] and c['bottom'] <= box[3] + 1]
    rotated = sum(1 for c in inside if not c.get('upright', True))
    return rotated >= 8 and rotated > len(inside) * .3


def prose_outside_authors(rows, page, authors):
    """Any substantive residual prose vetoes a whole-page staff classification."""
    candidates = [r for r in rows if page.height*.12<r['top']<page.height*.88
            and not any(contains(r['bbox'],a['bbox']) for a in authors)
            and not CONTACT.search(r['text']) and not LEGAL_PHRASES.search(r['text'])
            and not LEGAL.search(r['text']) and not SUITABILITY.search(r['text']) and not CAPTION.search(r['text'])
            and len(r['text'])>=65 and (len(r['text'].split())>=9 or len(re.findall(r'[\u3400-\u9fff]',r['text']))>=30)]
    # A row of adjacent office addresses can also be long. Look for sentence
    # evidence or sustained prose in its own column, not length alone.
    return [r for r in candidates if re.search(r'[。！？;!?]|[a-z]\.(?:\s|$)|\b(?:is|are|was|were|has|have|had|will|would|could|should|expect|shows?|increased?|declined?)\b',r['text'],re.I)
            or len(re.findall(r'[\u3400-\u9fff]',r['text']))>=30
            or any(other is not r and abs(other['x0']-r['x0'])<15 and 0<abs(other['top']-r['top'])<r['size']*2 for other in candidates)]


def band_rows(page):
    """Rows inside the header/footer bands only.

    Model-covered pages skip the full layout scan on purpose (it dominated the
    import time). They still have to contribute their top and bottom lines to the
    cross-page repetition evidence, otherwise the header rules lose those pages
    and their running furniture stays in the body.
    """
    rows = []
    for word in sorted(page.extract_words(x_tolerance=2, y_tolerance=3), key=lambda w: (w['top'], w['x0'])):
        top = word['top']
        if not (top < page.height * .12 or top > page.height * .88):
            continue
        row = next((r for r in rows if abs(r['top'] - top) < 3), None)
        if row is None:
            row = {'page': 0, 'top': top, 'text': '', 'size': word.get('size', 10), 'x0': word['x0'], 'x1': word['x1']}
            rows.append(row)
        row['text'] = (row['text'] + ' ' + word['text']).strip()
    return rows


def document_profile(pages, preferences=None, planned=None):
    prefs = preferences or {}
    planned=planned or {}
    # Pages covered by a model plan still feed the repeated-row statistics (from
    # their header/footer bands only, see band_rows), but skip the full layout
    # scan they are exempt from. Excluding them entirely used to break the
    # cross-page evidence: the pages the model touched kept their running
    # furniture in the body while every other page lost it.
    layouts = [(band_rows(p), None) if i + 1 in planned else lines_for(p, with_gutter=True) for i, p in enumerate(pages)]
    rows_by_page = [rows for rows,_ in layouts]
    repeated = collections.defaultdict(set)
    repeated_styles = collections.defaultdict(set)
    labels = collections.defaultdict(set)
    image_counts = collections.defaultdict(set)
    for number, (page, rows) in enumerate(zip(pages, rows_by_page)):
        for row in rows:
            labels[canonical(row['text'])].add(number)
            if row['top'] < page.height*.12 or row['top'] > page.height*.88:
                repeated[canonical(row['text'])].add(number)
                repeated_styles[(canonical(row['text']),round(row['size']))].add(number)
        for item in page.images:
            try:
                fingerprint = hashlib.sha256(item['stream'].get_data()).hexdigest()
            except Exception:
                fingerprint = str((round(item['width'], 1), round(item['height'], 1), round(item['top'], 1)))
            item['_reading_fingerprint'] = fingerprint
            image_counts[fingerprint].add(number)
    output = []
    in_disclosure = False
    for number, (page, rows) in enumerate(zip(pages, rows_by_page), 1):
        if number in planned:
            record=planned[number]
            role='preflight-excluded' if all(r['role'] in ('legal','author','publication','decoration') for r in record['regions']) else 'article'
            # A disclosure section confirmed on any page stays open for the
            # pages after it, including pages reviewed by the model.
            in_disclosure = role=='preflight-excluded'
            output.append(dict(page=number,role=role,regions=[],titleBoxes=[]))
            continue
        typical = body_font(page)
        text = '\n'.join(r['text'] for r in rows)
        main_rows = [r for r in rows if page.height*.07 < r['top'] < page.height*.9]
        legal_hits = len(LEGAL_PHRASES.findall('\n'.join(r['text'] for r in main_rows)))
        captions = [r for r in rows if CAPTION.search(r['text'])]
        legal_title = any(LEGAL_HEADING.search(r['text']) for r in rows if page.height*.04<r['top']<page.height*.25)
        contacts = sum(bool(CONTACT.search(r['text'])) for r in rows)
        roles = sum(bool(ROLE.search(r['text'])) for r in rows)
        # A research/data appendix remains article content. Explicit boilerplate
        # and staff directories are the only full-page exclusions.
        resumed_heading = any(r['size']>=typical*1.3 and not LEGAL_HEADING.search(r['text']) and not re.match(r'^(?:appendix\s*\d*\s*$|additional information\s*$)',r['text'],re.I) for r in main_rows[:5])
        # A section may continue without repeating its heading or legal terms.
        # End its scope only at a new analytical heading, chart or table, rather
        # than let unlabelled continuation pages leak back into the article.
        continuing_legal = output and output[-1]['role']=='legal-section' and not resumed_heading and abs(typical-body_font(pages[number-2]))<1.5
        # Once a disclosure section is open, a continuation page needs less
        # evidence than a first page: boilerplate usually repeats the section
        # without repeating its heading or a fixed count of legal phrases.
        continued_legal = (in_disclosure and not captions and not resumed_heading and legal_hits >= 6)
        legal_page = prefs.get('ignoreFootnotes', True) and not captions and ((legal_title and legal_hits >= 3) or legal_hits >= 12 or continuing_legal or continued_legal)
        # A contact count is only a candidate signal. First isolate its columns;
        # body prose elsewhere must never be discarded with the contact panel.
        authors = author_regions(rows,page,typical)
        residual_prose = prose_outside_authors(rows,page,authors)
        directory_roles=sum(bool(ROLE.search(r['text']) or DIRECTORY_RANK.search(r['text'])) for r in rows)
        directory_page = prefs.get('ignoreContacts', True) and not captions and contacts >= 3 and directory_roles >= 4 and not residual_prose
        directory_tables = table_regions(page, layouts[number - 1][1]) if directory_page else None
        if directory_tables:directory_page=False
        if legal_page or directory_page:
            kind = 'legal-section' if legal_page else 'staff-directory'
            in_disclosure = legal_page
            output.append(dict(page=number, role=kind, regions=[region(kind, [0, 0, page.width, page.height], text, '整页内容为披露声明或机构人员目录')], titleBoxes=[]))
            continue
        # One region model decides every table on the page: ruling lines give
        # bounds, text alignment gives the tabular evidence, and furniture
        # detected below can never be claimed as a table. Everything downstream
        # consumes this single list.
        # Publishing matter is settled BEFORE the table model: an author strip
        # or a framed cover panel is often made of aligned short rows, which is
        # exactly the evidence an alignment-only table detector looks for.
        author_panels = merge_overlaps(authors) if prefs.get('ignoreContacts', True) else []
        author_panels = [extend_panel(panel, rows, typical) for panel in author_panels]
        panel_regions = publication_panels(page, rows, layouts[number - 1][1])
        furniture_boxes = [r['bbox'] for r in auxiliary_regions(page) + digital_regions(page, prefs) + panel_regions]
        furniture_boxes += [r['bbox'] for r in author_panels]
        # A chart's own axis grid is not a data table: captioned figure areas are
        # excluded before the table model runs, then charts are recomputed below.
        fallback_tables = table_regions(page, layouts[number - 1][1],
                                        avoid=furniture_boxes + caption_figures(page, []))
        fallback_tables = [t for t in fallback_tables
                           if not any(major_overlap(t['bbox'], p['bbox']) for p in panel_regions + author_panels)
                           and not rotated_labels(page, t['bbox'])
                           and not contact_strip(t)]
        fallback_tables.extend(table_fallbacks(page, [{'bbox': t['bbox']} for t in fallback_tables]))
        # Tables are rebuilt as editable grids. A region whose grid cannot be
        # proven keeps its text in the article instead of becoming a picture.
        for item in fallback_tables:
            item['grid'] = table_grid(page, item['bbox'])
        # A region lying inside a larger proven table is that same table. Both
        # would emit rows, and the shared text would appear twice.
        proven = sorted([item for item in fallback_tables if item.get('grid')],
                        key=lambda item: (item['grid']['bbox'][2] - item['grid']['bbox'][0]) * (item['grid']['bbox'][3] - item['grid']['bbox'][1]),
                        reverse=True)
        kept = []
        for item in proven:
            box = item['grid']['bbox']
            area = max(1, (box[2] - box[0]) * (box[3] - box[1]))
            if any(max(0, min(box[2], other[2]) - max(box[0], other[0])) * max(0, min(box[3], other[3]) - max(box[1], other[1])) > area * .5
                   for other in kept):
                item['grid'] = None
                item['nested'] = True
                continue
            kept.append(box)
        tables = [item['grid'] for item in fallback_tables if item.get('grid')]
        table_boxes = [t['bbox'] for t in fallback_tables]
        chart_pairs = captioned_figures(page, table_boxes)
        chart_boxes = [box for box, _ in chart_pairs]
        protected_boxes = chart_boxes + table_boxes
        extras = [r for r in auxiliary_regions(page) + digital_regions(page, prefs) if not any(overlaps(r['bbox'],c) for c in protected_boxes)]
        extras.extend(panel_regions)
        for panel in [r for r in extras if r['kind']=='toc-sidebar']:
            above = sorted([r for r in rows if abs(r['x0']-panel['bbox'][0])<15 and r['bottom']<panel['bbox'][1] and panel['bbox'][1]-r['top']<100 and r['x1']<=panel['bbox'][2]+2 and len(r['text'])<100],key=lambda r:r['top'])
            if above:
                extras.append(region('publication-sidebar',[panel['bbox'][0]-2,above[0]['top'],panel['bbox'][2],panel['bbox'][3]],'\n'.join(r['text'] for r in above)+'\n'+panel['text'],'目录侧栏及其连续的日期、机构、作者信息'))
        title_boxes = []
        for row in rows:
            value, box = row['text'], row['bbox']
            if PROTECTED.search(value) or CAPTION.search(value):
                continue
            at_edge = row['top'] < page.height*.12 or row['top'] > page.height*.88
            if at_edge and len(value.strip())>=4 and len(repeated_styles[(canonical(value),round(row['size']))]) >= 2:
                extras.append(region('running-furniture', box, value, '跨页重复的页眉／页脚，位于正文之外'))
            elif at_edge and re.fullmatch(r'(?:page\s*)?\d+(?:\s*/\s*\d+)?', value.strip(), re.I):
                extras.append(region('running-furniture', box, value, '独立页码'))
            # An opaque delivery code below all body/footer text is not prose.
            elif row['top'] > page.height*.94 and re.fullmatch(r'[A-Za-z0-9+/=_-]{12,}', value) and re.search('[a-z]', value) and re.search('[A-Z]', value) and re.search('[0-9]', value):
                extras.append(region('delivery-mark', box, value, '页面外缘的投递识别码'))
            elif len(labels[canonical(value)])>=3 and len(value)<75 and re.search(r'\bresearch\b|研究',value,re.I) and (value==value.upper() or row['size']<typical*.85) and any(PROTECTED.search(r['text']) and 0<=row['top']-r['bottom']<22 for r in rows):
                extras.append(region('publisher-label',box,value,'跨页重复、位于图表来源之后的机构署名'))

        # Legal footers can have the SAME font size as the body. Follow the
        # entire connected text area rather than remove one matching line.
        if prefs.get('ignoreFootnotes', True):
            anchors = [r for r in rows if r['top'] > page.height*.78 and LEGAL.search(r['text']) and not PROTECTED.search(r['text'])]
            for anchor in anchors:
                start=anchor
                for row in sorted([r for r in rows if r['top']<anchor['top'] and abs(r['x0']-anchor['x0'])<4 and r['size']<=anchor['size']+1],key=lambda r:r['top'],reverse=True):
                    if start['top']-row['bottom']>max(14,anchor['size']*1.5) or PROTECTED.search(row['text']) or CAPTION.search(row['text']) or (row['size']>=typical*.92 and re.search(r'[.!?。！？]$',row['text'])):break
                    start=row
                follow = [r for r in rows if r['top'] >= start['top']-1 and r['x0'] >= anchor['x0']-4 and r['size'] <= anchor['size']+1 and not PROTECTED.search(r['text'])]
                group, bottom = [], start['top']
                for row in sorted(follow, key=lambda r:r['top']):
                    if row['top']-bottom > max(18, anchor['size']*2):
                        break
                    group.append(row); bottom = max(bottom, row['bottom'])
                if group:
                    extras.append(region('legal', [min(r['x0'] for r in group), start['top'], max(r['x1'] for r in group), bottom], '\n'.join(r['text'] for r in group), '页底完整披露段落，含前后续行'))

        if prefs.get('ignoreContacts', True):
            # Re-run against the final protected boxes, then merge: the earlier
            # pass had to settle the table model and cannot know the charts.
            author_panels=merge_overlaps(author_regions(rows,page,typical,protected_boxes))
            author_panels=[extend_panel(panel, rows, typical) for panel in author_panels]
            extras.extend(author_panels)
            # Compact labels above a margin-aligned contact column belong to
            # the publishing panel, while adjacent article headings stay outside.
            if author_panels:
                first=min(a['bbox'][1] for a in author_panels)
                right_side=all(a['bbox'][0]>page.width*.65 for a in author_panels)
                left_side=all(a['bbox'][2]<page.width*.35 for a in author_panels)
                above=[r for r in rows if 0<first-r['bottom']<65 and len(r['text'])<55 and r['size']<=typical*1.3
                       and (right_side and r['x0']>page.width*.65 or left_side and r['x1']<page.width*.35)
                       and not PROTECTED.search(r['text']) and not CAPTION.search(r['text'])]
                for row in above:extras.append(region('publication-sidebar',row['bbox'],row['text'],'作者边栏上方的独立出版分类标签'))

        # Identify the article title from its relationship to the first sustained
        # prose column; cover mastheads and metadata precede this title.
        title_band = None
        if number == 1:
            prose = [r for r in rows if len(r['text']) >= 75 and r['x1']-r['x0'] >= page.width*.42 and abs(r['size']-typical)<1 and r['top'] < page.height*.7]
            start = next((r for i,r in enumerate(prose[:-1]) if 0 < prose[i+1]['top']-r['bottom'] < typical*2 and abs(prose[i+1]['x0']-r['x0']) < 30), None)
            if start:
                titles = [r for r in rows if r['bottom'] <= start['top']+1 and r['size'] >= typical*1.5 and r['x0'] < start['x0']+40 and r['x1'] >= start['x0']+50 and len(r['text'].strip())>=6
                          and not any(contains(r['bbox'],[i['x0'],i['top'],i['x1'],i['bottom']]) and i['top']<page.height*.1 and i['width']<page.width*.35 for i in page.images)]
                if titles:
                    largest=max(r['size'] for r in titles)
                    titles=[r for r in titles if r['size']>=largest-.5]
                    last = max(titles, key=lambda r:r['top'])
                    title = [last]
                    for row in sorted([r for r in titles if r['top'] < last['top']], key=lambda r:r['top'], reverse=True):
                        if title[-1]['top']-row['bottom'] > row['size'] or abs(row['size']-last['size']) > 1:
                            break
                        title.append(row)
                    title_boxes = [r['bbox'] for r in title]
                    title_band = [0, min(r['top'] for r in title), page.width, start['top']-2]
                    title_top = min(r['top'] for r in title)
                    publishing = roles or contacts or any(len(image_counts[i['_reading_fingerprint']]) >= 2 for i in page.images)
                    if publishing and title_top > 15:
                        extras.append(region('publication-header', [0, 0, page.width, title_top-3], '\n'.join(r['text'] for r in rows if r['bottom'] < title_top-2), '文章主标题之前的机构抬头、栏目和日期'))

        # Branding is a small repeated object in the page margin; analytical
        # images/charts in the article area are not removed by image size alone.
        for item in page.images:
            box = [item[k] for k in ('x0', 'top', 'x1', 'bottom')]
            at_edge = box[3] < page.height*.14 or box[1] > page.height*.9
            small = item['width'] < page.width*.25 and item['height'] < page.height*.14
            duplicate = len(image_counts[item['_reading_fingerprint']]) >= 2
            has_caption = any(abs(r['bottom']-box[1]) < 28 and r['x0'] < box[2] and r['x1'] > box[0] for r in captions)
            title_background = title_band and box[3]<=title_band[3]+2 and overlaps(box,title_band) and not has_caption
            margin_strip = item['height']>page.height*.8 and item['width']<page.width*.12 and (box[2]<page.width*.14 or box[0]>page.width*.86)
            if title_background or margin_strip or (at_edge and small and not has_caption and (duplicate or roles or contacts)):
                # PDF images may sit BEHIND a real title. Exclude the image
                # object, never the overlaid text using its bounding rectangle.
                kind = 'publisher-decoration' if title_background or margin_strip else 'publisher-logo'
                extras.append({**region(kind, box, '[出版装饰图片]', '标题区背景或与出版信息并列的机构标识'), 'imageOnly': True})
        # Collapse exact duplicate classifications to keep the audit readable.
        unique = {}
        for item in extras:
            if any(overlaps(item['bbox'],box) for box in protected_boxes) and item['kind'] not in PUBLICATION_KINDS:
                continue
            # A contact line inside a recognised panel is the panel's own text.
            if item not in panel_regions and any(contains(item['bbox'], panel['bbox']) for panel in panel_regions):
                continue
            unique[tuple(round(v,1) for v in item['bbox'])] = item
        # An article page with real content ends any open disclosure section;
        # an empty page in between must not break the chain.
        if rows:in_disclosure=False
        output.append(dict(page=number, role='article', gutter=layouts[number-1][1], regions=list(unique.values()), titleBoxes=title_boxes, tables=tables, fallbackTables=fallback_tables, charts=chart_boxes, chartCaptions=[text for _, text in chart_pairs]))
    return output


class RichParser(HTMLParser):
    """Parse only HTML generated by the extraction worker into editor JSON."""
    TYPES = {'p':'paragraph','ul':'bulletList','ol':'orderedList','li':'listItem','table':'table','tr':'tableRow','td':'tableCell','th':'tableHeader'}
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = {'type':'doc','content':[]}
        self.stack = [self.root]
        self.marks = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in ('strong','b','em','i'):
            self.marks.append({'type':'bold' if tag in ('strong','b') else 'italic'}); return
        if tag == 'br':
            self.stack[-1].setdefault('content',[]).append({'type':'hardBreak'}); return
        kind = 'heading' if re.fullmatch(r'h[1-6]',tag) else 'image' if tag=='img' else self.TYPES.get(tag)
        if not kind:
            return
        node = {'type':kind}
        source = {k:v for k,v in dict(page=int(attrs.get('data-page',0)) or None, blockId=attrs.get('data-block-id'), sourceHeading=attrs.get('data-source-heading')=='true' or None, readingRole=attrs.get('data-reading-role')).items() if v is not None}
        if kind=='heading':source['level']=int(tag[1])
        if kind=='image':source.update(src=attrs['src'],alt=attrs.get('alt',''))
        if kind in ('tableCell','tableHeader'):
            source.update(colspan=int(attrs.get('colspan',1)),rowspan=int(attrs.get('rowspan',1)))
        if source:node['attrs']=source
        if kind!='image':node['content']=[]
        self.stack[-1].setdefault('content',[]).append(node)
        if kind!='image':self.stack.append(node)

    def handle_endtag(self, tag):
        if tag in ('strong','b','em','i'):
            if self.marks:self.marks.pop()
        elif tag in self.TYPES or re.fullmatch(r'h[1-6]',tag):
            if len(self.stack)>1:self.stack.pop()

    def handle_data(self, value):
        if self.stack[-1]['type'] not in ('paragraph','heading') or not value:
            return
        node={'type':'text','text':value}
        if self.marks:node['marks']=[dict(m) for m in self.marks]
        self.stack[-1].setdefault('content',[]).append(node)


def rich_content(html):
    parser=RichParser();parser.feed(html)
    return parser.root
