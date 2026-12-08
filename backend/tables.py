"""Recover semantic PDF cells without treating backgrounds/padding as grid lines."""
import bisect
import collections
import re

import captions as caption_rules

# 4 renders every detected table as a real grid; nothing is kept as a page crop.
TABLE_VERSION = 4

CJK = r'[\u3400-\u9fff]'

def content_units(value):
    """Letters and CJK characters, never whitespace tokens.

    A justified Chinese line is one whitespace token, so every test written
    around ``text.split()`` silently treats a full page of Chinese prose as an
    unreadable fragment and never vetoes it.
    """
    return len(re.findall(r'[A-Za-z\u3400-\u9fff]', str(value or '')))

def normalized(value):
    return re.sub(r'\s+', '', value or '')

def rows_from_words(words, tolerance=2.5):
    rows = []
    for w in sorted(words, key=lambda w: (w['top'], w['x0'])):
        row = next((r for r in reversed(rows[-5:]) if abs(r['top']-w['top']) <= tolerance), None)
        if row is None:
            row = {'top': w['top'], 'bottom': w['bottom'], 'words': []}
            rows.append(row)
        row['words'].append(w); row['bottom'] = max(row['bottom'],w['bottom'])
    for row in rows:
        row['words'].sort(key=lambda w: w['x0'])
        row['text'] = ' '.join(w['text'] for w in row['words'])
    return rows

def clusters(values, tolerance=2):
    output = []
    for v in sorted(values):
        if output and v-output[-1][-1] <= tolerance: output[-1].append(v)
        else: output.append([v])
    return [sum(g)/len(g) for g in output]

def words_text(words):
    return ' '.join(row['text'] for row in rows_from_words(words))


def vertical_rules(page, top, bottom, left, right):
    """Column boundaries drawn as rules, matched by overlap not containment.

    A rule often starts above the first data row (header band); a containment
    test would drop it and merge two columns into one.
    """
    xs = [o['x0'] for o in page.rects + page.lines
          if o['width'] < 2 and o['height'] > 6
          and o['top'] < bottom - 2 and o['bottom'] > top + 2
          and left - 2 <= o['x0'] <= right + 2]
    edges = []
    for v in sorted(xs):
        if not edges or v - edges[-1] > 2:
            edges.append(v)
    return edges


def cell_gap_broken(words):
    """True when a cell still contains two visually separate columns.

    Marks a grid whose column edges are too coarse: the numbers are preserved
    but their column assignment would be wrong. Such a table must not be built.
    """
    if len(words) < 2:
        return False
    size = max(w['size'] for w in words)
    return any(b['x0'] - a['x1'] > max(8, size * 1.6) for a, b in zip(words, words[1:]))


def stripe_table(page, caption, left, right, end):
    """A table whose only rectangles are shaded row stripes.

    Columns come from vertical rules, rows from the text baseline. Every word
    must land in exactly one cell, otherwise no table is produced.
    """
    bands = [r for r in page.rects if r['width'] >= 20 and 8 <= r['height'] <= 120
             and r['top'] >= caption['bottom'] - 1 and r['bottom'] <= end + 1
             and r['x0'] >= left - 6 and r['x1'] <= right]
    if not bands:
        return None
    # A shaded stripe often covers data rows only; the header row above it is
    # bounded by the rules and must be included, otherwise the table loses its
    # column names.
    rule_tops = [o['top'] for o in page.rects + page.lines
                 if o['top'] >= caption['bottom'] - 1 and o['bottom'] <= end + 2
                 and o['width'] < page.width * .98
                 and (o['width'] < 2 and o['height'] > 6 or o['height'] < 2 and o['width'] > 20)]
    rule_bottoms = [o['bottom'] for o in page.rects + page.lines
                    if o['top'] >= caption['bottom'] - 1 and o['bottom'] <= end + 2
                    and (o['width'] < 2 and o['height'] > 6 or o['height'] < 2 and o['width'] > 20)]
    top = min(min(r['top'] for r in bands), min(rule_tops, default=min(r['top'] for r in bands)))
    bottom = max(max(r['bottom'] for r in bands), min(max(rule_bottoms, default=0), end))
    right = max(r['x1'] for r in bands)
    edges = [left] + [v for v in vertical_rules(page, top, bottom, left, right) if left + 4 < v < right - 4] + [right]
    if len(edges) < 4:
        return None
    cells = [r for r in page.rects if r['top'] >= top - 1 and r['bottom'] <= bottom + 1
             and r['width'] >= 20 and 8 <= r['height'] <= 120]
    target = [w for w in page.extract_words(extra_attrs=['fontname', 'size'], x_tolerance=2, y_tolerance=3)
              if top - 1 <= (w['top'] + w['bottom']) / 2 <= bottom + 1 and left - 2 <= w['x0'] and w['x1'] <= right + 2]
    if not target:
        return None
    rows, cell_boxes = [], []
    for row in rows_from_words(target):
        values, boxes, broken = ['' for _ in edges[1:]], [], False
        for j, (x0, x1) in enumerate(zip(edges, edges[1:])):
            words = [w for w in row['words'] if x0 <= (w['x0'] + w['x1']) / 2 < x1
                     or (j == len(edges) - 2 and x0 <= (w['x0'] + w['x1']) / 2 <= x1 + 1)]
            values[j] = words_text(words)
            boxes.append([x0, row['top'], x1, row['bottom']])
            broken = broken or cell_gap_broken(words)
        if broken or sum(bool(v) for v in values) < 2:
            return None
        rows.append(values); cell_boxes.append(boxes)
    if len(rows) < 3 or any(not any(row[c].strip() for row in rows) for c in range(len(edges) - 1)):
        return None
    return {'id': f"p{page.page_number}-table-clean-{caption.get('index', 0)}", 'page': page.page_number,
            'kind': 'table', 'bbox': [edges[0], top, edges[-1], bottom], 'rows': rows, 'cellBoxes': cell_boxes,
            'caption': caption['text'], 'method': 'rules-and-text-rows', 'sourceWords': len(target),
            'columns': len(edges) - 1}

def fragment_parts(row, gap, window=None):
    """Split a visual line where the horizontal gap is wider than a word space.

    A table cell whose text wraps produces such a gap without being a new
    column, so these fragments are only candidates: the column set is decided by
    how many distinct rows start at the same x (see column_starts).
    """
    words = [w for w in row['words']
             if window is None or window[0] <= (w['x0'] + w['x1']) / 2 < window[1]]
    parts = [[]]
    for word in sorted(words, key=lambda w: w['x0']):
        if parts[-1] and word['x0'] - parts[-1][-1]['x1'] > gap:
            parts.append([])
        parts[-1].append(word)
    return [part for part in parts if part]


