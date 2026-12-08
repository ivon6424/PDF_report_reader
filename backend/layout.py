"""Geometric paragraph reflow for digital PDF text (no OCR required)."""
import collections
import re

LAYOUT_VERSION = 3

def publication_fragments(groups):
    """Split independent margin text before applying contact/legal predicates.

    Prose gutter inference deliberately ignores small author fonts. A metadata
    predicate must not receive the neighbouring body line as part of its input.
    This is only used for publication classification, not paragraph reflow.
    """
    result = []
    for group in groups:
        parts = [[]]
        for word in sorted(group, key=lambda w: w['x0']):
            previous = parts[-1][-1] if parts[-1] else None
            if previous and word['x0']-previous['x1'] > max(12, min(word.get('size',10), previous.get('size',10))*1.6):
                parts.append([])
            parts[-1].append(word)
        result.extend(parts)
    return result

def cuts_prose(page, box, body_size):
    """Reject an inferred graphic box that cuts through sustained body lines.

    PDF path bounds can extend beyond their visible clipping region. Padding
    such a box must not turn neighbouring paragraph words into image content.
    """
    words = page.extract_words(x_tolerance=2, y_tolerance=3, extra_attrs=['size'])
    rows = []
    for word in words:
        if word['size'] < body_size*.95:
            continue
        row = next((r for r in rows if abs(r[0]['top']-word['top'])<3), None)
        if row is None:
            row=[];rows.append(row)
        row.append(word)
    hits = 0
    for row in rows:
        if len(row)<8 or len(' '.join(w['text'] for w in row))<60:
            continue
        left,right=min(w['x0'] for w in row),max(w['x1'] for w in row)
        top,bottom=min(w['top'] for w in row),max(w['bottom'] for w in row)
        if right-left<page.width*.35 or top>=box[3] or bottom<=box[1]:
            continue
        if left<box[2] and right>box[0] and (left<box[0]-3 or right>box[2]+3):
            hits+=1
    return hits>=2

