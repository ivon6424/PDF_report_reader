import json
import pathlib
import sys
import unittest

ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'backend'))
from reading import document_profile, rich_content
from ancillary import classify_lines
from layout import caption_figures, paragraph_groups


class ReadingModelTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from reportlab.pdfgen.canvas import Canvas
        from PIL import Image,ImageDraw
        cls.folder=ROOT/'tmp/tests/reading-model';cls.folder.mkdir(parents=True,exist_ok=True)
        logo=Image.new('RGB',(80,80),'navy');ImageDraw.Draw(logo).rectangle((20,20,60,60),fill='white');logo.save(cls.folder/'brand.png')
        cls.source=cls.folder/'model.pdf';c=Canvas(str(cls.source),pagesize=(600,800))
        def line(value,top,size=10,x=45):
            c.setFont('Helvetica',size);c.drawString(x,800-top-size,value)
        def header():
            line('Example Research',20,10);line('11 October 2026',36,8);c.drawImage(str(cls.folder/'brand.png'),520,735,width=40,height=40)
        header();c.drawImage(str(cls.folder/'brand.png'),35,630,width=510,height=70)
        line('An analytical report',110,24);line('Independent evidence across markets',141,24)
        line('Our analysis considers several market conditions and includes essential observations for readers.',195)
        line('The discussion continues with complete sentences and dates such as 2026-10-11 in the main text.',208)
        line('Jane Example',192,8,455);line('Macro Strategist',204,8,455);line('+44 20 5555 0101',216,8,455)
        line('Figure 1: Market observations',275,10);c.line(60,380,350,380);c.line(60,380,60,485);c.line(60,420,350,480)
        line('2020 2021 2022 2023 2024',424,8);line('Source: Example data. Units: percent.',446,8)
        line('Necessary body continues near the bottom with a 12% change in the series.',675)
        line('IMPORTANT RESEARCH DISCLOSURES ARE INCLUDED IN THE APPENDIX.',730)
        line('Further publication details appear there.',743)
        c.showPage();header();line('Important Disclosures',90,20)
        for i,value in enumerate(['This report is not investment advice.','All rights reserved. Copyright Example Research.',
                                  'Analyst certification and conflicts of interest.','This report is for professional investors only.']):line(value,140+i*18)
        c.showPage();header()
        for i,value in enumerate(['All opinions are subject to change without notice.',
                                  'No obligation is assumed to update information.',
                                  'The statements above apply to recipients in all jurisdictions.']):line(value,100+i*18)
        c.showPage();header();line('Appendix: methodology',95,20)
        line('The sample contains data from 2020 to 2025. The methodology uses weighted observations.',145)
        line('This research appendix explains the measurements in the chart with complete source data.',159)
        line('Note: Series are seasonally adjusted; shaded regions indicate recessions.',742,8)
        c.save()
        import pdfplumber
        cls.pdf=pdfplumber.open(cls.source);cls.plan=document_profile(cls.pdf.pages)

    @classmethod
    def tearDownClass(cls):cls.pdf.close()

    def test_document_roles_and_legal_continuation(self):
        self.assertEqual([p['role'] for p in self.plan],['article','legal-section','legal-section','article'])
        self.assertTrue(self.plan[0]['titleBoxes'])
        region_text=' '.join(r['text'] for r in self.plan[0]['regions'])
        self.assertIn('Jane Example',region_text)
        self.assertIn('Further publication details',region_text)
        self.assertNotIn('Necessary body',region_text)
        self.assertNotIn('An analytical report',region_text)
        decoration=[r for r in self.plan[0]['regions'] if r['kind']=='publisher-decoration']
        self.assertTrue(decoration)
        self.assertTrue(all(r['imageOnly'] for r in decoration))

    def test_figures_are_identified_before_furniture(self):
        self.assertEqual(len(self.plan[0]['charts']),1)
        extras=' '.join(r['text'] for r in self.plan[0]['regions'])
        self.assertNotIn('2020 2021 2022',extras)
        self.assertNotIn('Source:',extras)
        self.assertIn('publisher-logo',[r['kind'] for r in self.plan[0]['regions']])
        self.assertNotIn('seasonally adjusted',' '.join(r['text'] for r in self.plan[3]['regions']))

    def test_contact_rules_cannot_remove_a_chart_axis(self):
        row=dict(text='1969 1979 1989 1999 2009 2019',x0=40,x1=300,top=720,bottom=728,size=8)
        self.assertEqual(classify_lines([row],600,800,10),[])

    def test_hanging_lists_and_wrapped_headings(self):
        def line(value,x,top,size=10):return dict(ids=[],page=1,text=value,content=value,x0=x,x1=350,top=top,bottom=top+size,size=size,bold=False)
        groups=paragraph_groups([line('1. First list item begins',60,100),line('and continues here.',78,112),line('2. A new item.',60,128)],10)
        self.assertEqual(len(groups),2)
        self.assertIn('continues here.',groups[0]['text'])
        title=paragraph_groups([line('A longer question which wraps',45,100,14),line('onto a second printed line?',45,118,14)],10)
        self.assertEqual(title[0]['tag'],'heading')

    def test_rich_content_keeps_inline_marks_and_table_structure(self):
        doc=rich_content('<h1 data-page="1" data-reading-role="title">Title</h1><p><strong>12%</strong> growth.</p><table data-page="1"><tr><th><p>Year</p></th><th><p>Value</p></th></tr><tr><td><p>2025</p></td><td><p>12%</p></td></tr></table><img data-page="1" src="assets/chart.png" alt="Chart"/>')
        self.assertEqual([n['type'] for n in doc['content']],['heading','paragraph','table','image'])
        self.assertEqual(doc['content'][1]['content'][0]['marks'],[{'type':'bold'}])
        self.assertEqual(len(doc['content'][2]['content']),2)
        self.assertEqual(doc['content'][0]['attrs']['readingRole'],'title')


if __name__=='__main__':unittest.main()
