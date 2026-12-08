"""Local real-report checks; run extraction, or --cached to verify saved output.

JPM fixture: tmp/v043/jpm/original.pdf (user-supplied, not committed).
The required prose rectangles below are selected from the original page images,
independently of the cleaning classifier and its output.
"""
import collections
import json
import pathlib
import re
import sys

ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'backend'))
from worker import import_pdf
import pdfplumber

def text(n):return n.get('text','')+''.join(text(c) for c in n.get('content',[]))
def tokens(value):return collections.Counter(re.findall(r'[A-Za-z]+|\d+(?:\.\d+)?',value.lower()))
fixtures={
 'ubs':(ROOT/'release/win-unpacked/data/documents/57a62c97-a615-4892-b41b-d8d2774bbaa8/original.pdf',
        {1:[(40,180,380,637)]}),
 'jpm':(ROOT/'tmp/v043/jpm/original.pdf',
        {1:[(80,163,417,457)],2:[(40,158,298,473),(40,510,298,738),(314,546,570,738)],
         3:[(40,115,298,134),(40,580,298,739),(314,115,570,216)]})
}
evidence=[]
for name,(source,ranges) in fixtures.items():
    folder=ROOT/'tmp/v044'/name
    result=json.loads((folder/'conversion.json').read_text('utf-8')) if '--cached' in sys.argv else import_pdf({'source':str(source),'output':str(folder)},1)
    (folder/'conversion.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),'utf-8')
    body=' '.join(text(n) for n in result['readingContent']['content'])
    (folder/'reading.txt').write_text('\n\n'.join(text(n) if n['type']!='image' else '[CHART]' for n in result['readingContent']['content']),'utf-8')
    required=collections.Counter()
    with pdfplumber.open(source) as pdf:
        for number,boxes in ranges.items():
            page=pdf.pages[number-1].dedupe_chars(tolerance=.5,extra_attrs=('fontname','size'))
            words=page.extract_words(extra_attrs=['size'],x_tolerance=2,y_tolerance=3)
            page_required=collections.Counter()
            for box in boxes:
                selected=[w['text'] for w in words if w['size']>=2 and box[0]<=w['x0'] and w['x1']<=box[2] and box[1]<=w['top']<=box[3]]
                page_required.update(tokens(' '.join(selected)))
            page_body=' '.join(b.get('text','') for b in result['blocks'] if b['page']==number and b['kind']=='text')
            assert not page_required-tokens(page_body),(name,number,'Missing page prose',page_required-tokens(page_body))
            required.update(page_required)
    missing=required-tokens(body)
    assert not missing,(name,'Missing required prose',missing)
    if name=='ubs':
        assert result['readingAudit']['bodyPages']==list(range(1,9))
        assert all(n not in body for n in ('Ning Zhang','Jennifer Zhong','Grace Wang','Tao Wang','@ubs.com'))
        assert result['stats']['tables']==1 and result['stats']['figures']==18
        assert not any(b['page']==5 and b['kind']=='table' for b in result['blocks']), 'chart axes mistaken for table'
        assert len([b for b in result['blocks'] if b['page']==5 and b['kind']=='figure'])==4
        markers=['China consumer survey shows slower income growth','12M outlook: subdued income',
                 'More policy support was received','We expect consumption growth to slow in Q4']
    else:
        assert len(result['pages'])==52
        assert result['readingAudit']['bodyPages']==list(range(1,46))
        assert 'US growthasbenilx' not in body
        assert '@jpmorgan.com' not in body
        assert not any(b['page']==1 and b['kind']=='figure' and b['bbox'][0]<60 for b in result['blocks'])
        # P2 left body must finish before right charts/body; P3 continues first
        # in the left column, then resumes in the right before its two charts.
        markers=['Damp squib','The much-awaited payrolls release has felt like a damp squib for FX participants despite a soft outcome ,',
                 'Figure 2: US growth has been resilient','Figure 3: Our growth models',
                 'Macro markets are contending with two potential con-cerns',
                 'pricing if US data continues','Figure 4: Fiscal concern','Figure 5: ...while the dollar',
                 'The fiscal follow-through for FX','We had expected fiscal policy','we have been tracking and illustrates','Figure 6: The dispersion','Figure 7: DMs']
    positions=[]
    for marker in markers:positions.append(body.index(marker,positions[-1]+1 if positions else 0))
    assert positions==sorted(positions),(name,'reading order',positions)
    evidence.append({'name':name,'requiredProseTokens':sum(required.values()),'missingTokens':dict(missing),'orderChecks':len(markers),'audit':result['readingAudit'],'stats':result['stats']})
(ROOT/'tmp/v044/mixed-report-regression.json').write_text(json.dumps({'status':'pass','reports':evidence},ensure_ascii=False,indent=2),'utf-8')
print(json.dumps({'status':'pass','reports':[{k:v for k,v in e.items() if k!='audit'} for e in evidence]}))