def column_starts(rows, gap, minimum=3, window=None):
    """Left edges that repeat across rows, ignoring one-off wrapped-cell starts.

    A column drifts by a few points down a long table (141 to 149 across fifty
    rows), so starts are clustered with an 8 pt tolerance; adjacent columns in
    these reports sit at least 20 pt apart, far above that.
    """
    support = collections.defaultdict(set)
    for index, row in enumerate(rows):
        for part in fragment_parts(row, gap, window):
            support[round(part[0]['x0'])].add(index)
    clusters = []
    for value in sorted(support):
        if clusters and value - clusters[-1][-1] <= 8:
            clusters[-1].append(value)
            continue
        clusters.append([value])
    output = []
    for group in clusters:
        rows_touched = set()
        for value in group:
            rows_touched |= support[value]
        if len(rows_touched) >= minimum:
            output.append(sum(group) / len(group))
    return output


def side_split(rows, run, gap, window):
    """Where two independent tables stand side by side in one visual band.

    A gutter is a band no fragment crosses that still leaves at least three
    recurring columns on each side. A wide gap between the last two columns of a
    single table leaves one side empty, so it is not a gutter.
    """
    occupied = []
    for index in run:
        for part in fragment_parts(rows[index], gap, window):
            occupied.append([part[0]['x0'], part[-1]['x1']])
    if not occupied:
        return None
    occupied.sort()
    merged = [occupied[0]]
    for start, end in occupied[1:]:
        if start <= merged[-1][1] + 6:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    best = None
    for left, right in zip(merged, merged[1:]):
        if right[0] - left[1] < 18:
            continue
        middle = (left[1] + right[0]) / 2
        if (len(column_starts([rows[i] for i in run], gap, window=(window[0], middle))) >= 3
                and len(column_starts([rows[i] for i in run], gap, window=(middle, window[1]))) >= 3):
            width = right[0] - left[1]
            if best is None or width > best[1]:
                best = (middle, width)
    return best[0] if best else None


