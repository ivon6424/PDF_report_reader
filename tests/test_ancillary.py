import pathlib
import sys
import unittest

ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'backend'))
from ancillary import classify_lines, ocr_regions, digital_regions, cleanup_plan
from layout import paragraph_groups

def line(text,top,size=8,x0=40):
    return dict(text=text,top=top,bottom=top+size,x0=x0,x1=330,size=size)

class AncillaryTests(unittest.TestCase):
    def test_bottom_body_sources_and_units_are_protected(self):
        rows=[line('Normal body near the bottom.',730,11),line('Source: Example data, 2025.',742),line('Units: percent',750),line('1. Extra publication note.',765)]
        result=classify_lines(rows,595,800,11)
        self.assertEqual([r['kind'] for r in result],['footnote'])
        self.assertNotIn('Normal body',result[0]['text'])
        self.assertEqual(classify_lines([line('Note: Series are seasonally adjusted.',745),line('Note: Shaded areas indicate recessions.',760)],595,800,11),[])

    def test_contacts_notes_and_wrapped_legal_text(self):
        rows=[line('research@example.com',710),line('Note: publication information',735),line('continued footnote',744),line('Copyright 2026, all rights reserved',770)]
        result=classify_lines(rows,595,800,11)
        self.assertEqual([r['kind'] for r in result],['contact','footnote','legal'])
        self.assertIn('continued footnote',result[1]['text'])
        self.assertEqual(classify_lines(rows,595,800,11,preferences={'ignoreFootnotes':False,'ignoreContacts':False}),[])

    def test_ocr_coordinates_and_low_confidence_cannot_authorize_removal(self):
        box=lambda top,ht:[[80,top],[660,top],[660,top+ht],[80,top+ht]]
        rows=[(box(200,22),'Normal body',.99),(box(250,22),'Second line',.99),(box(1420,16),'research@example.com',.99),(box(1480,16),'Note: low confidence',.6)]
        result=ocr_regions(rows,1190,1600,595,800)
        self.assertEqual(len(result),1)
        self.assertEqual(result[0]['bbox'][1],710)

    def test_regular_font_subheading_is_a_heading(self):
        item=line('Why is there so much background pessimism right now?',490,12)
        item.update(ids=[],page=1,bold=False,content=item['text'])
        self.assertEqual(paragraph_groups([item],9)[0]['tag'],'heading')

    def test_slightly_smaller_notes_and_phone_are_removed_but_dates_are_retained(self):
        rows=[line('Note: publication note',710,8),line('+44-20-7545-1149',730,8),line('2026-10-11',750,8)]
        result=classify_lines(rows,595,800,9)
        self.assertEqual([r['kind'] for r in result],['footnote','contact'])

    def test_actual_report_margin_marks_and_heading_geometry(self):
        source=ROOT/'release/win-unpacked/data/documents/266a692e-4037-446e-9f9c-463f1b27d4bd/original.pdf'
        if not source.exists():self.skipTest('User report is not present')
        import pdfplumber
        with pdfplumber.open(source) as pdf:
            regions=digital_regions(pdf.pages[0])
            marks=[r for r in regions if r['kind']=='margin-art']
            self.assertTrue(marks)
            self.assertLess(marks[0]['bbox'][2],21)
            self.assertIn('T',marks[0]['text'])
        plan=cleanup_plan({'source':str(source),'blocks':[{'id':'heading','kind':'text','page':1,'text':'Why is there so much background pessimism right now?','bbox':[44.14,490.938,359.08,502.938]}]})
        self.assertEqual(plan['headings'][0]['level'],3)

if __name__=='__main__':unittest.main()
