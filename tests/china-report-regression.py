"""Local private report fixture; never sends report contents to an API."""
import collections
import json
import pathlib
import re
import sys
import pdfplumber

ROOT=pathlib.Path(__file__).resolve().parents[1]
source=ROOT/'release/win-unpacked/data/documents/1ff382d3-3455-47d0-9506-ac2a6fefe8be/original.pdf'
folder=ROOT/'tmp/v048/china'
result=json.loads((folder/'conversion.json').read_text('utf-8'))
def text(n):return n.get('text','')+''.join(text(c) for c in n.get('content',[]))
def flatten(n):
    if n.get('attrs',{}).get('page'):yield n
    else:
        for c in n.get('content',[]):yield from flatten(c)
def tokens(value):return collections.Counter(re.findall(r'[a-z]+|\d+(?:\.\d+)?',value.lower()))
nodes=list(flatten(result['readingContent']))
assert result['readingAudit']['bodyPages']==list(range(1,16))
assert [p['page'] for p in result['readingAudit']['excludedPages']]==list(range(16,21))
assert not any(n.get('attrs',{}).get('readingRole')=='original-page' for n in nodes)
first=' '.join(text(n) for n in nodes if n['attrs']['page']==1)
assert 'strength has anchored growth this year' in first
assert 'The bullish CNY FX momentum should extend' in first
assert 'Tiffany' not in first and '@jpmorgan' not in first
assert not any(text(n).strip()=='.' for n in nodes)
records=[]
with pdfplumber.open(source) as pdf:
    # Independently inspected printed prose is Times New Roman 10pt. Chart
    # annotations use Arial; header/contact matter uses smaller fonts. This
    # selects source words without consulting converter labels or exclusions.
    for number in [1,*range(3,14)]:
        page=pdf.pages[number-1].dedupe_chars(tolerance=.5,extra_attrs=('fontname','size'))
        words=[w for w in page.extract_words(extra_attrs=['fontname','size'],x_tolerance=2,y_tolerance=3)
               if 'TimesNewRoman' in w['fontname'] and w['size']>=9.5 and 90<w['top']<700 and (number!=1 or w['x1']<411)]
        expected=tokens(' '.join(w['text'] for w in words))
        actual=tokens(' '.join(text(n) for n in nodes if n['attrs']['page']==number))
        missing=expected-actual
        assert not missing,(number,missing)
        records.append({'page':number,'sourceProseTokens':sum(expected.values()),'missing':dict(missing)})
record={'status':'pass','pages':20,'editableReadingPages':15,'separatedDisclosurePages':5,'fullPagePlaceholders':0,'records':records,
        'scope':'Independent printed-prose word coverage on 12 analytical pages; does not certify chart labels/table cell mapping or visual AI quality.'}
(folder/'verification.json').write_text(json.dumps(record,indent=2),encoding='utf-8')
print(json.dumps(record))