def ruleless_grids(page, rows, gap, occupied=(), owned=(), window=None):
    """Tables whose structure is only text alignment or light rules.

    These carry no numbered caption, so the grid builders never see them and the
    page used to degrade into one paragraph per visual line. Columns come from
    repeated left edges; a band with no text and at least three columns on both
    sides marks two separate tables side by side.
    """
    window = window or (0, page.width)
    size = collections.Counter(round(w['size'], 1) for row in rows for w in row['words']).most_common(1)[0][0] if rows else 10
    tolerance = 4
    images = [[i['x0'], i['top'], i['x1'], i['bottom']] for i in page.images]
    boxes = list(occupied)
    result = []
    pending = [window]
    seen = {window}
    while pending:
        win = pending.pop(0)
        fragments = [fragment_parts(row, gap, win) for row in rows]
        multi = [len(parts) >= 2 for parts in fragments]
        shared = lambda a, b: any(abs(x[0]['x0'] - y[0]['x0']) <= 6 for x in a for y in b)
        runs, current = [], []
        for index, row in enumerate(rows):
            if not multi[index]:
                continue
            if current and index - current[-1] - 1 <= 3:
                # A heading row inside a blotter has one fragment only; it must
                # not cut the table in two, so the gap is measured across the
                # rows that were skipped.
                bridge = rows[index]['top'] - rows[current[-1]]['bottom'] <= size * 6
                if bridge and shared(fragments[current[-1]], fragments[index]):
                    current.extend(range(current[-1] + 1, index + 1))
                    continue
            if len(current) >= 3:
                runs.append(current)
            current = [index]
        if len(current) >= 3:
            runs.append(current)
        queue = list(runs)
        while queue:
            run = queue.pop(0)
            split = side_split(rows, run, gap, win)
            if split is not None:
                for sub in ((win[0], split), (split, win[1])):
                    if sub not in seen:
                        seen.add(sub)
                        pending.append(sub)
                continue
            # A section heading set in a larger face can share a baseline with
            # the table beside it; absorbing it would hide prose inside a crop.
            run_sizes = sorted(w['size'] for i in run for w in rows[i]['words'])
            middle = run_sizes[len(run_sizes) // 2] if run_sizes else size
            if any(len(fragments[i]) < 3 and max(w['size'] for w in rows[i]['words']) > middle * 1.35
                   for i in run):
                continue
            # Column edges must come from this region only: a same-x author
            # margin elsewhere on the page would otherwise cut through a cell.
            edges = column_starts([rows[i] for i in run], gap, window=win)
            if len(edges) < 3:
                continue
            # A broken cell gap only means the inferred columns are coarse. The
            # region is cropped as a picture, so a coarse grid is not a reason to
            # give up (and never a reason to drop text).
            grid, used_rows, _ = run_grid(rows, run, edges, tolerance, win)
            if not grid or len(grid) < 3 or not used_rows:
                continue
            used = [column for column in range(len(edges)) if any(row[column] for row in grid)]
            if len(used) < 3:
                continue
            left_edge = edges[used[0]]
            grid = [[row[column] for column in used] for row in grid]
            dense = sum(sum(bool(value) for value in row) >= 2 for row in grid)
            if dense < len(grid) * .6:
                continue
            labels = [row[0] for row in grid if row[0]]
            textual = sum(bool(re.match(r'^(?![\d+−-]+$)[^\d]', value)) for value in labels)
            if not labels or textual < len(labels) * .5:
                continue
            # A run of page numbers on the right edge is a contents list, not data.
            tail = [row[-1] for row in grid if row[-1]]
            if tail and sum(bool(re.fullmatch(r'\d{1,4}', value)) for value in tail) >= len(tail) * .7:
                continue
            top, bottom = rows[used_rows[0]]['top'], rows[used_rows[-1]]['bottom']
            right = max(w['x1'] for i in used_rows for w in rows[i]['words']
                        if win[0] <= (w['x0'] + w['x1']) / 2 < win[1])
            box = [left_edge, top, min(win[1], right) + 1, bottom]
            if box[2] - box[0] < 150 or bottom - top < 20:
                continue
            if any(box[0] < b[2] and box[2] > b[0] and box[1] < b[3] and box[3] > b[1] for b in boxes):
                continue
            if any(box[1] < end and box[3] > start for start, end in owned):
                continue
            if any(box[0] < b[2] and box[2] > b[0] and box[1] < b[3] and box[3] > b[1] for b in images):
                continue
            above = [row for row in rows if row['bottom'] <= top - 1 and top - row['bottom'] <= 26
                     and len(fragment_parts(row, gap, win)) == 1
                     and abs(row['words'][0]['x0'] - left_edge) < 30]
            area = (box[2] - box[0]) * (box[3] - box[1])
            if any(max(0, min(box[2], b['bbox'][2]) - max(box[0], b['bbox'][0])) *
                   max(0, min(box[3], b['bbox'][3]) - max(box[1], b['bbox'][1])) > area * .5 for b in result):
                continue
            result.append({'id': f"p{page.page_number}-table-grid-{len(result)}", 'page': page.page_number,
                           'kind': 'table', 'bbox': box, 'rows': grid,
                           'caption': above[0]['text'] if above else '',
                           'headerRow': bold_row(rows[used_rows[0]]),
                           'method': 'aligned-text-columns',
                           'sourceWords': sum(1 for i in used_rows for w in rows[i]['words']
                                              if win[0] <= (w['x0'] + w['x1']) / 2 < win[1]),
                           'columns': len(used)})
    return result


def _parts(words, gap):
    parts, current = [], []
    for word in words:
        if current and word['x0'] - current[-1]['x1'] > gap:
            parts.append(' '.join(w['text'] for w in current))
            current = []
        current.append(word)
    if current:
        parts.append(' '.join(w['text'] for w in current))
    return parts


def body_like_region(page, bbox, minimum=1):
    """True when a framed box holds running prose instead of tabular text.

    ``prose_region`` only counts a paragraph line that survived as a single word
    fragment; a cover or summary box is often split into several fragments, so it
    slipped through and the whole box was cropped as a table, taking the title and
    the opening paragraph with it (Barclays cover, 2026-10-22).

    Two independent structural checks keep real tables out: a long sentence must
    exist, and tabular rows (several short fragments on one line) must not
    dominate the region.
    """
    left, top, right, bottom = bbox
    if bottom - top < 40:
        return False  # too shallow to hold more than one line of prose
    area = visible_crop(page, bbox)
    if area is None:
        return False
    words = area.extract_words(extra_attrs=['size'], x_tolerance=2, y_tolerance=3)
    if not words:
        return False
    rows = rows_from_words(words)
    # A two-column report line is 60-70 characters wide, not 120. Require a
    # couple of sentence-like lines and enough characters in total. Chinese has
    # no word spaces, so the same test is measured in letters/CJK characters.
    prose = [row for row in rows
             if len(row['text']) >= 40 and (len(row['text'].split()) >= 10 or content_units(row['text']) >= 30)]
    if len(prose) < minimum or sum(len(row['text']) for row in prose) < 150:
        return False
    size = collections.Counter(round(w['size'], 1) for w in words).most_common(1)[0][0]
    gap = max(10, size * 1.6)
    # Three or more fragments on one line is the signature of a row of cells. A
    # summary box has full-width sentence lines (one fragment) plus a handful of
    # short author lines, which keeps this ratio low; a trade blotter is mostly
    # multi-cell rows even when one cell holds a long sentence.
    tabular = sum(1 for row in rows if len(_parts(row['words'], gap)) >= 3)
    return not (tabular >= 3 and tabular >= len(rows) * 0.25)


def prose_region(page, bbox, minimum=2):
    """True when a region also carries running text, so it is not a table.

    A paragraph line fills its column: one fragment covering most of the region's
    width. A table cell never does, even when it holds a long sentence. Digits are
    not used here — a descriptive trade blotter is still a table.
    """
    left, top, right, bottom = bbox
    width = max(1, right - left)
    area = visible_crop(page, bbox)
    if area is None:
        return False
    rows = rows_from_words(area.extract_words(extra_attrs=['size'], x_tolerance=2, y_tolerance=3))
    prose = [row for row in rows
             if len(row['words']) == 1 and len(row['text']) > 40
             and (len(row['text'].split()) >= 6 or content_units(row['text']) >= 25)
             and row['words'][-1]['x1'] - row['words'][0]['x0'] >= width * .7]
    return len(prose) >= minimum


def bbox_grid(page, bbox, gap=None):
    """Prove a ruled region really holds tabular text, without rebuilding cells.

    The line-based detector only supplies bounds; whether those bounds are a
    table is decided by the same column-alignment test used for unruled tables.
    A one-column paragraph box or a two-word sliver therefore never becomes a
    crop.
    """
    area = visible_crop(page, bbox)
    if area is None:
        return None
    words = area.extract_words(extra_attrs=['size'], x_tolerance=2, y_tolerance=3)
    if not words:
        return None
    rows = rows_from_words(words)
    if len(rows) < 3:
        return None
    if gap is None:
        size = collections.Counter(round(w['size'], 1) for w in words).most_common(1)[0][0]
        gap = max(10, size * 1.6)
    if len(column_starts(rows, gap)) < 2:
        return None
    # A ruled box that also contains wrapped prose is a page-level rectangle,
    # not a table: cropping it would hide the paragraph inside the picture.
    prose = [row for row in rows
             if len(row['text']) > 60 and len(re.findall(r'[A-Za-z]{3,}', row['text'])) >= 8]
    if len(prose) >= 2:
        return None
    return rows


def chart_labels(rows):
    """A grid made of letter-spaced axis labels, not a table.

    Bar charts drawn as many narrow rectangles expose their tick labels as a
    complete two-column grid, so the character check passes and the reading
    draft ends up with a table of fragments ("Carr + y V + a G lu ro e wth").
    Single-letter runs are the reliable signal; real cells never look like that.
    """
    letters = [word for row in rows for cell in row if cell
               for word in str(cell).split() if re.search(r'[A-Za-z]', word)]
    if len(letters) < 20:
        return False
    return sum(len(word) == 1 for word in letters) >= len(letters) * .25


def colour_tones(page, bbox):
    """Cell-sized filled rectangles inside a region and how many tones they use.

    A heat map paints one cell per value (dozens of distinct tones); ordinary
    header shading or alternating row stripes use one or two. Colour is data in
    the first case and decoration in the second, so only the first keeps its
    original picture.
    """
    left, top, right, bottom = bbox
    width = max(1, right - left)
    tones, cells = set(), 0
    for rect in page.rects:
        if rect['x0'] < left - 1 or rect['x1'] > right + 1 or rect['top'] < top - 1 or rect['bottom'] > bottom + 1:
            continue
        if rect['width'] < 4 or rect['height'] < 4 or rect['width'] > width * .45:
            continue
        value = rect.get('non_stroking_color')
        if not value:
            continue
        key = tuple(round(float(v), 2) for v in value) if isinstance(value, (list, tuple)) else value
        if key in ((1,), (0,)) or key in (1, 0):
            continue
        tones.add(key)
        cells += 1
    return cells, len(tones)


def merge_regions(items):
    """Union neighbouring table regions into one crop.

    A printed blotter is often split by the grid detector into a left and a
    right half, or into stacked blocks a few points apart. Cropping the pieces
    separately would leave the gap text behind, so touching regions are merged;
    unrelated tables keep a gutter far wider than these limits.
    """
    boxes = [dict(item) for item in items]
    changed = True
    while changed:
        changed = False
        for i in range(len(boxes)):
            for j in range(i + 1, len(boxes)):
                a, b = boxes[i]['bbox'], boxes[j]['bbox']
                overlap_x = min(a[2], b[2]) - max(a[0], b[0])
                overlap_y = min(a[3], b[3]) - max(a[1], b[1])
                height = min(a[3] - a[1], b[3] - b[1])
                width = min(a[2] - a[0], b[2] - b[0])
                side_by_side = overlap_y >= height * .6 and max(a[0], b[0]) - min(a[2], b[2]) <= 25
                stacked = overlap_x >= width * .6 and max(a[1], b[1]) - min(a[3], b[3]) <= 12
                if not (side_by_side or stacked):
                    continue
                merged = [min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3])]
                sources = {boxes[i].get('source'), boxes[j].get('source')} - {None}
                boxes[i] = {'bbox': merged,
                            'text': '\n'.join(t for t in (boxes[i].get('text'), boxes[j].get('text')) if t),
                            'caption': boxes[i].get('caption') or boxes[j].get('caption') or '',
                            'source': sources.pop() if len(sources) == 1 else 'mixed'}
                boxes.pop(j)
                changed = True
                break
            if changed:
                break
    return boxes


