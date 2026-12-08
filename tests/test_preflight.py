import json
import pathlib
import sys
import unittest
from unittest.mock import patch

ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'backend'))
from preflight import inspect_document,execute,inspect_page,column_count
from worker import import_pdf

class PreflightTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from reportlab.pdfgen.canvas import Canvas
        cls.folder=ROOT/'tmp/tests/preflight';cls.folder.mkdir(parents=True,exist_ok=True)
        cls.source=cls.folder/'fixture.pdf'
        c=Canvas(str(cls.source),pagesize=(600,800))
        def line(t,x,y):
            c.setFont('Helvetica',10);c.drawString(x,800-y-10,t)
        line('Consumer outlook',30,40)
        line('Growth is 12% this year.',30,100);line('Our analysis continues here.',30,114)
        line('Right column begins.',330,100);line('Right column ends.',330,114)
        line('Jane Economist',330,40);line('jane@example.com',330,54)
        c.showPage();line('Copyright. All rights reserved.',30,100);line('This report is confidential.',30,114)
        c.showPage();line('Appendix: methodology',30,40);line('The sample contains 3000 consumers.',30,100)
        c.save()
        cls.inspection=inspect_document(dict(source=str(cls.source),output=str(cls.folder)),0,lambda *a:None)
        plans=[]
        for p in cls.inspection['pages']:
            regions=[]
            ordered=sorted(p['units'],key=lambda u:(u['bbox'][0]>300,u['bbox'][1]))
            for u in ordered:
                role='legal' if p['page']==2 else 'author' if '@' in u['text'] or 'Jane' in u['text'] else 'heading' if 'outlook' in u['text'] or 'Appendix' in u['text'] else 'body'
                regions.append(dict(ids=[u['id']],role=role,bbox=u['bbox'],level=2 if role=='heading' else 0))
            plans.append(dict(page=p['page'],status='accepted',fingerprint=p['fingerprint'],section='Fixture',regions=regions))
        cls.plan=dict(pages=plans)
        (cls.folder/'inspection.json').write_text(json.dumps(cls.inspection),encoding='utf-8')
        (cls.folder/'plan.json').write_text(json.dumps(cls.plan),encoding='utf-8')

    def test_inspection_is_lossless_and_cache_stable(self):
        a=inspect_document(dict(source=str(self.source),output=str(self.folder)),0,lambda *a:None)
        self.assertEqual(a,self.inspection)
        values=' '.join(u['text'] for p in a['pages'] for u in p['units'])
        for value in ['12%','jane@example.com','Copyright','3000 consumers']:self.assertIn(value,values)

    def test_execute_skips_heavy_processing_and_excluded_evidence(self):
        # If heavy layout/table routines run on preflight-approved pages this fails.
        with patch('reading.table_regions',side_effect=AssertionError('table scan must be skipped')),patch('reading.lines_for',side_effect=AssertionError('layout scan must be skipped')):
            result=import_pdf(dict(source=str(self.source),output=str(self.folder/'converted'),preflight=self.plan),0)
        self.assertNotIn('jane@example.com',result['html']);self.assertNotIn('Copyright',result['html'])
        self.assertIn('3000 consumers',result['html']);self.assertIn('Growth is 12%',result['html'])
        self.assertLess(result['html'].index('Our analysis continues'),result['html'].index('Right column begins'))
        self.assertEqual(result['readingAudit']['bodyPages'],[1,3]);self.assertEqual(result['stats']['ocrPages'],0)
        self.assertTrue(all(p['preflightAccepted'] for p in result['sourceLedger']))
        self.assertNotIn('jane@example.com',json.dumps(result['sourceLedger']))
        self.assertNotIn('Copyright',json.dumps(result['sourceLedger']))
        self.assertIn('jane@example.com',json.dumps(result['auxiliary']))

    def test_stale_plan_is_rejected(self):
        import pdfplumber
        with pdfplumber.open(self.source) as pdf:
            with self.assertRaisesRegex(ValueError,'源页已改变'):
                execute(pdf.pages[0],1,{**self.plan['pages'][0],'fingerprint':'stale'},lambda *a:None)

    def test_column_hint_reads_the_ledger(self):
        # Two columns of equal-length prose: the vote has enough rows to anchor.
        two=[]
        for i in range(8):
            y=100+i*12
            two.append(dict(text='Left column line with enough words',x0=30,x1=170,top=y,bottom=y+10,size=10))
            two.append(dict(text='Right column line with enough words',x0=310,x1=450,top=y,bottom=y+10,size=10))
        self.assertEqual(column_count(600,two),2)
        # Full-width prose must not be reported as two columns.
        single=[dict(text='A single full width line of running prose here',x0=30,x1=560,top=100+i*12,bottom=110+i*12,size=10) for i in range(8)]
        self.assertEqual(column_count(600,single),1)
        # A page with too few rows carries no evidence either way.
        self.assertEqual(column_count(600,two[:2]),1)

    def test_accepted_page_keeps_its_column_hint(self):
        # Writing 1 unconditionally erased the only record that a page was
        # two-column, so every later check saw single-column prose.
        import pdfplumber
        with pdfplumber.open(self.source) as pdf:
            source=inspect_page(pdf.pages[0],1)
            source['columns']=2
            _,blocks,_,_=execute(pdf.pages[0],1,self.plan['pages'][0],lambda *a:None,source)
        texts=[b for b in blocks if b['kind']=='text']
        self.assertTrue(texts)
        self.assertTrue(all(b['columns']==2 for b in texts))

    def test_inspection_exposes_the_column_hint(self):
        self.assertTrue(all('columns' in p for p in self.inspection['pages']))
        self.assertTrue(all(p['columns'] in (1,2) for p in self.inspection['pages']))

if __name__=='__main__':unittest.main()
