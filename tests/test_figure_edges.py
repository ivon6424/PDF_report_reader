"""A crop edge that lands mid-row destroys text instead of only looking wrong.

The fixed 5 pt gap between a figure caption and the plot assumed the next row
starts further away than that. Table titles and chart subtitles routinely sit
1-4 pt below the caption, so the top half of that line was cropped away and the
remainder never entered the article either. These tests pin the snap rule.
"""
import pathlib
import sys
import unittest

import pdfplumber
from reportlab.pdfgen.canvas import Canvas

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))
from layout import caption_figures, snap_to_rows

ROWS = [
    {'top': 100.0, 'bottom': 109.0, 'x0': 40.0, 'x1': 300.0},
    {'top': 112.0, 'bottom': 121.0, 'x0': 40.0, 'x1': 300.0},
    {'top': 200.0, 'bottom': 209.0, 'x0': 320.0, 'x1': 560.0},
]


class SnapTests(unittest.TestCase):
    def test_a_row_only_partly_inside_is_still_kept_whole(self):
        # Table cells in adjacent columns interleave, so a cell mostly outside
        # the box can still be data. Shrinking past it deleted real numbers.
        box = snap_to_rows((30, 107.5, 310, 190), ROWS)
        self.assertLessEqual(box[1], 100.0)

    def test_a_row_outside_the_horizontal_span_is_ignored(self):
        box = snap_to_rows((30, 205, 310, 400), ROWS)
        self.assertEqual(box[1], 205)

    def test_a_box_thinner_than_the_minimum_is_rejected(self):
        box = snap_to_rows((30, 109.5, 310, 112.0), ROWS)
        self.assertIsNone(box, 'nothing survives between two adjacent rows')

    def test_the_result_never_leaves_the_page(self):
        box = snap_to_rows((-5, -3, 600, 900), ROWS, height=792)
        self.assertGreaterEqual(box[1], 0)
        self.assertLessEqual(box[3], 792)

    def test_a_box_that_already_sits_between_rows_is_untouched(self):
        box = snap_to_rows((30, 125, 310, 195), ROWS)
        self.assertEqual(box, (30, 125, 310, 195))


def rows_of(page):
    groups = {}
    for word in page.extract_words(x_tolerance=2, y_tolerance=3):
        groups.setdefault(round(word['top'] / 2) * 2, []).append(word)
    out = []
    for key in sorted(groups):
        words = sorted(groups[key], key=lambda w: w['x0'])
        out.append({'top': min(w['top'] for w in words), 'bottom': max(w['bottom'] for w in words),
                    'x0': words[0]['x0'], 'x1': words[-1]['x1'],
                    'text': ' '.join(w['text'] for w in words)})
    return out


class FigureEdgeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = ROOT / 'tmp/tests/figure-edges'
        folder.mkdir(parents=True, exist_ok=True)

        def build(name, subtitle_gap, note_gap):
            path = folder / name
            canvas = Canvas(str(path), pagesize=(612, 792))
            canvas.setFont('Helvetica', 10)
            canvas.drawString(45, 700, 'Figure 1: Cost build-up of one gigawatt')
            canvas.setFont('Helvetica', 9)
            canvas.drawString(45, 700 - 12 - subtitle_gap, 'Cost build-up of 1GW capacity data center ($ bn)')
            for stroke in ((60, 600, 350, 600), (60, 600, 60, 655), (60, 620, 350, 648)):
                canvas.line(*stroke)
            canvas.setFont('Helvetica', 8)
            canvas.drawString(45, 560 + note_gap, 'Note: estimates cover the full build.')
            canvas.drawString(45, 545, 'Source: Example estimates, 2026.')
            canvas.save()
            handle = pdfplumber.open(path)
            cls.handles.append(handle)
            cls.pages[name] = handle.pages[0]
            cls.sources[name] = path

        cls.pages, cls.sources, cls.handles = {}, {}, []
        build('tight.pdf', 0, 0)
        build('roomy.pdf', 9, 9)

    @classmethod
    def tearDownClass(cls):
        for handle in cls.handles:
            handle.close()

    def cuts(self, box, rows):
        hits = []
        for row in rows:
            if row['x1'] < box[0] + 1 or row['x0'] > box[2] - 1:
                continue
            if row['top'] < box[1] < row['bottom'] or row['top'] < box[3] < row['bottom']:
                hits.append(row['text'])
        return hits

    def test_a_subtitle_tight_under_the_caption_stays_whole(self):
        page = self.pages['tight.pdf']
        boxes = caption_figures(page, [])
        self.assertTrue(boxes, 'the fixture must produce a figure box')
        for box in boxes:
            self.assertEqual(self.cuts(box, rows_of(page)), [], 'no edge may land inside a row')

    def test_a_note_tight_above_the_source_line_stays_whole(self):
        page = self.pages['tight.pdf']
        boxes = caption_figures(page, [])
        rows = rows_of(page)
        for box in boxes:
            for row in rows:
                if row['x1'] < box[0] + 1 or row['x0'] > box[2] - 1:
                    continue
                self.assertFalse(row['top'] < box[3] < row['bottom'],
                                 f"the foot cut through: {row['text']}")

    def test_a_roomy_layout_keeps_the_original_padding(self):
        page = self.pages['roomy.pdf']
        boxes = caption_figures(page, [])
        self.assertTrue(boxes)
        caption = next(row for row in rows_of(page) if row['text'].startswith('Figure 1:'))
        self.assertAlmostEqual(boxes[0][1], caption['bottom'] + 5, delta=1.2)

    def test_the_snapped_box_still_covers_the_plotted_area(self):
        page = self.pages['tight.pdf']
        boxes = caption_figures(page, [])
        self.assertTrue(boxes)
        top, bottom = boxes[0][1], boxes[0][3]
        self.assertLess(top, 132, 'the crop must start above the plot')
        self.assertGreater(bottom, 190, 'the crop must reach the source line')


if __name__ == '__main__':
    unittest.main()
