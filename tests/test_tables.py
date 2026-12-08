import pathlib,sys,unittest
from unittest.mock import patch
import pdfplumber
ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'backend'))
from tables import semantic_tables, visible_crop, body_like_region
PDF=ROOT/'release/win-unpacked/data/documents/ea3c2c7d-ac37-4df5-acce-0a6c96095427/original.pdf'
@unittest.skipUnless(PDF.exists(),'Real report not available in this checkout')
class RealTableTests(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  with pdfplumber.open(PDF) as pdf:cls.tables={n:semantic_tables(pdf.pages[n-1]) for n in [2,3,12,29]}
 def test_forecasts_all_ten_columns_and_eight_currency_rows(self):
  t=self.tables[2][0]
  self.assertEqual(t['columns'],10);self.assertEqual(len(t['rows']),9)
  self.assertEqual(t['rows'][0],['(EOP)','YE 2022','YE 2023','YE 2024','1Q 25','2Q 25','3Q 25','YE 2025','YE 2026','YE 2027'])
  self.assertEqual(t['rows'][1],['EUR/USD','1.07','1.10','1.04','1.08','1.18','1.18','1.20','1.25','1.25'])
  self.assertEqual(t['rows'][4],['AUD/USD','0.68','7.00','0.00','0.62','0.00','0.66','0.68','0.71','0.72'])
  self.assertEqual(t['rows'][-1],['USD/ZAR','17.04','18.36','18.84','18.32','17.71','17.80','17.70','17.50','17.90'])
 def test_recommendations_pair_trade_with_full_rationale(self):
  t=self.tables[2][1];self.assertEqual(t['columns'],2);self.assertEqual(len(t['rows']),10)
  self.assertEqual([t['rows'][0][0],t['rows'][6][0]],['G10','EM'])
  self.assertTrue(t['rows'][8][1].endswith('EUR rally.'))
  self.assertEqual(t['rows'][9][0],'Pay 3x12 CNH points');self.assertIn('-1118pts',t['rows'][9][1]);self.assertIn('-820pts',t['rows'][9][1])
 def test_wrapped_narrative_and_all_country_rows(self):
  t=self.tables[3][0];self.assertEqual(len(t['rows']),11);self.assertEqual(t['columns'],7)
  self.assertEqual(t['rows'][0][4:6],['BofA YE 25 (bp)','Priced YE 25 (bp)'])
  self.assertEqual(t['rows'][-1][0],'Sweden');self.assertIn('terminal rate estimate of 1.5%',t['rows'][3][-1])
 def test_side_by_side_tables_and_parent_headers_are_separate(self):
  left,right=self.tables[12];self.assertEqual(left['columns'],7);self.assertEqual(right['columns'],7)
  self.assertEqual(left['rows'][0][1],'Jun-25 2025');self.assertEqual(left['rows'][0][4],'Sep-25 (exp) 2025')
  self.assertEqual(left['rows'][1][0],'Oil price (USD/barrel)');self.assertEqual(right['rows'][1][0],'Real GDP')
 def test_currency_forecasts_do_not_merge_multiple_rows_into_one_cell(self):
  self.assertEqual(len(self.tables[29][0]['rows']),17);self.assertEqual(len(self.tables[29][1]['rows']),26)
  self.assertEqual(self.tables[29][0]['rows'][1][0],'EUR-USD');self.assertEqual(self.tables[29][1]['rows'][-1][0],'USD-INR')
class GenericTableTests(unittest.TestCase):
 def make_pdf(self, groups):
  import io
  from reportlab.pdfgen import canvas
  buffer=io.BytesIO();c=canvas.Canvas(buffer,pagesize=(612,792))
  for index,(x,top,headers,rows,width) in enumerate(groups):
   c.setFont('Helvetica-Bold',9);c.drawString(x,792-top,'Table %d: Synthetic layout QA'%(index+1))
   y=top+16;cell_width=width/len(headers)
   for r,values in enumerate([headers]+rows):
    c.setFont('Helvetica-Bold' if r==0 else 'Helvetica',8)
    for col,value in enumerate(values):
     c.rect(x+col*cell_width,792-y-23,cell_width,23)
     c.drawString(x+col*cell_width+4,792-y-14,value)
    y+=23
   c.setFont('Helvetica',8);c.drawString(x,792-y-18,'Source: Synthetic test only')
  c.save();buffer.seek(0);return buffer
 def test_variable_column_counts_and_position_preserve_all_values(self):
  for count,x,top,width in [(3,40,80,480),(5,65,170,430),(8,30,60,550)]:
   with self.subTest(columns=count):
    headers=['Field']+['YE %d'%(2024+i) for i in range(count-1)]
    rows=[['Row A']+['-%.2f'%(i+.25) for i in range(count-1)],['Row B']+['%.2f'%(i+2.5) for i in range(count-1)]]
    with pdfplumber.open(self.make_pdf([(x,top,headers,rows,width)])) as pdf:
     tables=semantic_tables(pdf.pages[0])
    self.assertEqual(len(tables),1);self.assertEqual(tables[0]['rows'],[headers]+rows)
 def test_independent_side_by_side_tables_without_report_specific_ids(self):
  groups=[(35,90,['Region','Value'],[['West','-1.50'],['East','2.75']],240),
          (325,90,['Term','Value'],[['Short','3.00'],['Long','4.00']],240)]
  with pdfplumber.open(self.make_pdf(groups)) as pdf:tables=semantic_tables(pdf.pages[0])
  self.assertEqual(len(tables),2)
  for table,group in zip(tables,groups):self.assertEqual(table['rows'],[group[2]]+group[3])
 def test_visible_crop_clamps_pdf_objects_outside_page(self):
  with pdfplumber.open(self.make_pdf([(40,80,['Field','Value'],[['A','1'],['B','2']],400)])) as pdf:
   page=pdf.pages[0];crop=visible_crop(page,(30,780,450,810))
   self.assertEqual(crop.bbox,(30,780,450,792));self.assertIsNone(visible_crop(page,(30,810,450,820)))

class FigureCaptionedMatrixTests(unittest.TestCase):
 """Research notes caption tables "Fig. N:". Those were invisible to both builders."""
 def make_page(self, caption, header, rows, rules, width=480, left=40, top=120, row_height=22, image=False, bars=False):
  import io
  from reportlab.pdfgen import canvas
  buffer=io.BytesIO();c=canvas.Canvas(buffer,pagesize=(612,792))
  def y(value): return 792-value
  c.setFont('Helvetica-Bold',9);c.drawString(left,y(top),caption)
  columns=len(header);cell=width/columns
  first=top+18
  if image:
   from PIL import Image, ImageDraw
   from reportlab.lib.utils import ImageReader
   chart=Image.new('RGB',(600,300),(205,210,214));ImageDraw.Draw(chart).rectangle((40,40,560,260),fill=(120,150,180))
   c.drawImage(ImageReader(chart),left,y(first+(len(rows)+1)*row_height),width=width,height=(len(rows)+1)*row_height)
  for r,values in enumerate([header]+rows):
   row_top=first+r*row_height
   c.setFillGray(.92);c.rect(left,y(row_top+row_height),width,row_height,stroke=0,fill=1)
   c.setFillGray(.1);c.setFont('Helvetica-Bold' if r==0 else 'Helvetica',8)
   if not image:
    for col,value in enumerate(values):c.drawString(left+col*cell+4,y(row_top+15),value)
  last=first+(len(rows)+1)*row_height
  if image:
   c.setFillGray(.1);c.setFont('Helvetica',7)
   for r in range(len(rows)):
    for col in range(3):c.drawString(left+60+col*110,y(first+row_height*(r+1)+15),'%d'%(r+11+col))
  if bars:
   c.setFillGray(.35)
   for r in range(12):c.rect(left+20+r*22,y(first+80),12,20+r*4,stroke=0,fill=1)
   c.setFillGray(.1);c.setFont('Helvetica',7)
   for r in range(3):
    row_top=first+20+r*20
    for value in ('0','20','40'):c.drawString(left+2,y(row_top+10),value)
    for value in ('0','20','40'):c.drawString(left+width-18,y(row_top+10),value)
  if rules:
   for col in range(columns+1):c.line(left+col*cell,y(last),left+col*cell,y(first))
  c.setFont('Helvetica',8);c.drawString(left,y(last+14),'Source: Synthetic test only')
  c.save();buffer.seek(0);return buffer
 def test_shaded_table_with_rules_builds_a_real_table(self):
  import pdfplumber
  from layout import table_fallbacks
  pdf=self.make_page('Fig. 3: Synthetic captioned matrix',['Region','Cook','CNN'],
   [['Texas','GOP + 3-5','GOP + 5'],['Ohio','GOP + 0-2','GOP + 2'],['Utah','DEM + 1','DEM + 1']],rules=True)
  with pdfplumber.open(pdf) as doc:
   page=doc.pages[0];tables=semantic_tables(page);fallbacks=table_fallbacks(page,tables)
  self.assertEqual(len(tables),1)
  self.assertEqual(tables[0]['columns'],3)
  self.assertEqual(tables[0]['rows'][0],['Region','Cook','CNN'])
  self.assertEqual(tables[0]['rows'][1],['Texas','GOP + 3-5','GOP + 5'])
  self.assertEqual(fallbacks,[])
 def test_matrix_without_rules_keeps_the_original_image(self):
  import pdfplumber
  from layout import table_fallbacks
  pdf=self.make_page('Fig. 4: Synthetic captioned matrix',['State','Seats','Margin','Implied'],
   [['Nebraska NE','45','20.8%','47'],['South Carolina SC','46','18.1%','48'],['Kansas KS','47','16.5%','49']],rules=False)
  with pdfplumber.open(pdf) as doc:
   page=doc.pages[0];tables=semantic_tables(page);fallbacks=table_fallbacks(page,tables)
  self.assertEqual(tables,[])
  self.assertEqual(len(fallbacks),1)
  self.assertIn('Nebraska',fallbacks[0]['text'])
  self.assertLess(fallbacks[0]['bbox'][1],fallbacks[0]['bbox'][3])
 def test_vector_bar_chart_is_not_a_table(self):
  import pdfplumber
  from layout import table_fallbacks
  pdf=self.make_page('Fig. 2: Synthetic bar chart',['A','B','C'],
   [['x','1','2'],['y','3','4'],['z','5','6']],rules=False,bars=True)
  with pdfplumber.open(pdf) as doc:
   page=doc.pages[0];tables=semantic_tables(page);fallbacks=table_fallbacks(page,tables)
  self.assertEqual(tables,[])
  self.assertEqual(fallbacks,[])
 def test_chart_bitmap_is_never_a_table(self):
  import pdfplumber
  from layout import table_fallbacks
  pdf=self.make_page('Fig. 1: Synthetic chart',['A','B','C'],
   [['x','1','2'],['y','3','4'],['z','5','6']],rules=False,image=True)
  with pdfplumber.open(pdf) as doc:
   page=doc.pages[0];tables=semantic_tables(page);fallbacks=table_fallbacks(page,tables)
  self.assertEqual(tables,[])
  self.assertEqual(fallbacks,[])
class RulelessGridTests(unittest.TestCase):
 """Shaded, rule-free, uncaptioned tables: no numbered caption, no vertical rule."""
 def make_page(self, rows, columns=4, left=45, top=140, gap=120, size=8, bold_first=False, caption=None, rules=False, colours=False):
  import io
  from reportlab.pdfgen import canvas
  buffer=io.BytesIO();c=canvas.Canvas(buffer,pagesize=(612,792))
  if caption:
   c.setFont('Helvetica-Bold',9);c.drawString(left,792-top+16,caption)
  tones=[(0.9,0.4,0.4),(0.95,0.75,0.35),(0.55,0.8,0.45),(0.5,0.75,0.85),(0.85,0.6,0.8)]
  y=top
  for index,values in enumerate(rows):
   c.setFont('Helvetica-Bold' if (bold_first and index==0) else 'Helvetica',size)
   for col in range(columns):
    value=values[col] if col<len(values) else ''
    if colours:
     c.setFillColorRGB(*tones[(index+col)%len(tones)])
     c.rect(left+col*gap-2,792-y-size-6,gap-4,size+10,stroke=0,fill=1)
    else:
     c.setFillGray(.92);c.rect(left-2,792-y-size-6,columns*gap-6,size+10,stroke=0,fill=1)
    c.setFillGray(.1)
    if value:c.drawString(left+col*gap,792-y,value)
   y+=size+8
  if rules:
   for col in range(columns+1):
    c.setStrokeGray(.6);c.line(left+col*gap-4,792-(top-4),left+col*gap-4,792-y+4)
  if caption:
   c.setFont('Helvetica',8);c.drawString(left,792-y-14,'Source: Synthetic test only')
  c.save();buffer.seek(0);return buffer
 def tables(self, buffer):
  import pdfplumber
  from tables import semantic_tables
  with pdfplumber.open(buffer) as pdf:return [t for t in semantic_tables(pdf.pages[0]) if t.get('method')=='aligned-text-columns']
 def test_uncaptioned_striped_table_is_rebuilt_from_alignment(self):
  rows=[['Trade type','Currency','Trade','Pts'],
        ['RV (new)','GBP/SEK','Buy 3M risk reversal','-0.2 vol'],
        ['','EUR/CNH','Sell 3M correlation swap','-0.7 vol'],
        ['RV (closed)','USD/HUF','Buy 3M USD put','92 bps']]
  tables=self.tables(self.make_page(rows,bold_first=True))
  self.assertEqual(len(tables),1)
  self.assertEqual(tables[0]['columns'],4)
  self.assertEqual(tables[0]['rows'],[[*r] for r in rows])
  self.assertTrue(tables[0]['headerRow'])
 def test_data_rows_are_not_marked_as_a_header(self):
  rows=[['Buy 3M straddle','06 Feb 25','3.7'],['Sell 6M swap','14 Aug 24','36.0'],['Sell 2M calendar','23 Jan 25','-0.2']]
  tables=self.tables(self.make_page(rows,columns=3))
  self.assertEqual(len(tables),1)
  self.assertFalse(tables[0]['headerRow'])
 def test_numeric_axis_labels_are_never_a_table(self):
  rows=[['12','34','56'],['18','40','62'],['24','46','68']]
  self.assertEqual(self.tables(self.make_page(rows,columns=3)),[])
 def test_captioned_matrix_keeps_its_existing_policy(self):
  rows=[['State','Seats','Margin'],['Nebraska','45','20.8'],['Kansas','47','16.5'],['Ohio','46','18.1']]
  buffer=self.make_page(rows,columns=3,caption='Table 7: Synthetic state margins')
  self.assertEqual(self.tables(buffer),[])
 def test_detected_region_is_rebuilt_as_a_grid(self):
  import pdfplumber
  from tables import table_regions, table_grid
  rows=[['Trade type','Currency','Trade','Pts'],
        ['RV (new)','GBP/SEK','Buy 3M risk reversal','-0.2 vol'],
        ['','EUR/CNH','Sell 3M correlation swap','-0.7 vol'],
        ['RV (closed)','USD/HUF','Buy 3M USD put','92 bps']]
  with pdfplumber.open(self.make_page(rows,bold_first=True)) as pdf:
   page=pdf.pages[0];regions=table_regions(page)
   self.assertEqual(len(regions),1)
   grid=table_grid(page,regions[0]['bbox'])
  self.assertIsNotNone(grid)
  self.assertEqual(grid['columns'],4)
  # A row whose first cell is empty (a label spanning two rows) can be read as a
  # wrapped line of the row above; every cell's text must still be present.
  text='\n'.join('\t'.join(row) for row in grid['rows'])
  for value in ('GBP/SEK','EUR/CNH','USD/HUF','Buy 3M risk reversal','Sell 3M correlation swap','Buy 3M USD put','92 bps','-0.7 vol'):
   self.assertIn(value,text)
 def test_a_region_is_either_a_grid_or_left_as_text_never_a_picture(self):
  import pdfplumber
  from tables import table_regions, table_grid
  rows=[['State','Seats','Margin'],['Nebraska','45','20.8'],['Kansas','47','16.5']]
  with pdfplumber.open(self.make_page(rows,columns=3)) as pdf:
   page=pdf.pages[0]
   for region in table_regions(page):
    grid=table_grid(page,region['bbox'])
    self.assertTrue(grid is None or isinstance(grid.get('rows'),list))
 def test_chart_axis_labels_are_not_a_complete_table(self):
  from tables import chart_labels
  soup=[['Carr + y V + a G lu ro e wth Ri c s a k r',''],['top 1 INR BRL BRL BRL PHP JPY SGD']]
  self.assertTrue(chart_labels(soup))
  self.assertFalse(chart_labels([['Signal','Real Carry','RA Carry'],['BRL','2.00','1.83'],['ZAR','1.32','0.59']]))
 def test_heat_map_with_rules_is_rebuilt_as_a_grid(self):
  import pdfplumber
  from tables import table_regions, table_grid
  rows=[['Signal','Real Carry','RA Carry','Equity 1M','FRI MoM'],
        ['BRL','2.00','1.83','1.14','-1.69'],
        ['ZAR','1.32','0.59','0.53','-0.05'],
        ['COP','0.93','0.65','2.00','-0.59'],
        ['IDR','1.11','2.00','-1.33','-1.00']]
  buffer=self.make_page(rows,columns=5,gap=100,rules=True,colours=True,caption='Figure 22: Synthetic heat map')
  with pdfplumber.open(buffer) as pdf:
   page=pdf.pages[0];regions=table_regions(page)
   grid=table_grid(page,regions[0]['bbox']) if regions else None
  self.assertIsNotNone(grid)
  self.assertEqual(grid['columns'],5)
  self.assertIn('1.83',' '.join(' '.join(row) for row in grid['rows']))
 def test_plain_ruled_table_is_rebuilt(self):
  import pdfplumber
  from tables import table_regions, table_grid
  rows=[['Signal','Real Carry','RA Carry','Equity 1M','FRI MoM'],
        ['BRL','2.00','1.83','1.14','-1.69'],
        ['ZAR','1.32','0.59','0.53','-0.05'],
        ['COP','0.93','0.65','2.00','-0.59']]
  buffer=self.make_page(rows,columns=5,gap=100,rules=True,caption='Table 9: Synthetic plain grid')
  with pdfplumber.open(buffer) as pdf:
   page=pdf.pages[0];regions=table_regions(page)
   grid=table_grid(page,regions[0]['bbox']) if regions else None
  self.assertIsNotNone(grid)
  self.assertEqual(len(grid['rows']),4)
  self.assertEqual(grid['columns'],5)
class ChineseProseTests(unittest.TestCase):
 """A page of justified Chinese prose is one column of text, not a table."""
 def page(self):
  import io
  from reportlab.pdfgen import canvas
  from reportlab.pdfbase import pdfmetrics
  from reportlab.pdfbase.cidfonts import UnicodeCIDFont
  pdfmetrics.registerFont(UnicodeCIDFont('STSong-Light'))
  lines=['美联储缩表的边界并不是是否继续缩表，而是准备金余额降到什么水平时隔夜融资利率开始脱离目标区间。',
         '我们用一个三角框架来刻画这一约束：准备金需求曲线、逆回购余额提供的缓冲，以及期限溢价对长端的反馈。',
         '与上一次缩表不同的是，本次过程中货币市场基金仍持有相当规模的逆回购余额，使准备金下降得更慢。',
         '需要说明的是，上述测算假设财政部发行结构不变，若短期国债占比继续上升，久期压力会明显下降。',
         '在基准情景下，实际利率的高位持续时间会超过市场当前定价，这意味着黄金的持有成本仍然偏高。']
  buffer=io.BytesIO();c=canvas.Canvas(buffer,pagesize=(595,842))
  c.setFont('STSong-Light',11);y=760
  for line in lines:
   c.drawString(45,y,line);y-=20
  c.save();buffer.seek(0);return buffer
 def test_chinese_prose_is_not_detected_as_a_table(self):
  import pdfplumber
  from tables import table_regions
  with pdfplumber.open(self.page()) as pdf:
   self.assertEqual(table_regions(pdf.pages[0]),[])
if __name__=='__main__':unittest.main()

class FramedBoxTests(unittest.TestCase):
    """A framed cover box must not be cropped as a table (Barclays, 2026-10-22)."""

    @staticmethod
    def _word(text, x0, top, size=9.0):
        return {'text': text, 'x0': x0, 'x1': x0 + max(8, len(text) * size * .5), 'top': top, 'bottom': top + size, 'size': size}

    def _page(self, rows):
        words = [w for row in rows for w in row]
        class Page:
            height = 767
            def extract_words(self, **kwargs): return words
        return Page()

    def test_a_cover_box_with_sentences_is_body(self):
        long_line = 'We see a low likelihood for a sharp drop in the USDCNY fixing, barring a DXY collapse.'
        rows = [[self._word(long_line, 27, 100 + i * 12)] for i in range(6)]
        rows += [[self._word('Lemon Zhang', 27, 300), self._word('+65 6308 5137', 200, 300), self._word('lemon@barclays.com', 330, 300)]]
        with patch('tables.visible_crop', return_value=self._page(rows)):
            self.assertTrue(body_like_region(self._page(rows), [27, 74, 423, 629]))

    def test_a_trade_blotter_is_still_a_table(self):
        cells = ['Buy 3M USD/JPY', '05 Sep 25', '1.00 / 1.0250', '8 bps', '12.4%']
        rows = [[self._word(cell, 45 + i * 70, 120 + j * 12) for i, cell in enumerate(cells)] for j in range(8)]
        with patch('tables.visible_crop', return_value=self._page(rows)):
            self.assertFalse(body_like_region(self._page(rows), [45, 110, 400, 240]))

    def test_one_long_line_is_not_enough(self):
        rows = [[self._word('A short cover line that is not prose at all.', 27, 100)]]
        with patch('tables.visible_crop', return_value=self._page(rows)):
            self.assertFalse(body_like_region(self._page(rows), [27, 74, 423, 200]))

    def test_a_shallow_region_is_never_prose(self):
        rows = [[self._word('We see a low likelihood for a sharp drop in the fixing, barring a collapse.', 27, 100)] for _ in range(3)]
        with patch('tables.visible_crop', return_value=self._page(rows)):
            self.assertFalse(body_like_region(self._page(rows), [27, 100, 423, 130]))
