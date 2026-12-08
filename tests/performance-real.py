"""Same-machine packaged-worker comparison, isolated outputs, no network."""
import argparse
import hashlib
import json
import os
import pathlib
import subprocess
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--version', required=True)
parser.add_argument('--compare')
args = parser.parse_args()
folder = ROOT / 'tmp' / 'performance-v054' / args.version
folder.mkdir(parents=True, exist_ok=True)
source = ROOT / 'release/win-unpacked/data/documents/fd6e7f3b-8d15-463a-bb78-3b6a4603cb40/original.pdf'
exe = ROOT / 'release' / args.version / 'win-unpacked/resources/worker/reader-worker.exe'
started = time.perf_counter()
child = subprocess.Popen([str(exe)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                         text=True, encoding='utf-8', env={**os.environ, 'PYTHONIOENCODING': 'utf-8'},
                         creationflags=subprocess.CREATE_NO_WINDOW)
request = dict(id=1, method='import', args=dict(source=str(source), output=str(folder), assetPrefix='performance'))
stdout, stderr = child.communicate(json.dumps(request) + '\n', timeout=300)
elapsed = time.perf_counter() - started
if child.returncode:
    raise RuntimeError(stderr[-2000:])
response = next(json.loads(line) for line in stdout.splitlines() if json.loads(line).get('id') == 1 and 'event' not in json.loads(line))
if 'error' in response:
    raise RuntimeError(response['error'])
result = response['result']
(folder / 'conversion.json').write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8')
images = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in (folder / 'assets').glob('*.png')}
summary = dict(version=args.version, seconds=round(elapsed, 3), pages=result['stats']['pages'], stats=result['stats'],
               scope='Packaged local import including worker startup, no AI, no preflight plans; one run per version', images=images)
if args.compare:
    baseline = ROOT / 'tmp/performance-v054' / args.compare
    previous = json.loads((baseline / 'conversion.json').read_text('utf-8'))
    old = json.loads((baseline / 'summary.json').read_text('utf-8'))
    summary['resultExactlyEqual'] = result == previous
    summary['allPngBytesEqual'] = images == old['images']
    summary['baselineSeconds'] = old['seconds']
    summary['speedup'] = round(old['seconds'] / elapsed, 2)
    assert result == previous, 'Full extraction/evidence result changed'
    assert images == old['images'], 'Original or cropped PNG bytes changed'
(folder / 'summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
print(json.dumps({k: v for k, v in summary.items() if k != 'images'}, ensure_ascii=False))
