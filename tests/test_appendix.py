import contextlib
import io
import json
import pathlib
import sys
import unittest
from unittest.mock import patch

ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'backend'))
import appendix
from preflight import inspect_document
from worker import import_pdf


def unit(text,y,x=30,width=500,size=8):
    return dict(id=f'{x}-{y}',text=text,bbox=[x,y,x+width,y+size],font={'size':size},content=[{'type':'text','text':text}])


def page(number,units):
    return dict(page=number,width=600,height=800,units=units,fingerprint=str(number),image=f'assets/page-{number:04d}.png')


class AppendixTests(unittest.TestCase):
    def test_mixed_page_continuation_and_research_resume(self):
        pages=[page(1,[unit('Our forecast is 12% growth.',100),unit('Disclosure Appendix',400,size=16),unit('Reg AC',430),unit('We hereby certify our personal views.',450)]),
               page(2,[unit('The conditions also apply to every recipient.',100)]),
               page(3,[unit('Appendix: methodology',100,size=18),unit('Our sample contains 3000 respondents.',140)])]
        result=appendix.apply(pages)
        self.assertEqual([len(p['units']) for p in result],[1,0,2])
        self.assertTrue(result[1]['localExcludedPage'])
        self.assertEqual(result[0]['units'][0]['text'],'Our forecast is 12% growth.')
        self.assertEqual([len(p['units']) for p in appendix.apply(pages,{'ignoreFootnotes':False})],[4,1,2])

    def test_bare_appendix_mentions_and_table_are_not_disclosures(self):
        for text in ['Appendix 1','We discuss the Disclosure Appendix in our analysis.','Important disclosures explain reporting transparency.','数据附录']:
            p=page(1,[unit(text,100),unit('Our forecast is 12%.',150)])
            self.assertFalse(appendix.apply([p])[0]['localExcluded'])
        pages=[page(1,[unit('Important Disclosures',100),unit('This report is confidential.',120)]),
               page(2,[unit('Table 1: Survey observations',100),unit('Source: survey. Units: percent.',300)])]
        self.assertEqual(len(appendix.apply(pages)[1]['units']),2)

    def test_appendix_number_requires_certification_and_continues_through_legal_headings(self):
        pages=[page(1,[unit('Appendix 1',100,size=18),unit('Analyst Certification',140),unit('Important Disclosures',200)]),
               page(2,[unit('Additional Information',100,size=18),unit('Terms applicable to recipients.',140)]),
               page(3,[unit('Global product; distributing entities',100,size=18),unit('Publication details continue.',140)])]
        self.assertTrue(all(p['localExcludedPage'] for p in appendix.apply(pages)))

    def test_side_by_side_body_survives_and_body_can_resume(self):
        p=page(1,[unit('Analysis remains at 12%.',100,width=230),unit('Final body sentence.',150,width=230),
                  unit('Disclosure Appendix',100,x=330,width=240,size=14),unit('Publication conditions.',150,x=330,width=240)])
        r=appendix.apply([p])[0]
        self.assertEqual([u['text'] for u in r['units']],['Analysis remains at 12%.','Final body sentence.'])
        p=page(1,[unit('Disclosure Appendix',100,width=230),unit('Conditions apply.',150,width=230),
                  unit('Economic outlook',100,x=330,width=240,size=18),unit('Our forecast is 12%.',150,x=330,width=240)])
        self.assertIn('Our forecast is 12%.',[u['text'] for u in appendix.apply([p])[0]['units']])
        p=page(1,[unit('Disclosure Appendix',100,width=230),unit('Conditions apply.',150,width=230),
                  unit('Our forecast is 12%.',100,x=330,width=240),unit('Consumption is growing.',150,x=330,width=240)])
        self.assertEqual(len(appendix.apply([p])[0]['units']),2)

    def test_hyphenated_appendix_label_and_larger_boilerplate_continue(self):
        # Real case: "Appendix A-1" (hyphen) and an Indian-market paragraph set
        # at 10pt inside the disclosure section. The sentence is split across
        # two lines; only the second half lacks a legal keyword.
        pages=[page(1,[unit('Economic outlook improves.',100,size=10),
                      unit('Appendix A-1',140,size=18),
                      unit('This report has been produced by Nomura Securities International, Inc. (NSI), US.',170,width=460),
                      unit('Analyst Certification',200,size=12),
                      unit('We hereby certify our personal views about the subject securities of any issuer.',220,width=460),
                      unit('Investment in securities markets is subject to market risks. Read all the related documents carefully before',250,size=10,width=470),
                      unit('investing. (ii) Registration granted by SEBI, and certification from NISM in no way guarantees',270,width=470),
                      unit('Publication conditions apply to all recipients of this document.',300,width=470)]),
               page(2,[unit('The intellectual property rights in the index belong to the publisher.',100,width=460)]),
               page(3,[unit('Investors should consider this document as only a single factor.',100,width=460)])]
        result=appendix.apply(pages)
        self.assertEqual([len(p['units']) for p in result],[1,0,0])
        self.assertTrue(all(p['localExcludedPage'] for p in result[1:]))

    def test_research_appendix_still_returns_to_content(self):
        pages=[page(1,[unit('Appendix A-1',100,size=18),unit('Analyst Certification',140),unit('We certify these views.',160)]),
               page(2,[unit('Appendix A-2: Methodology',100,size=16),unit('The sample contains 3000 consumers.',140)])]
        result=appendix.apply(pages)
        self.assertTrue(result[0]['localExcludedPage'])
        self.assertEqual([u['text'] for u in result[1]['units']],['Appendix A-2: Methodology','The sample contains 3000 consumers.'])

    def test_chinese_heading_and_scanned_gap(self):
        pages=[page(1,[unit('披露附录',100),unit('本报告仅供参考。',120)]),page(2,[]),page(3,[unit('A new independent article.',100)])]
        r=appendix.apply(pages)
        self.assertTrue(r[0]['localExcludedPage']);self.assertEqual(len(r[2]['units']),1)

    def test_real_extraction_excludes_before_review_and_masks_only_model_image(self):
        from reportlab.pdfgen.canvas import Canvas
        from PIL import Image
        folder=ROOT/'tmp/tests/appendix';folder.mkdir(parents=True,exist_ok=True)
        source=folder/'fixture.pdf'
        c=Canvas(str(source),pagesize=(600,800))
        def line(t,y,size=10):
            c.setFont('Helvetica',size);c.drawString(30,800-y-size,t)
        line('Our forecast is 12% growth.',100)
        line('Source: survey. Units: percent.',130)
        line('Disclosure Appendix',400,16);line('Analyst Certification',430);line('Our personal views are certified.',450)
        c.showPage();line('Additional Information',100);line('These conditions apply to all recipients.',130)
        c.showPage();line('Appendix: methodology',100,18);line('The sample contains 3000 consumers.',140)
        c.save()
        info=inspect_document(dict(source=str(source),output=str(folder)),0,lambda *a:None)
        self.assertTrue(info['pages'][1]['localExcludedPage'])
        self.assertTrue(info['pages'][0]['image'].endswith('-body.png'))
        prompt_text=' '.join(u['text'] for p in info['pages'] for u in p['units'])
        self.assertNotIn('Certification',prompt_text);self.assertIn('3000',prompt_text)
        with Image.open(folder/'assets/page-0001.png') as original,Image.open(folder/info['pages'][0]['image']) as masked:
            self.assertEqual(original.crop((0,0,1200,600)).tobytes(),masked.crop((0,0,1200,600)).tobytes())
            for box in info['pages'][0]['excludedRegions']:
                x0,y0,x1,y1=box
                crop=masked.crop((int(x0*2),int(y0*2),int(x1*2+1),int(y1*2+1))).convert('RGB')
                self.assertEqual(crop.getextrema(),((255,255),(255,255),(255,255)))
        with contextlib.redirect_stdout(io.StringIO()):
            result=import_pdf(dict(source=str(source),output=str(folder)),0)
        self.assertNotIn('Certification',result['html']);self.assertNotIn('conditions apply',json.dumps(result['sourceLedger']))
        self.assertIn('3000 consumers',result['html']);self.assertIn('12%',result['html'])
        self.assertIn('Certification',json.dumps(result['auxiliary']))
        self.assertEqual(result['readingAudit']['appendixExcludedPages'],[2])
        self.assertEqual(result['sourceLedger'][1]['units'],[])
        self.assertEqual(result['sourceLedger'][1]['risks'],[])
        # A checked plan uses original stable line IDs after local exclusions.
        plans=[]
        for p in info['pages']:
            if not p['units']:continue
            plans.append(dict(page=p['page'],status='accepted',fingerprint=p['fingerprint'],regions=[dict(ids=[u['id']],role='body',bbox=u['bbox'],level=0) for u in p['units']]))
        with contextlib.redirect_stdout(io.StringIO()),patch('reading.lines_for',side_effect=AssertionError('accepted/excluded pages must skip layout')):
            checked=import_pdf(dict(source=str(source),output=str(folder),preflight={'pages':plans}),0)
        self.assertNotIn('Certification',checked['html']);self.assertIn('3000',checked['html'])


if __name__=='__main__':unittest.main()