def split_columns(word_rows, width, body_size, gutter=None, infer=True):
    """Infer a sustained central gutter, including gaps below the old 32pt cut."""
    support = collections.defaultdict(set)
    starts = collections.defaultdict(list)
    for ri,row in enumerate(word_rows):
        words=sorted(row['words'],key=lambda w:w['x0'])
        for i,word in enumerate(words):
            if not width*.3<word['x0']<width*.8 or word.get('size',body_size)<body_size*.8:continue
            if i and word['x0']-words[i-1]['x1']<max(9,body_size*.8):continue
            if len(' '.join(w['text'] for w in words[i:]))<20:continue
            starts[round(word['x0']/2)*2].append((ri,word['x0']))
        for i,(left,right) in enumerate(zip(words,words[1:])):
            gap=right['x0']-left['x1']
            if gap<max(9,body_size) or gap>width*.25:continue
            if len(' '.join(w['text'] for w in words[:i+1]))<15 or len(' '.join(w['text'] for w in words[i+1:]))<15:continue
            for x in range(int(max(left['x1']+2,width*.3)),int(min(right['x0']-2,width*.7)),2):support[x//2*2].add(ri)
    best=max((len(v) for v in support.values()),default=0)
    if infer and starts:
        anchor,observations=max(starts.items(),key=lambda item:len(item[1]))
        if len(observations)>=max(3,len(word_rows)*.06):
            anchor=sum(x for _,x in observations)/len(observations)
            ends=[]
            for row in word_rows:
                words=sorted(row['words'],key=lambda w:w['x0'])
                left=[w for w in words if w['x1']<anchor-7]
                if left and left[0]['x0']<width*.35 and len(' '.join(w['text'] for w in left))>=20:
                    # Use complete left runs. Text traversing the proposed
                    # boundary belongs to a spanning paragraph, not a column.
                    if any(w['x0']<anchor-3<w['x1'] for w in words):continue
                    if any(abs(w['x0']-anchor)<3 for w in words) or words[-1]['x1']<anchor-7:
                        ends.append(max(w['x1'] for w in left))
            if len(ends)>=3:
                edge=sorted(ends)[int((len(ends)-1)*.9)]
                if 7<anchor-edge<width*.25:gutter=(edge+anchor)/2
    if infer and gutter is None and best>=max(3,len(word_rows)*.08):
        positions=sorted(x for x,v in support.items() if len(v)==best)
        gutter=positions[len(positions)//2]
    if infer and gutter is None:
        # A single pair of captioned figures can form two columns inside a
        # otherwise single-column article; it has too few prose rows to vote.
        paired=[]
        for row in word_rows:
            words=sorted(row['words'],key=lambda w:w['x0'])
            labels=[i for i,w in enumerate(words) if re.fullmatch(r'figure|chart|exhibit',w['text'],re.I)]
            if len(labels)!=2:continue
            i=labels[1];gap=words[i]['x0']-words[i-1]['x1']
            if 7<gap<width*.25 and width*.3<words[i]['x0']<width*.8:
                paired.append((words[i]['x0']+words[i-1]['x1'])/2)
        if paired:gutter=sorted(paired)[len(paired)//2]
    groups=[]
    for row in word_rows:
        parts=[[]]
        for word in sorted(row['words'],key=lambda w:w['x0']):
            previous=parts[-1][-1] if parts[-1] else None
            crosses=previous and gutter is not None and previous['x1']<=gutter<=word['x0'] and word['x0']-previous['x1']>=max(7,body_size*.7)
            if previous and (crosses or word['x0']-previous['x1']>max(32,body_size*3)
                or (word['text'].lower() in ('figure','chart','exhibit') and any(w['text'].lower() in ('figure','chart','exhibit') for w in parts[-1]))):parts.append([])
            parts[-1].append(word)
        groups.extend(parts)
    return groups,gutter

def join_text(left, right):
    # A printed line break is not a paragraph boundary. Keep explicit hyphens;
    # remove only discretionary soft hyphens, whose meaning is unambiguous.
    if left.endswith('\u00ad'):
        return left[:-1] + right
    if left.endswith('-') and right[:1].islower():
        return left + right
    if re.search(r'[\u3400-\u9fff]$', left) and re.match(r'[\u3400-\u9fff，。；：！？]', right):
        return left + right
    return left.rstrip() + ' ' + right.lstrip()

def bullet(text):
    return bool(re.match(r'^\s*[•●▪◦]\s*', text))

def list_start(text):
    return bullet(text) or bool(re.match(r'^\s*\d+[.)]\s+', text))

def paragraph_groups(items, body_size):
    groups = []
    for item in items:
        previous = groups[-1] if groups else None
        gap = item['top'] - previous['bottom'] if previous else 0
        compatible = previous and item['page'] == previous['page'] and abs(item['size'] - previous['size']) < .8 and item.get('column')==previous.get('column') and item.get('band')==previous.get('band')
        hanging = previous and list_start(previous['text']) and 0 <= item['x0']-previous['x0'] <= body_size*3
        same_column = previous and (abs(item['x0'] - previous['x0']) < max(16, body_size) or hanging)
        # Keep separate list items, changes in type, and true paragraph gaps.
        merge = compatible and same_column and not list_start(item['text']) and -item['size']*.4 <= gap <= item['size'] * .65
        if merge and item['bold'] != previous['bold'] and item['size'] > body_size * 1.15:
            merge = False
        if merge:
            previous['ids'].extend(item['ids'])
            previous['content'] = (previous.get('content','')+item.get('content','') if previous['text'].endswith('-') and item['text'][:1].islower()
                                   else join_text(previous.get('content', ''), item.get('content', '')))
            previous['text'] = join_text(previous['text'], item['text'])
            previous['bottom'] = item['bottom']
            previous['x1'] = max(previous['x1'], item['x1'])
        else:
            groups.append(dict(item))
    for group in groups:
        ratio = group['size'] / max(body_size, 1)
        short = len(group['text']) < 200
        heading = short and (ratio >= 1.7 or (ratio >= 1.28 and group['bottom'] - group['top'] < group['size'] * 3.7) or (ratio >= 1.15 and group['bold'] and group['bottom']-group['top']<group['size']*3.7) or
                             (group['bold'] and bool(re.match(r'^FIGURE\s+\d+[.:]', group['text']))))
        group['tag'] = 'heading' if heading else 'paragraph'
        group['level'] = 1 if ratio >= 2.2 else 2 if ratio >= 1.6 else 3
        group['bullet'] = bullet(group['text']) and not heading
    return groups

def font_info(page, bbox):
    # Old versions stored the page width as x1. Use the actual selected glyphs
    # near the block's left edge to keep author sidebars out of the estimate.
    x0, top, _, bottom = bbox
    chars = [c for c in page.chars if top - 1 <= c['top'] <= bottom - 1 and c['x0'] >= x0 - 2
             and c.get('text', '').strip()]
    first_line = [c for c in chars if abs(c['top'] - top) < 3]
    if first_line:
        chars = first_line
    sizes = collections.Counter(round(c['size'], 1) for c in chars)
    size = sizes.most_common(1)[0][0] if sizes else 10
    bold = sum('bold' in c.get('fontname', '').lower() for c in chars) > len(chars) * .5
    return size, bold, max((c['x1'] for c in chars), default=x0 + 100)

def body_font(page):
    sizes = collections.Counter(round(c['size'], 1) for c in page.chars if c.get('text', '').strip())
    return sizes.most_common(1)[0][0] if sizes else 11

def page_furniture(pages):
    candidates = []
    for number, page in enumerate(pages, 1):
        rows = []
        for word in sorted(page.extract_words(x_tolerance=2, y_tolerance=3), key=lambda w: (w['top'], w['x0'])):
            if not (word['top'] < 40 or word['top'] > page.height - 40):
                continue
            row = next((r for r in rows if abs(r['top'] - word['top']) < 3), None)
            if row is None:
                row = {'page': number, 'top': word['top'], 'words': []}
                rows.append(row)
            row['words'].append(word)
        for row in rows:
            value = ' '.join(w['text'] for w in sorted(row['words'], key=lambda w: w['x0']))
            canonical = re.sub(r'\s+\d+\s*$', '', value)
            candidates.append(dict(page=number, top=row['top'], text=value, canonical=canonical))
    counts = collections.Counter(c['canonical'] for c in candidates)
    return [c for c in candidates if counts[c['canonical']] >= 2 or c['text'].strip() == str(c['page'])]

def furniture_line(text, top, number, furniture):
    value = re.sub(r'\s+', ' ', text).strip()
    return any(f['page'] == number and abs(f['top'] - top) < 4 and value in f['text'] for f in furniture)

def is_page_art(box, page):
    area = max(0, box[2]-box[0]) * max(0, box[3]-box[1])
    text = [c for c in page.chars if box[0] <= c['x0'] <= box[2] and box[1] <= c['top'] <= box[3] and c.get('text', '').strip()]
    # Background panels and large text-containing crops are not charts.
    return area > page.width * page.height * .28 or len(text) > 600

def text_rows(page, x_tolerance=2, y_tolerance=3):
    """One entry per printed row. A crop edge that lands inside one of these
    removes the upper or lower half of a line from the image, and that half then
    exists nowhere: the article never had it either."""
    groups = {}
    for word in page.extract_words(x_tolerance=x_tolerance, y_tolerance=y_tolerance):
        groups.setdefault(round(word['top'] / 2) * 2, []).append(word)
    rows = []
    for key in sorted(groups):
        words = sorted(groups[key], key=lambda w: w['x0'])
        rows.append({'top': min(w['top'] for w in words),
                     'bottom': max(w['bottom'] for w in words),
                     'x0': words[0]['x0'], 'x1': words[-1]['x1'],
                     'words': words})
    return rows


def snap_to_rows(box, rows, pad=.6, minimum=12, height=None):
    """Move a crop edge off any row it would cut through.

    The edge always moves outwards. Shrinking looked tidier but cut real data:
    table cells in the left and right column interleave vertically, so a cell
    that is mostly outside the box still belongs to the table, and stepping
    past it removed a whole row of numbers. A slightly larger crop can repeat a
    line that also appears in the article; a smaller one loses it entirely.
    Returns None when the result would be too thin to show anything, so the
    caller can fall back to the untouched box.
    """
    x0, top, x1, bottom = box
    # Moving an edge can put it inside the next row up or down, so repeat until
    # nothing moves. Three passes settle every layout seen so far.
    for _ in range(3):
        moved = False
        for row in rows:
            if row['x1'] < x0 + 2 or row['x0'] > x1 - 2:
                continue
            if row['top'] < top < row['bottom'] and row['top'] - pad < top:
                top = row['top'] - pad
                moved = True
            if row['top'] < bottom < row['bottom'] and row['bottom'] + pad > bottom:
                bottom = row['bottom'] + pad
                moved = True
        if not moved:
            break
    top = max(0, top)
    if height:
        bottom = min(height, bottom)
    if bottom - top < minimum or bottom <= top:
        return None
    return (x0, top, x1, bottom)


def _caption_continuation(line, caption, tables):
    """A wrapped title or a subtitle line, never the first row of a matrix.

    Chart titles routinely wrap and carry a subtitle set at a different weight.
    Merging only identical fonts left that subtitle outside the caption block,
    so the crop started above it and the subtitle then existed only inside the
    image. Geometry decides instead, and a matrix's own header row is excluded
    because it sits inside the table rectangle.
    """
    if abs(line['x0'] - caption['x0']) > 6:
        return False
    # A wrapped title never runs wider than the line above it. Chart-internal
    # labels can, and absorbing one widened the crop across the page.
    if line['x1'] > caption['x1'] + 12:
        return False
    if not (caption['size'] - 1.2 <= line['size'] <= caption['size'] + 1.2):
        return False
    if re.match(r'^\s*(?:source|note|来源|注)\s*[:：]', line['text'], re.I):
        return False
    from ancillary import DATA_NOTE
    # "Percentage of survey respondents", "USD bn", "Indexed to 2019=100" are
    # the chart's own units, printed inside the plot block. They stay in the
    # image; only the title and its subtitle move into the caption.
    if DATA_NOTE.search(line['text']):
        return False
    if len(re.findall(r'\d', line['text'])) >= 3 or len(line['text'].split()) > 14:
        return False
    return not any(b[0] - 2 <= line['x0'] and line['x1'] <= b[2] + 2
                   and b[1] - 2 <= line['top'] and line['bottom'] <= b[3] + 2
                   for b in tables)


def captioned_figures(page, tables):
    """Captioned chart crops paired with the caption that owns them."""
    words = page.extract_words(x_tolerance=2, y_tolerance=3, extra_attrs=['size','fontname'])
    rows = []
    for word in sorted(words, key=lambda w: (w['top'], w['x0'])):
        row = next((r for r in reversed(rows[-4:]) if abs(r['top'] - word['top']) < 3), None)
        if row is None:
            row = {'top': word['top'], 'words': []}
            rows.append(row)
        row['words'].append(word)
    lines = []
    groups,gutter=split_columns(rows,page.width,body_font(page))
    for group in groups:
        lines.append(dict(text=' '.join(w['text'] for w in group), x0=group[0]['x0'],
                          x1=group[-1]['x1'], top=min(w['top'] for w in group), bottom=max(w['bottom'] for w in group), size=max(w.get('size',0) for w in group), fonts=set(w.get('fontname','') for w in group)))
    captions = [line for line in lines if re.match(r'^(?:FIGURE|CHART|EXHIBIT)\s+\d+[.:]', line['text'], re.I)]
    sources = [line for line in lines if re.match(r'^(Source|Note)\s*:', line['text'], re.I)]
    boxes = []
    # Grid detectors also return axes and bars as tables. Captioned figures
    # take precedence; grid extents only prevent clipping a table-like figure.
    try: grids=[t.bbox for t in page.find_tables()]
    except Exception: grids=[]
    for caption in captions:
        # Keep wrapped titles outside the chart crop, including their last line.
        caption=dict(caption, absorbed=[(caption['top'], caption['x0'])])
        for following in sorted(lines,key=lambda line:line['top']):
            if following['top']<=caption['top']:continue
            if following['top']-caption['bottom']>max(caption['size']*.8,2):break
            if len(caption['absorbed'])>3 or not _caption_continuation(following,caption,tables):continue
            caption['bottom']=max(caption['bottom'],following['bottom'])
            caption['x1']=max(caption['x1'],following['x1'])
            caption['absorbed'].append((following['top'], following['x0']))
        peers = [c for c in captions if abs(c['top'] - caption['top']) < 22]
        after = [c['x0'] for c in peers if c['x0'] > caption['x0'] + 50]
        right = min(after) - 8 if after else page.width - 45
        if not after and gutter is not None and caption['x0']<gutter and caption['x1']<gutter:
            right=min(right,gutter-2)
        borders = [s for s in page.lines+page.rects if abs(s['top']-s['bottom'])<2 and caption['top']-12<=s['top']<=caption['top']+2 and abs(s['x0']-caption['x0'])<8 and s['x1']-s['x0']>caption['x1']-caption['x0']-10]
        if borders:
            right = min(right, min(s['x1'] for s in borders))
        candidates = [s for s in sources if s['top'] > caption['bottom'] + 40 and
                      abs(s['x0'] - caption['x0']) < 20]
        if not candidates:
            continue
        source = min(candidates, key=lambda s: s['top'])
        # A caption can wrap on two lines before the plot starts.
        top = caption['bottom'] + 5
        # Never start inside a row. The fixed 5 pt gap lands mid-line whenever a
        # table title or a chart subtitle sits closer than that to its caption,
        # and the cut-off top half then exists neither in the image nor in the
        # article. Snap to just above the first row that the gap would cross.
        same = lambda line: any(abs(line['top'] - top_) < .5 and abs(line['x0'] - x_) < .5
                                 for top_, x_ in caption['absorbed'])
        crossing = [line for line in lines if not same(line)
                    and line['x1'] > caption['x0'] and line['x0'] < right
                    and caption['bottom'] - 1 <= line['top'] < top]
        if crossing:
            top = max(caption['bottom'], min(line['top'] for line in crossing) - .6)
        enclosed=[b for b in grids if abs(b[0]-caption['x0'])<30 and b[1] >= top - 8 and b[3]<=source['top']]
        # The right edge must stop where this column's own marks stop. A page-
        # width guess pulled the empty margin, and a publishing strip, into a
        # cover-page chart; a detected grid alone can under-report the plot.
        # Both are therefore bounded by the run of marks connected to the
        # caption's own column.
        marks=[(s['x0'],s['x1']) for s in page.curves+page.rects+page.lines
               if top<=s['top']<=source['top'] and caption['x0']-5<=s['x0']<=right+1]
        marks+=[(line['x0'],line['x1']) for line in lines
                if top<=line['top']<source['top']-.5 and caption['x0']-5<=line['x0']<=right+1]
        covered=caption['x1']
        reach=max(24,caption['size']*4)
        for x0,x1 in sorted(marks):
            if x0>covered+reach:break
            covered=max(covered,x1)
        grid_right=max((b[2]+2 for b in enclosed),default=0)
        right=max(min(right,covered+8),min(grid_right,page.width-12))
        # The same rule at the foot: a note printed closer than 5 pt above the
        # source line must stay whole, inside the crop or outside it.
        bottom = source['top'] - 5
        for line in lines:
            if same(line) or line['x1'] <= caption['x0'] or line['x0'] >= right:
                continue
            if line['top'] < bottom < line['bottom']:
                height = max(.5, line['bottom'] - line['top'])
                bottom = line['bottom'] + .6 if bottom - line['top'] >= height * .5 else line['top'] - .6
        box = (max(0, caption['x0'] - 2), top, right, bottom)
        if box[3] - box[1] > page.height * .4 or box[3] - box[1] < 45:
            continue
        if any(t[0] < box[2] and t[2] > box[0] and t[1] < box[3] and t[3] > box[1] for t in tables):
            continue
        paths = [s for s in page.curves + page.rects + page.lines if box[0] <= s['x0'] <= box[2] and box[1] <= s['top'] <= box[3]]
        if len(paths) >= 3 and not is_page_art(box, page):
            boxes.append((box, caption['text']))
    return boxes


def caption_figures(page, tables):
    """Use figure captions/source lines to include axes, ticks and legends."""
    return [box for box, _ in captioned_figures(page, tables)]


def captioned_matrices(page, complete, built=()):
    """A figure-captioned numeric matrix with no usable grid keeps its image.

    Many research notes caption tables "Fig. 3:" rather than "Table 3:". The
    earlier fallback only matched the latter, so such a table was split into
    one paragraph per line. A chart is a bitmap and is never treated as a table.
    """
    import captions
    from tables import rows_from_words
    rows = rows_from_words(page.extract_words(extra_attrs=['size'], x_tolerance=2, y_tolerance=3))
    caps = [r for r in rows if captions.is_figure(r['text'])]
    if not caps:
        return []
    images = [[i['x0'], i['top'], i['x1'], i['bottom']] for i in page.images]
    figures = [[o['x0'], o['top'], o['x1'], o['bottom']] for o in page.curves if o['width'] > 30 and o['height'] > 30]
    result = []
    built = {b.strip() for b in built}
    for cap in caps:
        if cap['text'].strip() in built:
            continue
        left = cap['words'][0]['x0']
        below = [r for r in rows if r['top'] > cap['bottom'] + 4]
        stops = [r['top'] for r in below if captions.is_caption(r['text']) or re.match(r'^Source\s*:', r['text'], re.I)]
        end = min(stops) if stops else min(page.height - 45, max((r['bottom'] for r in below), default=cap['bottom']))
        # A rotated or centred header block does not start at the caption's left
        # edge, so the region top comes from the table's own rules or stripes.
        marks = [o['top'] for o in page.rects + page.lines
                 if o['x0'] <= left + 40 and o['top'] > cap['bottom'] + 1 and o['top'] < end - 2
                 and (o['width'] >= 20 or o['height'] > 6)]
        # Keep the matrix inside the caption's own column: a caption in the right
        # column of a two-column page must not pull the left column's prose into
        # the crop.
        body = [r for r in below if r['top'] < end - 1 and r['words'][0]['x0'] >= left - 6]
        if len(body) < 3:
            continue
        top = min([r['top'] for r in body if r['words'][0]['x0'] <= left + 12] + marks) if marks else body[0]['top']
        body = [r for r in below if top - 1 <= r['top'] < end - 1]
        if len(body) < 3:
            continue
        right = max(w['x1'] for r in body for w in r['words'])
        box = [max(0, left - 1), top - 1, min(page.width - 1, right + 2), max(r['bottom'] for r in body) + 2]
        if box[2] - box[0] < page.width * .25:
            continue
        if any(o[0] < box[2] and o[2] > box[0] and o[1] < box[3] and o[3] > box[1] for o in images + figures):
            continue
        # Stacked/bar charts are drawn as many narrow vector rectangles around a
        # shared baseline. Their tick labels repeat at the same x like columns,
        # so geometry alone would call them a table.
        bars = [o for o in page.rects
                if box[0] <= (o['x0'] + o['x1']) / 2 <= box[2] and box[1] <= (o['top'] + o['bottom']) / 2 <= box[3]
                and o['width'] < 45 and o['height'] > 10]
        if len(bars) >= 8:
            continue
        numeric = [r for r in body if sum(bool(re.match(r'^[+−-]?\d', w['text'])) for w in r['words']) >= 3]
        if len(numeric) < 3:
            continue
        # Columns repeat at the same x across rows; scattered chart labels do not.
        positions = []
        for row in numeric:
            for w in row['words']:
                if not re.match(r'^[+−-]?\d', w['text']):
                    continue
                hit = next((p for p in positions if abs(p[0] - w['x0']) <= 6), None)
                if hit: hit[1] += 1
                else: positions.append([w['x0'], 1])
        if len([p for p in positions if p[1] >= 3]) < 3:
            continue
        if any(b[0] <= box[0] + 3 and b[2] >= box[2] - 3 and b[1] <= box[1] + 3 and b[3] >= box[3] - 5 for b in complete):
            continue
        # A rebuilt table already covers most of this region; the image is only
        # for tables whose grid could not be reconstructed.
        area = (box[2] - box[0]) * (box[3] - box[1])
        if any(max(0, min(box[2], b[2]) - max(box[0], b[0])) * max(0, min(box[3], b[3]) - max(box[1], b[1])) > area * .6 for b in complete):
            continue
        source = '\n'.join(r['text'] for r in body)
        result.append({'bbox': box, 'text': source, 'caption': cap['text']})
    return result


def table_fallbacks(page, semantic):
    """Keep an explicitly captioned numeric matrix intact when grids are partial."""
    from tables import rows_from_words, valid_legacy_table
    import captions
    rows=rows_from_words(page.extract_words(extra_attrs=['size'],x_tolerance=2,y_tolerance=3))
    captions_rows=[r for r in rows if captions.is_caption(r['text']) and not captions.is_figure(r['text'])]
    complete=[t['bbox'] for t in semantic]
    try:complete.extend(t.bbox for t in page.find_tables() if valid_legacy_table(page,t))
    except Exception:pass
    result=captioned_matrices(page, complete, [t.get('caption','') for t in semantic])
    for cap in captions_rows:
        left=cap['words'][0]['x0']
        rules=[o for o in page.lines+page.rects if abs(o['x0']-left)<8 and o['width']>100 and o['height']<25 and cap['bottom']<o['top']<cap['bottom']+40]
        if not rules:continue
        first=min(rules,key=lambda o:o['top']);right=first['x1']
        following=[r['top'] for r in rows if r['top']>cap['bottom']+10 and abs(r['words'][0]['x0']-left)<10 and re.search(r'^(?:Table\s+\d+|Source\s*:)|\bSource\s*:',r['text'],re.I)]
        end=min(following,default=page.height-45)
        selected=[r for r in rows if first['top']-2<=r['top']<end and sum(bool(re.search(r'\d',w['text'])) for w in r['words'] if left-2<=w['x0'] and w['x1']<=right+2)>=3]
        if len(selected)<3:continue
        bottom=max(r['bottom'] for r in selected)+3
        box=[max(0,left-1),first['top']-1,min(page.width,right+2),min(end-1,bottom)]
        # A valid table must cover this entire region, not just its top rows.
        if any(b[0]<=box[0]+3 and b[2]>=box[2]-3 and b[1]<=box[1]+3 and b[3]>=box[3]-5 for b in complete):continue
        source='\n'.join(' '.join(w['text'] for w in r['words'] if box[0]<=w['x0'] and w['x1']<=box[2]) for r in rows if box[1]<=r['top']<=box[3])
        result.append({'bbox':box,'text':source,'caption':cap['text']})
    return result

def legacy_layout(args):
    """Return layout operations, preserving saved words/marks in the JS layer."""
    import pdfplumber
    groups, remove = [], []
    with pdfplumber.open(args['source']) as pdf:
        furniture = page_furniture(pdf.pages)
        removed_furniture = []
        for number, page in enumerate(pdf.pages, 1):
            items = []
            for block in args.get('blocks', []):
                if block['page'] != number:
                    continue
                if block['kind'] in ('vector', 'figure') and is_page_art(block['bbox'], page):
                    remove.append(block['id'])
                if block['kind'] != 'text':
                    continue
                x0, top, _, bottom = block['bbox']
                if furniture_line(block['text'], top, number, furniture):
                    removed_furniture.append({'id': block['id'], 'text': block['text']})
                    continue
                size, bold, x1 = font_info(page, block['bbox'])
                items.append(dict(ids=[block['id']], page=number, x0=x0, x1=x1, top=top,
                                  bottom=bottom, text=block['text'], size=size, bold=bold))
            # Existing blocks already follow column order. Keep it, including
            # user edits and source anchors, while joining their visual lines.
            groups.extend(paragraph_groups(items, body_font(page)))
    return {'groups': [{key: g[key] for key in ('ids', 'tag', 'level', 'bullet')} for g in groups],
            'remove': remove, 'furniture': removed_furniture, 'pageFurniture': furniture, 'version': LAYOUT_VERSION}


def auxiliary_regions(page):
    """Identify explicit narrow TOC panels, never arbitrary body columns."""
    words = page.extract_words(x_tolerance=2, y_tolerance=3)
    anchors = []
    for word in words:
        if word['text'].lower() not in ('table', 'contents'):
            continue
        row = sorted([w for w in words if abs(w['top']-word['top']) < 3 and w['x0'] >= word['x0']-1], key=lambda w: w['x0'])
        if ' '.join(w['text'].lower() for w in row[:3]) == 'table of contents' or (word['text'].lower()=='contents' and len(row)==1):
            anchors.append(word)
    output = []
    for anchor in anchors:
        panels = []
        for rect in page.rects:
            box = (rect['x0'], rect['top'], rect['x1'], rect['bottom'])
            width, height = box[2]-box[0], box[3]-box[1]
            if not (.12*page.width <= width <= .4*page.width and height >= .2*page.height):
                continue
            if not (box[0] <= anchor['x0'] <= box[2] and box[1] <= anchor['top'] <= box[3]):
                continue
            if not (box[0] > page.width*.55 or box[2] < page.width*.45):
                continue
            inside = [w for w in words if box[0]-1 <= w['x0'] and w['x1'] <= box[2]+1 and box[1]-1 <= w['top'] <= box[3]+1]
            # A TOC contains multiple separate page-number rows, unlike body prose.
            page_numbers = [w for w in inside if re.fullmatch(r'\d{1,4}', w['text']) and w['top'] > anchor['top']]
            if len(page_numbers) >= 4:
                panels.append(box)
        if not panels and anchor['x0']>page.width*.55:
            numbers=[w for w in words if re.fullmatch(r'\d{1,3}',w['text']) and w['x0']>anchor['x0']+60 and w['top']>anchor['bottom']]
            for number in numbers:
                aligned=[w for w in numbers if abs(w['x1']-number['x1'])<8]
                if len(aligned)>=4:
                    panels.append((anchor['x0']-1,anchor['top']-1,min(page.width,max(w['x1'] for w in aligned)+2),min(page.height,max(w['bottom'] for w in aligned)+2)))
                    break
        if not panels:
            continue
        box = min(panels, key=lambda b: (b[2]-b[0])*(b[3]-b[1]))
        if any(r['bbox'] == list(box) for r in output):
            continue
        output.append({'kind': 'toc-sidebar', 'bbox': list(box), 'text': page.crop(box).extract_text(x_tolerance=2, y_tolerance=3) or ''})
    return output


def auxiliary_plan(args):
    import pdfplumber
    regions, selected = [], []
    with pdfplumber.open(args['source']) as pdf:
        for number, page in enumerate(pdf.pages, 1):
            for region in auxiliary_regions(page):
                region = {**region, 'page': number}
                regions.append(region)
                a,b,c,d = region['bbox']
                for block in args.get('blocks', []):
                    box = block.get('bbox')
                    if block['page'] == number and box and a-2 <= box[0] and box[2] <= c+2 and b-2 <= box[1] and box[3] <= d+2:
                        selected.append(block['id'])
    return {'regions': regions, 'ids': list(dict.fromkeys(selected)), 'version': LAYOUT_VERSION}
