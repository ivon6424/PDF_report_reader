"""Mixed research/author pages and narrow two-column layouts, independent of publishers."""
import json
import pathlib
import sys
import unittest

ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'backend'))
from reading import document_profile
from layout import split_columns, paragraph_groups
from ancillary import digital_regions, is_phone


class MixedLayoutTests(unittest.TestCase):
    def test_offset_baselines_use_column_starts_not_short_line_midpoints(self):
        rows=[]
        for i in range(12):
            for x,edge,top,label in [(45,294-i%3*10,120+i*12,'Left analysis sentence'),(318,565,124+i*12,'Right analysis sentence')]:
                rows.append({'top':top,'words':[dict(text=label,x0=x,x1=edge,top=top,bottom=top+10,size=10)]})
        groups,gutter=split_columns(rows,612,10)
        self.assertTrue(294<gutter<318,gutter)
        filtered=[r for r in rows if r['words'][0]['x0']==45]
        groups,fixed=split_columns(filtered,612,10,gutter=gutter,infer=False)
        self.assertEqual(fixed,gutter)
        self.assertTrue(all(g[-1]['x1']<gutter for g in groups))

    def test_column_heading_is_not_an_unfinished_sentence_continuation(self):
        item=dict(ids=[],page=1,text='Next two weeks: policy events',content='Next two weeks: policy events',x0=318,x1=565,top=500,bottom=526,size=12,bold=True)
        self.assertEqual(paragraph_groups([item],10)[0]['tag'],'heading')

    def test_paired_figures_establish_sparse_column_region(self):
        words=[dict(text=t,x0=a,x1=b,size=9,top=100,bottom=109) for t,a,b in [('Figure',45,75),('1: First chart',78,280),('Figure',307,337),('2: Second chart',340,550)]]
        groups,gutter=split_columns([{'words':words}],600,9)
        self.assertTrue(280<gutter<307)
        self.assertEqual(len(groups),2)

    def test_figure_caption_wrap_does_not_consume_units_or_turn_axes_into_table(self):
        from reportlab.pdfgen.canvas import Canvas
        from worker import import_pdf
        source=self.folder/'caption-and-grid.pdf';c=Canvas(str(source),pagesize=(600,800))
        c.setFont('Helvetica-Bold',9)
        c.drawString(45,740,'Figure 1: Survey responses and')
        c.drawString(45,729,'their changes over time')
        c.setFont('Helvetica',9);c.drawString(45,716,'Percentage of survey respondents')
        for x in [60,150,240]:c.line(x,580,x,690)
        for y in [580,635,690]:c.line(60,y,240,y)
        for x,y,value in [(70,610,'10'),(160,610,'20'),(70,655,'30'),(160,655,'40')]:c.drawString(x,y,value)
        c.setFont('Helvetica',7);c.drawString(45,560,'Source: Original survey data')
        c.save()
        r=import_pdf({'source':str(source),'output':str(self.folder/'caption-output')},1)
        figures=[b for b in r['blocks'] if b['kind']=='figure']
        self.assertEqual(len(figures),1)
        self.assertLess(figures[0]['bbox'][1],80,'unit line must stay in the figure')
        self.assertFalse(any(b['kind']=='table' for b in r['blocks']),'axis grid is not a data table')

    @classmethod
    def setUpClass(cls):
        from reportlab.pdfgen.canvas import Canvas
        import pdfplumber
        cls.folder=ROOT/'tmp/tests/mixed-layout';cls.folder.mkdir(parents=True,exist_ok=True)
        source=cls.folder/'mixed.pdf';c=Canvas(str(source),pagesize=(600,800))
        def line(value,top,x=40,size=9):
            c.setFont('Helvetica',size);c.drawString(x,800-top-size,value)
        for number in range(3):
            line('Research and household consumption',70,size=18)
            for i in range(4):
                y=170+i*85
                for j,value in enumerate([f'Person {i+1}', 'Senior Economist',f'person{i}@example.org','(44-20)7134-0101']):
                    # Right-aligned panels are common on covers.
                    c.setFont('Helvetica',8);c.drawRightString(570,800-y-j*12-8,value)
            if number!=1:
                for i in range(15):
                    line('The survey found that income growth slowed while households increased savings.',170+i*14)
            else:
                line('Trading ideas carry significant risk and are not suitable for all investors.',570,size=8)
                line('Investors should have experience and financial resources to absorb losses.',582,size=8)
            c.showPage()
        c.save();cls.pdf=pdfplumber.open(source);cls.plan=document_profile(cls.pdf.pages)

    @classmethod
    def tearDownClass(cls):cls.pdf.close()

    def test_body_prevents_staff_page_deletion_on_cover_and_middle_page(self):
        self.assertEqual([p['role'] for p in self.plan],['article','staff-directory','article'])
        for index in (0,2):
            removed=' '.join(r['text'] for r in self.plan[index]['regions'])
            self.assertIn('Person 1',removed)
            self.assertNotIn('households increased savings',removed)

    def test_parenthesized_phone_and_axis(self):
        self.assertTrue(is_phone('(44-20)7134-0101'))
        self.assertFalse(is_phone('2020 2021 2022 2023'))
        self.assertFalse(is_phone('2022 2021 2020 2019 2018 2017 2008-2024'))
        self.assertFalse(is_phone('29 70 -7 6 -24 -13 -18 25 55 -182'))

    def test_narrow_column_gutter_is_shared_by_cleaning_and_extraction(self):
        rows=[]
        for i in range(6):
            rows.append({'words':[dict(text='Necessary analytical body here',x0=45,x1=294,top=150+i*12,bottom=160+i*12),
                                  dict(text='Author contact panel here',x0=312,x1=560,top=150+i*12,bottom=160+i*12)]})
        groups,gutter=split_columns(rows,600,10)
        self.assertTrue(294<gutter<312)
        self.assertEqual(len(groups),12)
        self.assertTrue(all(len(g)==1 for g in groups))
        single=[{'words':[dict(text='A continuous normal sentence',x0=45,x1=290,top=i*12),dict(text='continues without a gutter',x0=293,x1=550,top=i*12)]} for i in range(6)]
        parts,gutter=split_columns(single,600,10)
        self.assertIsNone(gutter);self.assertEqual(len(parts),6)

    def test_columns_cannot_merge_into_a_contact_deletion(self):
        from reportlab.pdfgen.canvas import Canvas
        import pdfplumber
        source=self.folder/'narrow-contact.pdf';c=Canvas(str(source),pagesize=(600,800))
        for i in range(8):
            c.setFont('Helvetica',9)
            c.drawString(40,630-i*13,'Necessary body explains growth expectations and household savings.')
            c.drawString(333,630-i*13,f'person{i}@example.org')
        c.save()
        with pdfplumber.open(source) as pdf:
            regions=digital_regions(pdf.pages[0])
        self.assertTrue(regions)
        self.assertFalse(any('Necessary body' in r['text'] for r in regions))

    def test_tall_bullet_wraps_with_prose_and_stops_at_column(self):
        def row(text,top,bottom,column):return dict(ids=[],page=1,text=text,content=text,x0=40,x1=294,top=top,bottom=bottom,size=10,bold=True,column=column,band=0)
        groups=paragraph_groups([row('• A summary item begins',100,114,0),row('and continues here.',112,122,0),row('Right column starts here.',100,110,1)],10)
        self.assertEqual(len(groups),2)
        self.assertIn('continues here',groups[0]['text'])

    def test_worker_full_width_tail_then_columns_and_invisible_link_text(self):
        from reportlab.pdfgen.canvas import Canvas
        from worker import import_pdf
        source=self.folder/'reading-order.pdf';c=Canvas(str(source),pagesize=(600,800))
        def line(value,x,top,size=10):
            c.setFont('Helvetica',size);c.drawString(x,800-top-size,value)
        line('A wide introduction explains the survey findings and their implications for household spending.',40,120)
        line('This is its short final line.',40,132)
        for i in range(6):
            line(f'Left column analysis has observation {i}.',40,200+i*12)
            line(f'Right column analysis has finding {i}.',310,200+i*12)
        line('hiddenlinkgarbage',45,205,.1)
        line('Source: Data series uses constant prices.',40,340,4.5)
        c.save()
        r=import_pdf({'source':str(source),'output':str(self.folder/'order-output')},1)
        blocks=[b for b in r['blocks'] if b['kind']=='text'];values=[b['text'] for b in blocks]
        self.assertIn('short final line',values[0])
        left=next(i for i,v in enumerate(values) if v.startswith('Left column'))
        right=next(i for i,v in enumerate(values) if v.startswith('Right column'))
        self.assertLess(left,right);self.assertNotIn('Right column',values[left])
        self.assertNotIn('hiddenlinkgarbage',' '.join(values))
        self.assertIn('constant prices',' '.join(values))
        self.assertTrue(any(a['kind']=='nonprinting-text' for a in r['auxiliary']))


if __name__=='__main__':unittest.main()