def grow_regions(page, items, horizontal=42):
    """Extend each crop sideways over cells printed just outside the box.

    A calendar row often splits into a left half (labels) and a right half
    (forecast/previous) at a slightly different baseline, so the detected box
    covers only one half and the rest of the row stays as loose text. Growth is
    one horizontal pass inside the box's own rows: no vertical growth, because a
    caption or a paragraph just above the table would then be pulled in and the
    box would creep across the page.
    """
    words = page.extract_words(extra_attrs=['size'], x_tolerance=2, y_tolerance=3)
    for item in items:
        x0, y0, x1, y1 = item['bbox']
        band = [w for w in words if y0 - 2 <= (w['top'] + w['bottom']) / 2 <= y1 + 2]
        left = min([x0] + [w['x0'] for w in band if w['x1'] <= x0 and x0 - w['x1'] <= horizontal])
        right = max([x1] + [w['x1'] for w in band if w['x0'] >= x1 and w['x0'] - x1 <= horizontal])
        item['bbox'] = [left, y0, right, y1]
    return items


def alignment_bands(page, rows, gap, window, size):
    """Rectangles of consecutive lines that share at least two column edges.

    This is the single text-side definition of a table: no bridge heuristics, no
    side splitting, no growth. The caller supplies one column band, so two tables
    standing side by side are simply two calls.
    """
    edges = column_starts(rows, gap, window=window)
    if len(edges) < 2:
        return []
    parts_by_row = [fragment_parts(row, gap, window) for row in rows]
    tabular = []
    for parts in parts_by_row:
        if len(parts) < 2:
            tabular.append(False)
            continue
        aligned = sum(1 for part in parts if any(abs(part[0]['x0'] - edge) <= 4 for edge in edges))
        tabular.append(aligned >= 2)
    bands, current = [], []
    for index, ok in enumerate(tabular):
        if not ok:
            continue
        if current and rows[index]['top'] - rows[current[-1]]['bottom'] <= size * 4:
            current.append(index)
            continue
        if len(current) >= 3:
            bands.append(current)
        current = [index]
    if len(current) >= 3:
        bands.append(current)
    output = []
    for band in bands:
        left = min(part[0]['x0'] for i in band for part in parts_by_row[i])
        right = max(part[-1]['x1'] for i in band for part in parts_by_row[i])
        output.append({'bbox': [left, rows[band[0]]['top'], min(window[1], right), rows[band[-1]]['bottom']],
                       'source': 'alignment',
                       'text': '\n'.join(rows[i]['text'] for i in band)})
    return output


def reads_as_prose(page, box):
    """Running text, not a grid.

    Every candidate is tested before regions are merged. A spurious page-sized
    box used to union itself with the real table inside the same page, and the
    merged rectangle then swallowed every character on it.
    """
    return prose_region(page, box) or body_like_region(page, box)


def table_regions(page, gutter=None, avoid=()):
    """Every table rectangle on one page, from all available evidence.

    Sources are evidence for the same object: ruling lines (grid detector, used
    for bounds only), text alignment inside each column band, and a caption that
    anchors a matrix (added by the caller). Rectangles are normalized once here:
    overlapping or touching ones union, a region that wraps running prose is
    dropped, and tiny slivers are ignored. Downstream code therefore deals with a
    single list of boxes and never has to know which detector fired.
    """
    words = page.extract_words(extra_attrs=['fontname', 'size'], x_tolerance=2, y_tolerance=3)
    if not words:
        return []
    rows = rows_from_words(words)
    size = collections.Counter(round(w['size'], 1) for w in words).most_common(1)[0][0]
    gap = max(10, size * 1.6)
    windows = [(0, gutter), (gutter, page.width)] if gutter else [(0, page.width)]
    boxes = []
    for window in windows:
        for band in alignment_bands(page, rows, gap, window, size):
            if reads_as_prose(page, band['bbox']):
                continue
            boxes.append(band)
    for table in page_tables(page):
        rows_here = table.extract()
        # A column of text is a list, not a table. pdfplumber's text strategy
        # reports exactly that on a page of justified Chinese prose and hands
        # back a box covering the whole page.
        filled = [sum(bool((cell or '').strip()) for cell in row) for row in rows_here]
        if max(filled, default=0) < 2 or sum(1 for value in filled if value >= 2) < 2:
            continue
        if chart_labels(rows_here):
            continue
        if len(rows_here) < 2:
            continue
        if reads_as_prose(page, table.bbox):
            continue
        boxes.append({'bbox': list(table.bbox), 'source': 'rules',
                      'text': '\n'.join('\t'.join(c or '' for c in row) for row in rows_here)})
    merged = merge_regions(boxes)
    output = []
    for item in merged:
        box = item['bbox']
        if box[2] - box[0] < 100 or box[3] - box[1] < 14:
            continue
        # Running headers and footers live in the page margins; a table never does.
        if box[3] <= page.height * .12 or box[1] >= page.height * .92:
            continue
        area = max(1, (box[2] - box[0]) * (box[3] - box[1]))
        if any(max(0, min(box[2], r[2]) - max(box[0], r[0])) * max(0, min(box[3], r[3]) - max(box[1], r[1])) > area * .5
               for r in avoid):
            continue
        if reads_as_prose(page, box):
            continue
        output.append(item)
    return output


