import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))
from strips import (  # noqa: E402
    MIN_GAP, body_size, confirm, document_strips, inside, page_strips,
)

RUN = '0d7cb8ec288dde2bbc149608357ca797'


def glyph(text, x0, top, size=4.9, height=4.93):
    return {'text': text, 'x0': x0, 'x1': x0 + 4.9, 'top': top, 'bottom': top + height, 'size': size}


def body_line(text, top, x0=68.0, width=356.0, size=10.0):
    """A line of body prose, wide enough that it can never be a strip."""
    return {'text': text, 'x0': x0, 'x1': x0 + width, 'top': top, 'bottom': top + 10, 'size': size}


def prose(top, count=40, size=10.0):
    """One printed line: many glyphs, which is what makes a page's mode the body."""
    return [glyph('a', 68 + index * 8, top, size=size, height=size) for index in range(count)]


def strip_chars(x0=579.5, top=473.95, run=RUN, pitch=4.93):
    return [glyph(char, x0, top + index * pitch) for index, char in enumerate(run)]


class Page:
    def __init__(self, chars):
        self.chars = chars


class BodySizeTests(unittest.TestCase):
    def test_body_type_is_measured_for_the_whole_document(self):
        # One figure-heavy page carries mostly 5pt callout labels. A per-page
        # mode would report 5pt there and every threshold would drift off the
        # real body text on the other pages.
        body = prose(100) + prose(120)
        labels = [glyph('x', 100 + index * 5, 400, size=5.0) for index in range(40)]
        pages = [Page(body), Page(body), Page(labels)]
        self.assertEqual(body_size(pages), 10.0)

    def test_one_dense_chart_page_cannot_outvote_the_prose(self):
        body = prose(100)
        labels = [glyph('x', 100 + index * 5, 400, size=5.0) for index in range(400)]
        self.assertEqual(body_size([Page(body), Page(labels)]), 10.0)

    def test_no_chars_is_not_a_crash(self):
        self.assertEqual(body_size([Page([])]), 0.0)


class StripTests(unittest.TestCase):
    def test_a_running_edge_code_is_a_strip(self):
        found = page_strips(Page(strip_chars() + [body_line('prose here', 480)]), 10.0)
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0]['text'], RUN)
        self.assertGreaterEqual(found[0]['bbox'][0], 570)

    def test_a_small_label_inside_the_column_is_not_a_strip(self):
        # Same tiny type, but it sits inside the text block: no clear gap.
        chars = strip_chars(x0=200.0) + [body_line('prose here', 480)]
        self.assertEqual(page_strips(Page(chars), 10.0), [])

    def test_a_wide_run_is_not_a_strip(self):
        chars = [glyph(c, 300 + index * 4, 400) for index, c in enumerate('abcdefghijklmnopqrstuvwxyz')]
        self.assertEqual(page_strips(Page(chars), 10.0), [])

    def test_a_short_run_is_not_a_strip(self):
        self.assertEqual(page_strips(Page(strip_chars(run='0d7')), 10.0), [])

    def test_spaced_prose_is_not_a_strip(self):
        run = 'word word word'
        self.assertEqual(page_strips(Page(strip_chars(run=run, pitch=10)), 10.0), [])

    def test_a_flat_row_is_not_a_strip(self):
        chars = [glyph(c, 579.5 + index * 4.9, 470) for index, c in enumerate(RUN)]
        self.assertEqual(page_strips(Page(chars), 10.0), [])


class ConfirmTests(unittest.TestCase):
    def candidate(self, text, x0=579.5):
        return {'bbox': [x0, 470.0, x0 + 10, 625.0], 'text': text, 'glyphs': len(text)}

    def test_a_run_repeated_on_another_page_is_kept(self):
        kept = confirm([[self.candidate(RUN)], [self.candidate(RUN)]], 2)
        self.assertEqual(len(kept[0]), 1)

    def test_a_short_run_seen_once_is_dropped(self):
        kept = confirm([[self.candidate('0d7cb8')], [self.candidate('999x')]], 2)
        self.assertEqual(kept, [[], []])

    def test_a_long_run_needs_no_second_page(self):
        long_run = 'a' * 30
        kept = confirm([[self.candidate(long_run)]], 1)
        self.assertEqual(len(kept[0]), 1)

    def test_document_strips_confirms_across_pages(self):
        pages = [Page(strip_chars() + prose(480)), Page(strip_chars() + prose(480))]
        strips = document_strips(pages)
        self.assertEqual([[s['text'] for s in page] for page in strips], [[RUN], [RUN]])


class InsideTests(unittest.TestCase):
    def test_a_glyph_in_the_box_is_inside(self):
        box = [579.5, 473.95, 589.5, 489.0]
        self.assertTrue(inside(glyph('0', 579.5, 474.0), [box]))

    def test_body_prose_is_outside(self):
        box = [579.5, 473.95, 589.5, 489.0]
        self.assertFalse(inside(glyph('a', 68.0, 480.0, size=10), [box]))

    def test_the_clearance_threshold_is_respected(self):
        # Guard the constant the gap gate depends on, so a silent edit to it is
        # caught here rather than by a wrong cut in a real report.
        self.assertEqual(MIN_GAP, 8.0)


if __name__ == '__main__':
    unittest.main()
