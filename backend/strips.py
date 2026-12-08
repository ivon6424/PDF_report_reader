"""Printed page-edge strips are decoration, not article text.

A publisher may draw a running control code down the outer margin: a vertical
column of 4-6pt glyphs, barely a word wide, repeating on every page. Each glyph
is a real character, so the text layer carries it, and the line grouper then
fuses it into whatever paragraph shares its rows - which is why a fragment like
"dd e 2bb" ends up inside a sentence, in the reading text and in its
translation. No downstream cleaner can repair that: by then the characters are
indistinguishable from content.

Removing the characters before anything reads the page is the only place that
fixes the reading text and every consumer of it at once. Detection is
geometric and shape-based only - never a publisher name, a file name or the
literal string - so a differently numbered strip in a different report is
caught by the same rule.

The gates are deliberately conservative: a wrong cut loses real article text,
a missed strip leaves the article as it is today.
"""
import collections
import re

from pdfplumber.page import FilteredPage

# A strip is narrower than a word and taller than a single line of type.
MAX_WIDTH = 16.0
MIN_HEIGHT = 60.0
# Far smaller than the document's body type.
MAX_SIZE_RATIO = 0.7
# Clear whitespace on at least one side, so it never sits inside a text block.
MIN_GAP = 8.0
# At least this many glyphs, all alphanumeric and unspaced: prose cannot look
# like this, while a control code always does.
MIN_RUN = 8
# A run this long is a strip even on a single page, where repetition cannot
# confirm it.
STRONG_RUN = 24
# How many pages must repeat the same run before it counts as furniture.
MIN_REPEAT = 2
ALNUM = re.compile(r'^[A-Za-z0-9]+$')
CLUSTER_X = 3.0


def body_size(pages):
    """The document's body type, as a vote among pages.

    Measured for the whole document rather than per page: figure-heavy pages
    carry mostly callout labels, so their own mode reports 5.5-7.7pt and every
    threshold below then drifts off the real body text. Voting by page keeps one
    dense chart page from outvoting the prose, which a character-weighted count
    would let it do.
    """
    votes = collections.Counter()
    for page in pages or []:
        sizes = collections.Counter(
            round(char.get('size') or 0, 1) for char in getattr(page, 'chars', []) or []
            if (char.get('text') or '').strip()
        )
        if sizes:
            votes[sizes.most_common(1)[0][0]] += 1
    if not votes:
        return 0.0
    return max(votes.items(), key=lambda pair: (pair[1], pair[0]))[0]


def page_strips(page, typical):
    """Vertical clusters of tiny unspaced glyphs on this page."""
    chars = [c for c in getattr(page, 'chars', []) or [] if (c.get('text') or '').strip()]
    if not chars or not typical:
        return []
    limit = typical * MAX_SIZE_RATIO
    small = [c for c in chars if (c.get('size') or 0) <= limit]
    if not small:
        return []
    clusters = []
    for char in sorted(small, key=lambda c: c['x0']):
        for cluster in clusters:
            if abs(cluster['x0'] - char['x0']) <= CLUSTER_X:
                cluster['chars'].append(char)
                cluster['x1'] = max(cluster['x1'], char['x1'])
                break
        else:
            clusters.append({'x0': char['x0'], 'x1': char['x1'], 'chars': [char]})
    found = []
    for cluster in clusters:
        left, right = cluster['x0'], cluster['x1']
        if right - left > MAX_WIDTH:
            continue
        top = min(c['top'] for c in cluster['chars'])
        bottom = max(c['bottom'] for c in cluster['chars'])
        if bottom - top < MIN_HEIGHT:
            continue
        inside_ = {id(c) for c in cluster['chars']}
        band = [c for c in chars if id(c) not in inside_ and c['bottom'] > top and c['top'] < bottom]
        # Anything sharing the same rows horizontally means the strip touches the
        # text block, or sits inside it, and then removing it would cut a sentence.
        if any(c['x0'] < right and c['x1'] > left for c in band):
            continue
        gap_left = min((left - c['x1'] for c in band if c['x1'] <= left), default=float('inf'))
        gap_right = min((c['x0'] - right for c in band if c['x0'] >= right), default=float('inf'))
        if min(gap_left, gap_right) < MIN_GAP:
            continue
        ordered = sorted(cluster['chars'], key=lambda c: (c['top'], c['x0']))
        # A running code is set solid; word spacing or leading between lines of
        # rotated text shows up as a gap no strip ever has.
        if any(ordered[i + 1]['top'] - ordered[i]['bottom'] > (ordered[i].get('size') or 0) * .5
               for i in range(len(ordered) - 1)):
            continue
        text = ''.join(c['text'] for c in ordered)
        if len(text) < MIN_RUN or not ALNUM.match(text):
            continue
        found.append({'bbox': [round(left, 1), round(top, 1), round(right, 1), round(bottom, 1)],
                      'text': text, 'glyphs': len(cluster['chars'])})
    return found


def confirm(per_page, page_count):
    """Keep only the candidates that are decoration rather than a number.

    Two independent confirmations, because a single page cannot prove a strip is
    running furniture: either the same run repeats on another page, or the run is
    long enough that no line of prose could produce it.
    """
    listing = [list(strips) for strips in per_page or []]
    if page_count < MIN_REPEAT:
        return listing
    counts = collections.Counter(strip['text'] for strips in listing for strip in strips)
    return [
        [strip for strip in strips
         if counts[strip['text']] >= MIN_REPEAT or len(strip['text']) >= STRONG_RUN]
        for strips in listing
    ]


def document_strips(pages):
    """Per-page strips, confirmed by either cross-page repetition or run shape."""
    listing = list(pages or [])
    typical = body_size(listing)
    return confirm([page_strips(page, typical) for page in listing], len(listing))


def inside(char, boxes):
    """Whether a glyph's top-left corner falls in one of the strip boxes."""
    x0, top = char['x0'], char['top']
    return any(a - .5 <= x0 <= c + .5 and b - .5 <= top <= d + .5 for a, b, c, d in boxes)


def cut(page, strips):
    """The same page with the strip glyphs gone; every other object untouched."""
    if not strips:
        return page
    boxes = [strip['bbox'] for strip in strips]

    def keep(obj):
        if obj.get('object_type') != 'char':
            return True
        return not inside(obj, boxes)

    filtered = page.filter(keep)
    result = FilteredPage(filtered, lambda obj: True)
    result._objects = dict(filtered.objects)
    # The source page was already de-duplicated by ``visible_page``; repeating
    # that here would be wasted work, but the flag must be set so no later
    # caller de-duplicates a view whose evidence is deliberately different.
    result._reader_visible_v1 = True
    return result


def cut_all(pages):
    """``(pages without strips, notes)`` - notes feed the audit trail."""
    listing = list(pages or [])
    strips = document_strips(listing)
    notes = []
    output = []
    for number, (page, found) in enumerate(zip(listing, strips), 1):
        if not found:
            output.append(page)
            continue
        output.append(cut(page, found))
        for strip in found:
            notes.append({'page': number, 'bbox': strip['bbox'], 'text': strip['text'],
                          'glyphs': strip['glyphs']})
    return output, notes
