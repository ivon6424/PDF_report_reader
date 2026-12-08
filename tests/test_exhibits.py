"""Two exhibits printed side by side keep their own caption, plot and source.

The caption used to be hoisted above both plots whenever the left chart edge
crossed the inferred gutter, and a subtitle set in another weight was left out
of the caption block, so the crop started on top of it and only the image had
it. Both are ordering/pairing defects that no text-coverage check would catch.
"""
import pathlib
import re
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))
from reportlab.pdfgen.canvas import Canvas
from worker import import_pdf


class ParallelExhibitTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.folder = ROOT / 'tmp/tests/parallel-exhibits'
        cls.folder.mkdir(parents=True, exist_ok=True)
        source = cls.folder / 'pair.pdf'
        canvas = Canvas(str(source), pagesize=(612, 792))
        canvas.setFont('Helvetica', 9.5)
        for index, line in enumerate([
            'The first paragraph explains the framework used in this note and its',
            'limits, so that the two plots below are read in the right context.',
        ]):
            canvas.drawString(40, 700 - index * 13, line)
        for x, title, subtitle, source_line in [
            (40, 'Exhibit 3: Spot exchange rate undershoot fixings in recent weeks',
             'Spot USDCNY and daily fixings', 'Source: Bloomberg'),
            (330, 'Exhibit 4: The implementation of risk reserve dampened demand for',
             'FX forward contracts', 'Source: SAFE'),
        ]:
            canvas.setFont('Helvetica', 9)
            canvas.drawString(x, 600, title)
            canvas.setFont('Helvetica-Bold', 9)
            canvas.drawString(x + 2, 589, subtitle)
            canvas.rect(x + 5, 480, 200, 100, stroke=1, fill=0)
            canvas.line(x + 5, 530, x + 205, 560)
            canvas.line(x + 5, 500, x + 205, 545)
            canvas.setFont('Helvetica', 8)
            canvas.drawString(x, 460, source_line)
        canvas.showPage()
        canvas.save()
        cls.result = import_pdf({'source': str(source), 'output': str(cls.folder / 'out')}, 1)

    def article_order(self):
        blocks = {block['id']: block for block in self.result['blocks']}
        ids = [match.group(1) for match in re.finditer(r'data-block-id="([^"]+)"', self.result['html'])]
        return [blocks[i] for i in ids if i in blocks and blocks[i]['kind'] in ('figure', 'text')]

    def test_each_plot_follows_its_own_caption(self):
        items = self.article_order()
        figures = [(index, block) for index, block in enumerate(items) if block['kind'] == 'figure']
        self.assertEqual(len(figures), 2, [b['kind'] for b in items])
        for index, figure in figures:
            self.assertGreater(index, 0, 'a plot cannot open the page')
            caption = items[index - 1]
            self.assertEqual(caption['kind'], 'text')
            self.assertTrue(caption['text'].startswith('Exhibit'), caption['text'][:40])
            self.assertAlmostEqual(caption['bbox'][0], figure['bbox'][0], delta=10)
            self.assertIn(caption['text'][:9], figure.get('caption', ''))
        # The left exhibit comes first, as printed.
        self.assertLess(figures[0][1]['bbox'][0], figures[1][1]['bbox'][0])
        self.assertTrue(items[figures[0][0] - 1]['text'].startswith('Exhibit 3'))
        self.assertTrue(items[figures[1][0] - 1]['text'].startswith('Exhibit 4'))

    def test_subtitle_stays_in_the_article_and_outside_the_crop(self):
        captions = ' '.join(b['text'] for b in self.result['blocks'] if b.get('role') == 'caption')
        self.assertIn('Spot USDCNY and daily fixings', captions)
        self.assertIn('FX forward contracts', captions)
        for figure in [b for b in self.result['blocks'] if b['kind'] == 'figure']:
            # The subtitle is printed at the very top of the plot area; the crop
            # must begin below it or the words exist only inside the image.
            self.assertGreater(figure['bbox'][1], 200, figure['bbox'])

    def test_no_duplicate_crop_over_the_same_plot(self):
        for page in {b['page'] for b in self.result['blocks']}:
            boxes = [b['bbox'] for b in self.result['blocks']
                     if b['page'] == page and b['kind'] in ('figure', 'vector', 'table')]
            for index, first in enumerate(boxes):
                for second in boxes[index + 1:]:
                    overlap = (max(0, min(first[2], second[2]) - max(first[0], second[0]))
                               * max(0, min(first[3], second[3]) - max(first[1], second[1])))
                    smaller = min((first[2] - first[0]) * (first[3] - first[1]),
                                  (second[2] - second[0]) * (second[3] - second[1]))
                    self.assertLess(overlap, smaller * .5, (first, second))


if __name__ == '__main__':
    unittest.main()
