import sys,pathlib,unittest
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[1]/'backend'))
from visual import evidence

class EvidenceTests(unittest.TestCase):
    def test_small_font_contact_sidebar_cannot_consume_adjacent_prose(self):
        from layout import publication_fragments
        from ancillary import classify_lines
        words=[dict(text=t,x0=x,x1=end,top=100,bottom=100+size,size=size) for t,x,end,size in [('Growth remains strong',100,405,10),('analyst@example.com',425,545,7)]]
        groups=publication_fragments([words])
        self.assertEqual(len(groups),2)
        rows=[dict(text=' '.join(w['text'] for w in g),x0=g[0]['x0'],x1=g[-1]['x1'],top=100,bottom=max(w['bottom'] for w in g),size=g[0]['size']) for g in groups]
        regions=classify_lines(rows,612,792,10)
        self.assertEqual(len(regions),1)
        self.assertEqual(regions[0]['bbox'][0],425)
        self.assertNotIn('Growth',regions[0]['text'])
    def test_vector_padding_cannot_cut_off_body_sentences(self):
        from layout import cuts_prose
        class Page:
            width=600
            def extract_words(self,**kwargs):
                return [dict(text='analysis',x0=200+i*32,x1=229+i*32,top=y,bottom=y+10,size=10) for y in (100,114,128) for i in range(11)]
        self.assertTrue(cuts_prose(Page(),[490,80,600,200],10))
        self.assertFalse(cuts_prose(Page(),[30,300,290,500],10))
    def test_unfiltered_words_and_immutable_asset_coverage(self):
        words=[dict(text=t,x0=x,x1=x+80,top=y,bottom=y+10,size=10,fontname='Arial') for t,x,y in [('Left analysis',30,100),('Right analysis',330,100),('Author',330,30),('12%',350,220)]]
        blocks=[dict(id='chart',kind='figure',page=1,bbox=[320,200,580,300])]
        node={'type':'image','attrs':{'blockId':'chart','src':'assets/chart.png'}}
        page=dict(number=1,width=600,height=800,image='assets/page-0001.png')
        e=evidence(page,words,blocks,[],[node],[])
        self.assertEqual(len(e['words']),4)
        self.assertEqual(len(e['units']),4)
        self.assertEqual(len({i for u in e['units'] for i in u['wordIds']}),4)
        self.assertEqual(e['units'][-1]['node'],node)
        self.assertNotIn('word-coverage',e['risks'])
        self.assertIn('Author',[u.get('text') for u in e['units']])
    def test_empty_scanned_page_is_not_claimed_verified(self):
        e=evidence(dict(number=2,width=600,height=800,image='assets/page-0002.png'),[],[],[],[],[])
        self.assertIn('no-text-layer',e['risks'])

if __name__=='__main__':unittest.main()
