"""Exact character de-duplication and immutable per-page evidence reuse.

The grouping algorithm is adapted from pdfplumber 0.11.9 utils/text.py.
Copyright (c) 2015, Jeremy Singer-Vine; MIT license (THIRD_PARTY_NOTICES.md).
Only restoration of original order uses an index instead of list.index.
"""
import itertools
from operator import itemgetter
from pdfplumber.page import FilteredPage
from pdfplumber.utils.clustering import cluster_objects


def dedupe_chars(chars, tolerance=.5, extra_attrs=('fontname', 'size')):
    key = itemgetter('upright', 'text', *(extra_attrs or ()))
    position = itemgetter('doctop', 'x0')
    # Keep the first position, including when the same object occurs twice.
    positions = {}
    for index, char in enumerate(chars):
        positions.setdefault(id(char), index)
    unique = []
    for _, group in itertools.groupby(sorted(chars, key=key), key=key):
        for ys in cluster_objects(list(group), itemgetter('doctop'), tolerance):
            for xs in cluster_objects(ys, itemgetter('x0'), tolerance):
                unique.append(sorted(xs, key=position)[0])
    return sorted(unique, key=lambda char: positions[id(char)])


def visible_page(page):
    # Only objects created here are marked; cropped/filtered derivatives must
    # recompute their evidence rather than accidentally sharing another view.
    if getattr(page, '_reader_visible_v1', False):
        return page
    filtered = page.filter(lambda obj: obj.get('object_type') != 'char' or
                           obj.get('size', 10) >= 2 and obj['bottom'] >= 0 and obj['top'] <= page.height)
    result = FilteredPage(filtered, lambda obj: True)
    result._objects = dict(filtered.objects)
    result._objects['char'] = dedupe_chars(filtered.chars)
    result._reader_visible_v1 = True
    return result


def capture_words(page):
    cached = getattr(page, '_reader_words_v1', None)
    if cached is None:
        words = page.extract_words(extra_attrs=['fontname', 'size'], x_tolerance=2, y_tolerance=3)
        cached = [{key: word[key] for key in ('text', 'x0', 'top', 'x1', 'bottom', 'fontname', 'size')} for word in words]
        page._reader_words_v1 = cached
    # Consumers may attach IDs or flags. They never own the shared evidence.
    return [dict(word) for word in cached]
