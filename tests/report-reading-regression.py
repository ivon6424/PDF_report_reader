"""End-to-end extraction checks on three local report copies, never the live library."""
import collections
import json
import pathlib
import re
import sys

ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'backend'))
from worker import import_pdf
import pdfplumber

def text(node):return node.get('text','')+''.join(text(c) for c in node.get('content',[]))
def tokens(value):return collections.Counter(re.findall(r'[A-Za-z]+|\d+(?:\.\d+)?',value.lower()))

reports=[('db','266a692e-4037-446e-9f9c-463f1b27d4bd'),('barclays','26411fcb-6788-469b-b1ac-1edafdacc278'),('bofa','23567bc1-ee1c-46ed-9d09-b9d223d297a1')]
evidence=[]
for name,identifier in reports:
    source=ROOT/'release/win-unpacked/data/documents'/identifier/'original.pdf'
    if not source.exists():raise RuntimeError('Missing local report fixture: '+name)
    folder=ROOT/'tmp/v044'/name
    result=json.loads((folder/'conversion.json').read_text('utf-8')) if '--cached' in sys.argv else import_pdf({'source':str(source),'output':str(folder)},1)
    (folder/'conversion.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),'utf-8')
    body=' '.join(text(n) for n in result['readingContent']['content'])
    (folder/'reading.txt').write_text('\n\n'.join(text(n) if n['type']!='image' else '[CHART]' for n in result['readingContent']['content']),'utf-8')
    assert result['readingAudit']['excludedPages'],name+' should identify publication appendices'
    assert not any('logo' in b.get('role','') for b in result['blocks'])
    entry={'name':name,'audit':result['readingAudit']}
    if name=='db':
        assert result['readingAudit']['bodyPages']==[1,2,3,4]
        assert result['stats']['figures']==3
        assert len([n for n in result['readingContent']['content'] if n.get('attrs',{}).get('readingRole')=='caption'])==3
        content=result['readingContent']['content']
        first=next(i for i,n in enumerate(content) if text(n).startswith('Figure 1:'))
        second=next(i for i,n in enumerate(content) if text(n).startswith('Figure 2:'))
        assert any(n['type']=='image' for n in content[first+1:second]),'paired figure titles interleaved'
        assert 'since late-2021' in text(content[first])
        assert 'Henry Allen' not in body and 'Macro Strategist' not in body and '7T2se3r0Ot6kwoPa' not in body
        assert 'DETAILS.' not in body and 'Important Disclosures' not in body
        assert 'optimism priced into risk assets' in body
        # Independent human-selected prose/caption rectangles, not the zones
        # decided by the classifier. Check every lexical token, not a few quotes.
        ranges={1:[(40,183,382,680)],2:[(40,82,382,250),(40,268,552,299),(40,439,552,449),(40,462,382,735)],
                3:[(40,82,382,735)],4:[(40,82,382,253),(40,268,382,282),(40,422,382,433),(40,446,382,604)]}
        expected=collections.Counter()
        with pdfplumber.open(source) as pdf:
            for number,boxes in ranges.items():
                page=pdf.pages[number-1].dedupe_chars(tolerance=.5,extra_attrs=('fontname','size'))
                selected=[]
                for w in page.extract_words(extra_attrs=['fontname'],x_tolerance=2,y_tolerance=3):
                    if re.search(r'wingdings|symbol',w['fontname'],re.I):continue
                    if any(a<=w['x0'] and w['x1']<=c and b<=w['top']<=d for a,b,c,d in boxes):selected.append(w['text'])
                expected.update(tokens(' '.join(selected)))
        missing=expected-tokens(body)
        assert not missing,'Missing mandatory body/caption tokens: '+str(missing)
        entry['requiredTokens']=sum(expected.values());entry['missingTokens']=dict(missing)
    if name=='barclays':
        assert 'China: How low can the USDCNY fixing go' in body
        assert 'Appendix: USDCNY fixing methodology' in body
        assert 'Lemon Zhang' not in body and 'Mitul Kotecha' not in body
        assert 'This document is intended for institutional investors' not in body
        assert result['readingAudit']['bodyPages']==list(range(1,8))
    if name=='bofa':
        assert result['stats']['tables']==12,[(b['page'],b['id']) for b in result['blocks'] if b['kind']=='table']
        assert result['readingAudit']['bodyPages']==list(range(1,30))
        assert 'Bears beware' in body and 'World At A Glance Projections' in body
        assert 'Table of Contents' not in body
        assert 'Trading ideas and investment strategies discussed herein' not in body
        assert not any(b['page']==1 and b['kind'] in ('figure','vector') for b in result['blocks']), 'Cover decorations must not become charts or swallow titles'
    evidence.append(entry)
(ROOT/'tmp/v044/report-regression.json').write_text(json.dumps({'status':'pass','reports':evidence},ensure_ascii=False,indent=2),'utf-8')
print(json.dumps({'status':'pass','reports':[{ 'name':e['name'],'bodyPages':e['audit']['bodyPages'],'retained':e['audit']['retained']} for e in evidence]}))
