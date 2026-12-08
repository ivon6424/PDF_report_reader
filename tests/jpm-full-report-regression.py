"""Independent geometry/font audit of all 52 source pages (local private fixture).

The prose font and column rectangles come from inspection of the original PDF,
not the classifier's body/auxiliary labels. Table-only pages are covered by
structural checks and original-image retention, not counted as prose coverage.
"""
import collections
import json
import pathlib
import re
import sys
import pdfplumber

ROOT=pathlib.Path(__file__).resolve().parents[1]
source_result=pathlib.Path(sys.argv[1]) if len(sys.argv)>1 else ROOT/'tmp/v044/jpm/conversion.json'
result=json.loads(source_result.read_text('utf8'))
def tokens(s):return collections.Counter(re.findall(r'[A-Za-z]+|\d+(?:\.\d+)?',s.lower()))
def text(n):return n.get('text','')+''.join(text(c) for c in n.get('content',[]))
def flatten(n):
    if n.get('attrs',{}).get('blockId'):yield n
    else:
        for c in n.get('content',[]):yield from flatten(c)
nodes=list(flatten(result.get('readingContent') or result['english']))
referenced={identifier for n in nodes for identifier in (n['attrs'].get('sourceIds') or [n['attrs']['blockId']])}
assert {b['id'] for b in result['blocks']}<=referenced,'source blocks missing from rendered edition'
blocks={b['id']:b for b in result['blocks']}
two_columns={2,3,4,5,6,9,11,12,13,14,15,16,17,18,23,25,26,27,28,29,30,32,33,34,35}
evidence=[]
with pdfplumber.open(ROOT/'tmp/v043/jpm/original.pdf') as pdf:
    assert len(pdf.pages)==52
    for number in range(1,46):
        page=pdf.pages[number-1].dedupe_chars(tolerance=.5,extra_attrs=('fontname','size'))
        words=page.extract_words(extra_attrs=['fontname','size'],x_tolerance=2,y_tolerance=3)
        # Times New Roman >=9pt is this report's continuous analytical prose;
        # figure axes/data use a different font. Exclude header/author margins.
        selected=[w for w in words if 'TimesNewRoman' in w['fontname'] and w['size']>=9 and 114<w['top']<742 and (number!=1 or w['x1']<417 and w['top']<665)]
        expected=tokens(' '.join(w['text'] for w in selected))
        actual=' '.join(b.get('text','') for b in blocks.values() if b['page']==number)
        missing=expected-tokens(actual)
        assert not missing,(number,'missing analytical prose',missing)
        page_nodes=[n for n in nodes if n['attrs'].get('page')==number]
        sequence=[]
        if number in two_columns:
            for node in page_nodes:
                b=blocks[node['attrs']['blockId']];a,top,c,bottom=b['bbox']
                if number==35 and top>=554:continue # original full-width bottom table
                if b['kind']=='text':
                    assert not (a<298 and c>314),(number,'text crosses source gutter',b)
                if c<=310:sequence.append(0)
                elif a>=314:sequence.append(1)
            assert sequence==sorted(sequence),(number,'left/right order',sequence)
        evidence.append({'page':number,'requiredProseTokens':sum(expected.values()),'missingTokens':dict(missing),'columnOrderChecked':number in two_columns})

page6=[n for n in nodes if n['attrs'].get('page')==6]
scenario=next(text(n) for n in page6 if text(n).startswith('Three possible scenarios'))
assert 'only about one-third of LDP' in scenario and 'whether the election will be held or not' in scenario
assert 'Next two weeks' not in scenario
assert next(n for n in page6 if text(n).startswith('Next two weeks'))['type']=='heading'
assert any(b['page']==26 and b.get('text','').startswith('Positioning should be only a temporary issue; we remain') for b in blocks.values())
assert any(b['page']==21 and b.get('role')=='table-original' for b in blocks.values())
assert not any(b['page']==31 and b['kind']=='table' for b in blocks.values()),'table duplicated as partial chart'
assert any(b['page']==31 and b['kind']=='figure' and b['bbox'][1]<400 and b['bbox'][2]>=219 for b in blocks.values()),'table-like figure clipped'
assert result['readingAudit']['bodyPages']==list(range(1,46))
assert result['readingAudit']['excludedPages']==[{'page':46,'reason':'staff-directory'}]+[{'page':n,'reason':'legal-section'} for n in range(47,53)]
summary={'status':'pass','sourcePages':52,'auditedContentPages':45,'requiredProseTokens':sum(e['requiredProseTokens'] for e in evidence),'columnPages':sorted(two_columns),'pages':evidence,'checks':['continuous-left-before-right','original-prose-font-token-coverage','page6-unbroken-scenario','page6-heading','page26-body-not-cropped','dense-table-fidelity','no-duplicate-table-crop','staff-and-legal-isolation']}
(ROOT/'tmp/v044/jpm-full-report-regression.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),'utf8')
print(json.dumps({k:v for k,v in summary.items() if k!='pages'}))