def join_words(left, right):
    """Join two fragments of one cell without inventing spaces inside Chinese."""
    left, right = (left or '').strip(), (right or '').strip()
    if not left:
        return right
    if not right:
        return left
    if re.search(CJK + r'$', left) and re.match(CJK, right):
        return left + right
    if left.endswith('-') and right[:1].islower():
        return left + right
    return left + ' ' + right


def _clusters(values, tolerance=2.5):
    output = []
    for value in sorted(values):
        if output and value - output[-1][-1] <= tolerance:
            output[-1].append(value)
        else:
            output.append([value])
    return [sum(group) / len(group) for group in output]


def _nearest(edges, value):
    return min(range(len(edges)), key=lambda index: abs(edges[index] - value))


def column_edges(rows, size):
    """Column left edges, clustered from where every fragment starts.

    A centred header such as "YE 2022" starts a few points left of the body
    numbers in the same column, so the cluster's leftmost start is used as the
    edge and words are assigned by their centre — the header then stays in its
    own column. A boundary must repeat across lines; one loose row cannot
    invent a column.
    """
    gap = max(10, size * 1.6)
    support = collections.defaultdict(set)
    for index, row in enumerate(rows):
        for part in fragment_parts(row, gap):
            support[round(part[0]['x0'])].add(index)
    if not support:
        return []
    clusters = []
    for value in sorted(support):
        if clusters and value - clusters[-1][-1] <= 8:
            clusters[-1].append(value)
        else:
            clusters.append([value])
    minimum = min(3, max(2, len(rows)))
    return [min(cluster) for cluster in clusters
            if len(set().union(*(support[value] for value in cluster))) >= minimum]


def stripe_bands(page, box):
    """Row bands from the shaded stripes a table paints behind its rows.

    Stripes give the row boundaries directly, including rows whose first cell is
    empty because a label above it spans them. Without this, such a row is read
    as a wrapped line of the row before it.
    """
    rects = [rect for rect in page.rects
             if rect['width'] >= 20 and 6 <= rect['height'] <= 120
             and rect['x0'] <= box[2] and rect['x1'] >= box[0]
             and rect['top'] >= box[1] - 2 and rect['bottom'] <= box[3] + 2]
    if len(rects) < 3:
        return []
    bands = []
    for top, bottom in sorted((rect['top'], rect['bottom']) for rect in rects):
        if bands and top <= bands[-1][1] + 1:
            bands[-1][1] = max(bands[-1][1], bottom)
        else:
            bands.append([top, bottom])
    if len(bands) < 3:
        return []
    if sum(bottom - top for top, bottom in bands) < (box[3] - box[1]) * .5:
        return []
    return bands


def row_groups(rows, left, gap):
    """Lines that belong to one table row.

    A record starts at the table's left edge and fills more than one cell. A
    wrapped cell inside a record starts further right, and a wrapped first
    column carries no second cell, so neither opens a new row.
    """
    groups, current = [], []
    for index, row in enumerate(rows):
        parts = fragment_parts(row, gap)
        if not parts:
            continue
        starts_left = parts[0][0]['x0'] <= left + 6
        if current and starts_left and len(parts) >= 2:
            groups.append(current)
            current = []
        current.append(index)
    if current:
        groups.append(current)
    return groups


def page_tables(page):
    """Detect the page's ruled tables once; region and grid builders both read it."""
    cached = getattr(page, '_reader_tables', None)
    if cached is None:
        cached = page.find_tables()
        try:
            page._reader_tables = cached
        except Exception:
            pass
    return cached


