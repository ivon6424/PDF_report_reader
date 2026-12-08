"""Read-only source-library verification; all generated evidence is isolated."""
import contextlib
import hashlib
import io
import json
import pathlib
import sys
import time

ROOT=pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'backend'))
from preflight import inspect_document
from worker import import_pdf

LIBRARY=ROOT/'release/win-unpacked/data/documents'
OUT=ROOT/'tmp/appendix-real'
CASES=[('goldman','307b099f-a92f-49b3-849e-4071f83be89e',[11,12,13]),
       ('deutsche','4edcef26-a158-41ea-9bb4-e4ee4b68859b',list(range(4,11)))]
records=[]
for name,ident,expected in CASES:
    source=LIBRARY/ident/'original.pdf'
    document=LIBRARY/ident/'document.json'
    before=[hashlib.sha256(p.read_bytes()).hexdigest() for p in (source,document)]
    folder=OUT/name
    start=time.perf_counter()
    inspection=inspect_document(dict(source=str(source),output=str(folder)),0,lambda *a:None)
    actual=[p['page'] for p in inspection['pages'] if p['localExcludedPage']]
    assert actual==expected,(name,actual)
    with contextlib.redirect_stdout(io.StringIO()):
        result=import_pdf(dict(source=str(source),output=str(folder)),0)
    assert not any(b['page'] in expected for b in result['blocks'])
    assert all(not p['units'] and not p['risks'] for p in result['sourceLedger'] if p['page'] in expected)
    assert 'Disclosure Appendix' not in result['html']
    assert 'Analyst Certification' not in result['html']
    assert any(a['kind']=='disclosure-appendix' for a in result['auxiliary'])
    assert all(not p['localExcluded'] for p in inspection['pages'] if p['page'] not in expected)
    after=[hashlib.sha256(p.read_bytes()).hexdigest() for p in (source,document)]
    assert before==after
    (folder/'inspection.json').write_text(json.dumps(inspection,ensure_ascii=False),encoding='utf-8')
    (folder/'extraction.json').write_text(json.dumps(result,ensure_ascii=False),encoding='utf-8')
    records.append(dict(case=name,pages=len(inspection['pages']),excludedPages=actual,
                        excludedLines=sum(len(p['localExcluded']) for p in inspection['pages']),
                        bodyPages=result['readingAudit']['bodyPages'],sourceAndSavedDocumentUnchanged=True,
                        elapsedSeconds=round(time.perf_counter()-start,3)))
output=dict(status='pass',scope='Current source, isolated local extraction of the two user examples; no paid API calls. Elapsed time is not an A/B speed benchmark.',cases=records)
(ROOT/'output/appendix-real-verification.json').write_text(json.dumps(output,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(output,ensure_ascii=True))
