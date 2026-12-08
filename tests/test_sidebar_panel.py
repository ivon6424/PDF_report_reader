"""A framed information strip in the page margin is publishing matter, not a table.

It lists the date, the series, the authors, their contact details and a
glossary. Its heading is not always extractable text, so the keyword anchor in
``layout.auxiliary_regions`` misses it and an alignment-only table detector
claims the strip - which then reached the article as an image of a table.
"""
import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))
from reportlab.pdfgen.canvas import Canvas
from reading import publication_panels, lines_for
from worker import import_pdf

STRIP = ['12 January 2026', 'GEM Fixed Income Strategy', 'Global', 'Jane Doe',
         'Emerging Asia Strategist', 'jane.doe@example.com', 'Glossary',
         'FI - Financial institutions']
PROSE = ['Analyst certification', 'Jane Doe', 'Strategist',
         'Certified: these are the personal views of the author.']
BODY = [
    'The body column explains the framework of the note for its readers, and it',
    'keeps the same measure as the paragraphs that follow in the same column.',
    'A third sentence carries the argument further without changing the layout.',
    'The last sentence closes the short introduction to the analysis below.',
]


def build(path):
    canvas = Canvas(str(path), pagesize=(612, 792))
    for number, strip_lines in enumerate([STRIP, PROSE], start=1):
        canvas.setFont('Helvetica-Bold', 16)
        canvas.drawString(40, 740, f'An analytical report title {number}')
        canvas.setFont('Helvetica', 9.5)
        for index, line in enumerate(BODY):
            text = line if index < len(BODY) - 1 else f'{line} (page {number})'
            canvas.drawString(40, 680 - index * 13, text)
        canvas.rect(372, 340, 226, 270, stroke=1, fill=0)
        canvas.setFont('Helvetica', 7)
        for index, line in enumerate(strip_lines):
            canvas.drawString(378, 596 - index * 13, line)
        canvas.showPage()
    canvas.save()


class PublicationPanelTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import pdfplumber
        cls.folder = ROOT / 'tmp/tests/publication-panel'
        cls.folder.mkdir(parents=True, exist_ok=True)
        cls.source = cls.folder / 'strip.pdf'
        build(cls.source)
        cls.pdf = pdfplumber.open(cls.source)
        cls.result = import_pdf({'source': str(cls.source), 'output': str(cls.folder / 'out')}, 1)

    @classmethod
    def tearDownClass(cls):
        cls.pdf.close()

    def page(self, number):
        return self.pdf.pages[number - 1]

    def test_framed_margin_strip_is_a_publishing_panel(self):
        page = self.page(1)
        panels = publication_panels(page, lines_for(page), None)
        self.assertEqual(len(panels), 1, panels)
        self.assertEqual(panels[0]['kind'], 'publication-sidebar')
        self.assertIn('Glossary', panels[0]['text'])

    def test_framed_column_with_prose_is_kept(self):
        page = self.page(2)
        self.assertEqual(publication_panels(page, lines_for(page), None), [],
                         'a framed column of real prose is part of the article')

    def test_strip_does_not_reach_the_article(self):
        text = ' '.join(b.get('text') or '' for b in self.result['blocks'] if b['kind'] in ('text', 'ocr'))
        self.assertNotIn('Glossary', text)
        self.assertNotIn('jane.doe@example.com', text)
        self.assertIn('The body column explains the framework', text)
        kinds = [(a['page'], a['kind']) for a in self.result['auxiliary']]
        self.assertIn((1, 'publication-sidebar'), kinds)

    def test_strip_is_not_retained_as_a_table(self):
        self.assertFalse([b for b in self.result['blocks'] if b.get('role') == 'table-original'],
                         'the information strip must not become a table image')


if __name__ == '__main__':
    unittest.main()