def ruled_cells(page, box):
    """Cell rectangles from the page's own rules, only when they look like a grid.

    A table drawn with faint or partial rules makes pdfplumber's text strategy
    hand back slivers eight points wide. Rebuilding cells from those would place
    numbers in the wrong column, so they are rejected here and the geometric
    builder takes over.
    """
    inside = [table for table in page_tables(page)
              if table.bbox[0] >= box[0] - 6 and table.bbox[2] <= box[2] + 6
              and table.bbox[1] >= box[1] - 6 and table.bbox[3] <= box[3] + 6]
    if not inside:
        return None
    cells = [tuple(cell) for cell in max(inside, key=lambda table: len(table.cells)).cells]
    if len(cells) < 4:
        return None
    widths = sorted(cell[2] - cell[0] for cell in cells)
    if widths[len(widths) // 2] < 18 or widths[0] < 10:
        return None
    covered = sum((cell[2] - cell[0]) * (cell[3] - cell[1]) for cell in cells)
    if covered < (box[2] - box[0]) * (box[3] - box[1]) * .45:
        return None
    return cells


def table_grid(page, box):
    """Rebuild one detected region as a cell matrix, or return None.

    Rows come from where a record starts, columns from the gaps between words,
    and merged headers from the rules that enclose them. Every word inside the
    region lands in exactly one cell, so the matrix can never lose or duplicate
    a character; when that cannot be guaranteed the caller keeps the text.
    """
    words = [word for word in page.extract_words(extra_attrs=['size', 'fontname'], x_tolerance=2, y_tolerance=3)
             if box[0] - 1 <= (word['x0'] + word['x1']) / 2 <= box[2] + 1
             and box[1] - 1 <= (word['top'] + word['bottom']) / 2 <= box[3] + 1]
    if len(words) < 6:
        return None
    rows = rows_from_words(words)
    size = collections.Counter(round(word['size'], 1) for word in words).most_common(1)[0][0]
    gap = max(10, size * 1.6)
    left = min(word['x0'] for word in words)
    edges = column_edges(rows, size)
    if len(edges) < 2:
        return None
    groups = row_groups(rows, left, gap)
    bands = stripe_bands(page, box)
    if bands:
        grouped = [[] for _ in bands]
        for index, row in enumerate(rows):
            centre = (row['top'] + row['bottom']) / 2
            target = next((position for position, (top, bottom) in enumerate(bands) if top - 1 <= centre <= bottom + 1), None)
            if target is None:
                target = min(range(len(bands)), key=lambda position: abs((bands[position][0] + bands[position][1]) / 2 - centre))
            grouped[target].append(index)
        grouped = [group for group in grouped if group]
        if len(grouped) >= 2:
            groups = grouped
    if len(groups) < 2:
        return None
    matrix = []
    for group in groups:
        cells = [''] * (len(edges) + 1)
        for index in group:
            for word in sorted(rows[index]['words'], key=lambda word: word['x0']):
                centre = (word['x0'] + word['x1']) / 2
                cells[bisect.bisect_right(edges, centre)] = join_words(
                    cells[bisect.bisect_right(edges, centre)], word['text'])
        matrix.append(cells)
    # Merged headers: a rule rectangle spanning several columns binds them.
    spans = {}
    cells_geom = ruled_cells(page, box)
    if cells_geom:
        bands = [(min(rows[index]['top'] for index in group), max(rows[index]['bottom'] for index in group)) for group in groups]
        for (x0, top, x1, bottom) in cells_geom:
            first, last = bisect.bisect_right(edges, x0), bisect.bisect_right(edges, x1)
            if last - first < 2:
                continue
            hit = [index for index, (band_top, band_bottom) in enumerate(bands)
                   if top <= band_top + 2 and bottom >= band_bottom - 2]
            if len(hit) != 1 or (hit[0], first) in spans:
                continue
            spans[(hit[0], first)] = last - first
    for (row, first), width in sorted(spans.items(), reverse=True):
        merged = [matrix[row][column] for column in range(first, min(first + width, len(matrix[row])))]
        matrix[row][first] = ' '.join(value for value in merged if value).strip()
        for column in range(first + 1, min(first + width, len(matrix[row]))):
            matrix[row][column] = ''
    if chart_labels(matrix):
        return None
    # A column with no text anywhere is a stray gap, not a column.
    used = [column for column in range(len(matrix[0])) if any(row[column] for row in matrix)]
    if len(used) < 2:
        return None
    matrix = [[row[column] for column in used] for row in matrix]
    kept = {column: index for index, column in enumerate(used)}
    spans = {(row, kept[first]): width for (row, first), width in spans.items() if first in kept}
    # The same characters, in cell order: a wrapped cell legitimately reads
    # before a neighbour's later line, so order across cells is not comparable,
    # but nothing may be lost or duplicated.
    strip = lambda value: re.sub(r'\s+', '', value)
    if collections.Counter(strip(''.join(''.join(row) for row in matrix))) != collections.Counter(strip(''.join(row['text'] for row in rows))):
        return None
    return {'bbox': [min(word['x0'] for word in words), rows[groups[0][0]]['top'],
                     max(word['x1'] for word in words), rows[groups[-1][-1]]['bottom']],
            'columns': len(used), 'rows': matrix, 'spans': spans, 'method': 'grid'}


def grid_text(matrix):
    return '\n'.join('\t'.join(cell for cell in row).rstrip() for row in matrix)


def bold_row(row):
    """A bold first row is a column header; a data row must stay td."""
    words = row['words']
    ratio = sum('bold' in w.get('fontname', '').lower() for w in words) / max(1, len(words))
    return ratio >= .6


def run_grid(rows, run, edges, tolerance, window=None):
    """Cells for one run of rows; stops where a row no longer fits the columns."""
    grid, used_rows = [], []
    for index in run:
        row = rows[index]
        cells, cell_words = [''] * len(edges), [[] for _ in edges]
        for word in row['words']:
            if window is not None and not (window[0] <= (word['x0'] + word['x1']) / 2 < window[1]):
                continue
            column = 0
            for position, edge in enumerate(edges):
                if word['x0'] >= edge - tolerance:
                    column = position
            cell_words[column].append(word)
        if not any(cell_words):
            continue
        for position, words_ in enumerate(cell_words):
            cells[position] = words_text(words_)
        filled = [position for position, value in enumerate(cells) if value]
        # A wrapped cell continues the row above; a genuine row keeps its own
        # left-hand label or fills several columns.
        if len(filled) == 1 and filled[0] >= 1 and grid and cells[filled[0]]:
            previous = grid[-1]
            if previous[filled[0]]:
                previous[filled[0]] = join_cell(previous[filled[0]], cells[filled[0]])
                used_rows.append(index)
                continue
        grid.append(cells)
        used_rows.append(index)
    return grid, used_rows, None


def join_cell(left, right):
    if left.endswith('\u00ad'):
        return left[:-1] + right
    if left.endswith('-') and right[:1].islower():
        return left + right
    return left.rstrip() + ' ' + right.lstrip()


def semantic_tables(page):
    words = page.extract_words(extra_attrs=['fontname','size'], x_tolerance=2,y_tolerance=3)
    lines = []
    for row in rows_from_words(words):
        if re.match(r'^(?:Exhibit|FIGURE|Table|Source:)\b',row['text'],re.I) or row['text'].startswith('Source:'):
            groups=[[]]
            for w in row['words']:
                if groups[-1] and re.match(r'^(?:Exhibit|FIGURE|Table|Source:)$',w['text'],re.I):groups.append([])
                groups[-1].append(w)
            lines.extend(rows_from_words(g)[0] for g in groups if g)
        else:lines.append(row)
    captions = [r for r in lines if caption_rules.is_caption(r['text'])]
    result = []
    owned = []
    for ci, caption in enumerate(captions):
        # Only a caption followed by a same-column source line defines a region.
        sources = [r for r in lines if r['top']>caption['bottom']+15 and re.match(r'^Source:',r['text'],re.I) and abs(r['words'][0]['x0']-caption['words'][0]['x0'])<25]
        following = [c['top'] for c in captions if c['top']>caption['top']+12]
        end = min(sources,key=lambda r:r['top'])['top'] if sources else min(following,default=page.height-45)
        # A captioned matrix keeps its own policy (grid or original image); the
        # alignment-only builder must never override that decision.
        owned.append((caption['top'] - 2, end + 1))
        if any(c['top']<end and c['top']>caption['top']+12 for c in captions): continue
        left = caption['words'][0]['x0']
        peers=[c['words'][0]['x0']-12 for c in captions if abs(c['top']-caption['top'])<20 and c['words'][0]['x0']>left+80]
        right_limit=min(peers,default=page.width-10)
        # A chart is a bitmap; its axis labels must never become a table.
        if any(i['x0']<right_limit and i['x1']>left and i['top']<end and i['bottom']>caption['bottom']
               for i in page.images): continue
        cells = [r for r in page.rects if r['top']>=caption['bottom']-1 and r['bottom']<=end+1 and r['width']>=20 and 8<=r['height']<=120 and r['x0']>=left-6 and r['x1']<=right_limit]
        # At least three aligned bands with adjacent cells, avoiding chart bars.
        bands = []
        for r in cells:
            band = next((b for b in bands if abs(b['top']-r['top'])<1),None)
            if band is None: band={'top':r['top'],'cells':[]};bands.append(band)
            band['cells'].append(r)
        aligned = [b for b in bands if len(clusters([r['x0'] for r in b['cells']]))>=2]
        if len(aligned)<3:
            # Shaded-row tables: one stripe per row, columns drawn as rules.
            # Without rules the column count is unknown; keep the original image.
            if bands and all(len(clusters([r['x0'] for r in b['cells']]))<2 for b in bands):
                stripe = stripe_table(page, {**caption, 'index': ci}, left, right_limit, end)
                if stripe: result.append(stripe)
            continue
        top = min(b['top'] for b in aligned)
        bottom = max(r['bottom'] for b in aligned for r in b['cells'])
        cells = [r for r in cells if r['top']>=top-1 and r['bottom']<=bottom+1]
        # Discard inset duplicate rectangles and text-line boxes inside one cell.
        outer=[]
        for r in cells:
            if any(q is not r and q['x0']<=r['x0']+.1 and q['x1']>=r['x1']-.1 and q['top']<=r['top']+.1 and q['bottom']>=r['bottom']-.1 and
                   (q['height']>r['height']+.5 or q['width']>r['width']+.5) and abs(q['x0']-r['x0'])<8 and abs(q['x1']-r['x1'])<8 for q in cells): continue
            outer.append(r)
        starts = clusters([r['x0'] for r in outer])
        right = max(r['x1'] for r in outer)
        target_words = [w for w in words if top-1 <= (w['top']+w['bottom'])/2 <= bottom+1 and left-4 <= w['x0'] and w['x1']<=right+1]
        if not target_words: continue
        if starts and starts[0]<=left+12:
            edges = [*starts,right]
        else:
            # Unshaded historical columns often have no rectangles: recover all
            # columns from the aligned header rather than only the shaded ones.
            header = [r for r in rows_from_words(target_words) if r['top']<top+15]
            candidates=[]
            for row in header:
                groups=[[]]
                for w in row['words']:
                    if groups[-1] and w['x0']-groups[-1][-1]['x1']>7: groups.append([])
                    groups[-1].append(w)
                candidates.append(groups)
            groups=max(candidates,key=len,default=[])
            if len(groups)<3 or not groups or sum(bool(re.search(r'bold|bld|demi|heavy',w['fontname'],re.I)) for group in groups for w in group)<sum(len(g) for g in groups)*.5: continue
            edges=[left-1]+[(a[-1]['x1']+b[0]['x0'])/2 for a,b in zip(groups,groups[1:])]+[right+1]
        if len(edges)<3 or len(edges)>22: continue
        font=collections.Counter(round(w['size'],1) for w in target_words).most_common(1)[0][0]
        expanded=[w for w in words if caption['bottom']+4 <= w['top'] < end-1 and edges[0]-1<=w['x0'] and w['x1']<=edges[-1]+1 and abs(w['size']-font)<1.1]
        for row in rows_from_words(expanded):
            cols={bisect.bisect_right(edges,(w['x0']+w['x1'])/2)-1 for w in row['words']}
            if len(cols)>=min(3,len(edges)-1):
                if row['top']<top and top-row['top']<30 and sum(bool(re.search(r'bold|bld',w['fontname'],re.I)) for w in row['words'])>=len(row['words'])*.5:top=row['top']-1
                rest=[w for w in row['words'] if (w['x0']+w['x1'])/2>=edges[1]]
                first=[w for w in row['words'] if (w['x0']+w['x1'])/2<edges[1]]
                values=[w for w in rest if (w['x0']+w['x1'])/2<edges[-2]] if len(edges)>4 else rest
                numeric=values and sum(bool(re.match(r'^[+−-]?\d',w['text'])) for w in values)>=len(values)*.45
                if row['top']>=bottom and row['top']-bottom<20 and first and len(words_text(first))<60 and (len(edges)==3 or numeric):bottom=row['bottom']+1
        target_words=[w for w in words if top-0.1 <= (w['top']+w['bottom'])/2 <= bottom+0.1 and edges[0]-1<=w['x0'] and w['x1']<=edges[-1]+1]
        # Outer cell height carries rowspans (e.g. a multiline narrative).
        first_col = [r for r in outer if abs(r['x0']-edges[0])<3]
        row_rects = first_col or [r for r in outer if abs(r['x0']-starts[0])<3]
        spans=[]
        for r in sorted(row_rects,key=lambda r:(r['top'],-r['height'])):
            span=(r['top'],r['bottom'])
            if any(abs(a-span[0])<1 and abs(b-span[1])<1 for a,b in spans):continue
            if any(a<=span[0]+1 and b>=span[1]-1 for a,b in spans):continue
            spans.append(span)
        spans.sort()
        bounds=sorted(set([top,bottom]+[v for span in spans for v in span]))
        # Remove line boundaries inside a larger first-column cell.
        bounds=[v for v in bounds if not any(a+.5<v<b-.5 for a,b in spans)]
        # A background stripe may enclose several distinct numeric rows. Only
        # narrative cells use its full height; currency/price rows stay separate.
        for a,b in list(zip(bounds,bounds[1:])):
            keys=[]
            for line in rows_from_words([w for w in target_words if a<=(w['top']+w['bottom'])/2<b]):
                first=[w for w in line['words'] if (w['x0']+w['x1'])/2<edges[1]]
                rest=[w for w in line['words'] if (w['x0']+w['x1'])/2>=edges[1]]
                cols={bisect.bisect_right(edges,(w['x0']+w['x1'])/2)-1 for w in rest}
                if first and len(cols)>=3 and sum(bool(re.match(r'^[+−-]?\d',w['text'])) for w in rest)>=len(rest)*.5 and len(words_text(first))<60:
                    keys.append((line['top']+line['bottom'])/2)
            if len(keys)>1:bounds.extend((x+y)/2 for x,y in zip(keys,keys[1:]))
        bounds=sorted(set(bounds))
        rows, cell_boxes=[],[]
        assigned=0
        broken=False
        for a,b in zip(bounds,bounds[1:]):
            row_words=[w for w in target_words if a-0.1 <= (w['top']+w['bottom'])/2 < b-0.1 or (b==bottom and a-0.1 <= (w['top']+w['bottom'])/2 <= b+1)]
            if not row_words:continue
            row=['']*(len(edges)-1);boxes=[]
            for j,(x0,x1) in enumerate(zip(edges,edges[1:])):
                ws=[w for w in row_words if x0 <= (w['x0']+w['x1'])/2 < x1 or (j==len(edges)-2 and x0<=(w['x0']+w['x1'])/2<=x1+1)]
                broken = broken or cell_gap_broken(ws)
                row[j]=words_text(ws);assigned+=len(ws);boxes.append([x0,a,x1,b])
            rows.append(row);cell_boxes.append(boxes)
        if assigned!=len(target_words) or len(rows)<3: continue
        # Edges from cells alone can be too coarse (two columns landing in one
        # cell). Rules are authoritative; without rules a broken gap means the
        # column count is unknown, so no table is produced.
        if broken and not vertical_rules(page, top, bottom, edges[0], edges[-1]): continue
        # Combine the upper part of a wrapped header with the main header row.
        if len(rows)>1 and not rows[0][0] and rows[1][0] and sum(bool(v) for v in rows[0])>=2:
            rows[1]=[' '.join(v for v in pair if v) for pair in zip(rows[0],rows[1])]
            for box in cell_boxes[1]:box[1]=cell_boxes[0][0][1]
            rows.pop(0);cell_boxes.pop(0)
        if len(rows)>1 and not rows[0][0] and not rows[1][0] and sum(bool(re.fullmatch(r'20\d{2}',v)) for v in rows[1][1:])>=len(rows[1][1:])*.7:
            parents=[(i,v) for i,v in enumerate(rows[0]) if v]
            if parents:
                rows[1]=[v if c==0 else rows[0][min(parents,key=lambda p:abs(p[0]-c))[0]]+' '+v for c,v in enumerate(rows[1])]
                for box in cell_boxes[1]:box[1]=cell_boxes[0][0][1]
                rows.pop(0);cell_boxes.pop(0)
        if any(not any(row[c].strip() for row in rows) for c in range(len(edges)-1)):continue
        tone_cells, tone_values = colour_tones(page, [edges[0],top,edges[-1],bottom])
        result.append({'id':f"p{page.page_number}-table-clean-{ci}", 'page':page.page_number,'kind':'table','bbox':[edges[0],top,edges[-1],bottom], 'rows':rows,'cellBoxes':cell_boxes,'caption':caption['text'],'method':'geometry-cells-and-text','sourceWords':len(target_words),'columns':len(edges)-1,'toneCells':tone_cells,'toneValues':tone_values})
    body_size = collections.Counter(round(w['size'], 1) for w in words).most_common(1)[0][0] if words else 10
    result.extend(ruleless_grids(page, lines, max(10, body_size * 1.6), [t['bbox'] for t in result], owned))
    return result

def visible_crop(page, bbox):
    # PDF objects can extend outside a nonzero CropBox (for example a footer).
    # Validate only visible source text instead of crashing while opening it.
    x0, top, x1, bottom = page.bbox
    clipped = (max(x0, bbox[0]), max(top, bbox[1]), min(x1, bbox[2]), min(bottom, bbox[3]))
    if clipped[0] >= clipped[2] or clipped[1] >= clipped[3]:
        return None
    return page.crop(clipped)


def valid_legacy_table(page, table):
    rows=table.extract()
    if len(rows)<2 or max(map(len,rows),default=0)<2:return False
    if sum(any(v and v.strip() for v in row) for row in rows)<2:return False
    crop=visible_crop(page,table.bbox)
    raw=normalized(crop.extract_text() or '') if crop is not None else ''
    extracted=normalized(''.join(v or '' for row in rows for v in row))
    if not raw:return False
    counts=collections.Counter(raw);actual=collections.Counter(extracted)
    missing=sum((counts-actual).values());excess=sum((actual-counts).values())
    return missing<=max(2,len(raw)*.015) and excess<=max(2,len(raw)*.015)

def table_repair_plan(args):
    import pdfplumber
    tables,baseline,caption_only,fallback,compact=[],{},[],[],[]
    with pdfplumber.open(args['source']) as pdf:
        for page in pdf.pages:
            # Only regions that rebuild into a complete grid can replace content.
            for item in table_regions(page):
                grid=table_grid(page,item['bbox'])
                if not grid:continue
                tables.append({'id':f"p{page.page_number}-table-grid-{len(tables)}",'page':page.page_number,'kind':'table',
                               'bbox':grid['bbox'],'rows':grid['rows'],
                               'spans':[{'row':row,'column':column,'colspan':width} for (row,column),width in (grid.get('spans') or {}).items()],
                               'caption':item.get('caption') or '','method':grid['method'],'columns':grid['columns']})
            legacy=page.find_tables()
            for index,t in enumerate(legacy):
                bid=f'p{page.page_number}-table-{index}'
                rows=t.extract();value=''.join(v or '' for row in rows for v in row)
                baseline[bid]=value
                if re.match(r'^\s*(?:Exhibit|FIGURE|Table)\s+\d+[.:]',value,re.I) and sum(bool(normalized(''.join(v or '' for v in row))) for row in rows)==1:
                    caption_only.append({'id':bid,'page':page.page_number,'text':value,'bbox':list(t.bbox)})
    return {'tables':tables,'baseline':baseline,'captionOnly':caption_only,'fallback':fallback,'compact':compact,'tableVersion':TABLE_VERSION}
