import copy
import hashlib
import json
import pathlib
import random
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))
import pdfplumber
import pypdfium2 as pdfium
from page_cache import dedupe_chars, visible_page, capture_words
from page_images import PageImages
from preflight import inspect_document
from worker import import_pdf


class PageCacheTests(unittest.TestCase):
    def test_exact_dedupe_matches_upstream_including_tolerance_and_repeated_objects(self):
        rng = random.Random(73)
        for extra in [('fontname', 'size'), (), ('fontname',)]:
            for tolerance in [0, .5, 1]:
                chars = []
                for i in range(180):
                    char = dict(upright=i % 7 != 0, text=rng.choice('abc12'), doctop=rng.choice([10, 10.49, 10.5, 10.51, 11.0, 50]),
                                x0=rng.choice([0, .49, .5, .51, 1.0, 20]), fontname=rng.choice(['Arial', 'Arial-Bold']), size=rng.choice([8, 10]))
                    chars.extend([char, copy.deepcopy(char), char] if i % 4 == 0 else [char])
                rng.shuffle(chars)
                expected = pdfplumber.utils.dedupe_chars(chars, tolerance=tolerance, extra_attrs=extra)
                actual = dedupe_chars(chars, tolerance=tolerance, extra_attrs=extra)
                self.assertEqual(actual, expected)
                self.assertEqual([id(c) for c in actual], [id(c) for c in expected])
        self.assertEqual(dedupe_chars([]), [])

    def fixture(self, folder, label='Growth 12%'):
        from reportlab.pdfgen.canvas import Canvas
        source = folder / 'source.pdf'
        canvas = Canvas(str(source), pagesize=(600, 800))
        for n in range(2):
            canvas.setFont('Helvetica', 10)
            canvas.drawString(30, 650, label + ' analysis continues on this page.')
            canvas.drawString(30, 650, label + ' analysis continues on this page.')
            canvas.showPage()
        canvas.save()
        return source

    def test_deduped_page_and_word_ledger_reuse_without_mutable_aliasing(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'tmp') as temp:
            source = self.fixture(pathlib.Path(temp))
            with pdfplumber.open(source) as pdf:
                page = visible_page(pdf.pages[0])
                self.assertIs(visible_page(page), page)
                self.assertEqual(page.chars, pdf.pages[0].dedupe_chars(tolerance=.5, extra_attrs=('fontname','size')).chars)
                expected = capture_words(page)
                with patch.object(page, 'extract_words', side_effect=AssertionError('duplicate extraction')):
                    changed = capture_words(page); changed[0]['text'] = 'mutated'
                    self.assertEqual(capture_words(page), expected)
                cropped = page.crop((0, 0, 300, 800))
                self.assertIsNot(visible_page(cropped), page)

    def test_inspection_images_reused_by_all_import_pages_and_corruption_regenerated(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'tmp') as temp:
            folder = pathlib.Path(temp); source = self.fixture(folder)
            inspect_document(dict(source=str(source), output=str(folder)), 0, lambda *a: None)
            originals = [hashlib.sha256((folder/f'assets/page-{i:04d}.png').read_bytes()).hexdigest() for i in (1,2)]
            with patch.object(pdfium.PdfPage, 'render', side_effect=AssertionError('unnecessary rerender')), patch('worker.progress'):
                imported = import_pdf(dict(source=str(source), output=str(folder)), 0)
            self.assertEqual(imported['stats']['pages'], 2)
            self.assertIn('Growth 12%', imported['html'])
            self.assertEqual(originals, [hashlib.sha256((folder/f'assets/page-{i:04d}.png').read_bytes()).hexdigest() for i in (1,2)])
            (folder/'assets/page-0001.png').write_bytes(b'broken')
            count = []; render = pdfium.PdfPage.render
            def counted(page, *args, **kwargs):
                count.append(1); return render(page, *args, **kwargs)
            with patch.object(pdfium.PdfPage, 'render', counted):
                inspect_document(dict(source=str(source), output=str(folder)), 0, lambda *a: None)
            self.assertEqual(len(count), 1)
            self.assertTrue(PageImages(source, folder).valid(1))

    def test_source_and_render_scale_changes_never_reuse_stale_images(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'tmp') as temp:
            folder = pathlib.Path(temp); source = self.fixture(folder)
            images = PageImages(source, folder)
            with pdfium.PdfDocument(str(source)) as pdf:
                image = images.get(pdf, 1); image.close()
            self.assertTrue(PageImages(source, folder).valid(1))
            self.assertFalse(PageImages(source, folder, scale=3).valid(1))
            self.fixture(folder, 'Changed 15%')
            changed = PageImages(source, folder)
            self.assertFalse(changed.valid(1))
            with pdfium.PdfDocument(str(source)) as pdf:
                image = changed.get(pdf, 1); image.close()
            self.assertTrue(PageImages(source, folder).valid(1))

    def test_corrupt_inspection_metadata_is_rebuilt_without_rerendering_valid_pngs(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'tmp') as temp:
            folder = pathlib.Path(temp); source = self.fixture(folder)
            args = dict(source=str(source), output=str(folder))
            original = inspect_document(args, 0, lambda *a: None)
            file = next(folder.glob('preflight-inspection-*.json'))
            damaged = copy.deepcopy(original); damaged['pages'][0]['units'][0]['text'] = 'Incorrect cached text'
            file.write_text(json.dumps(damaged), encoding='utf-8')
            with patch.object(pdfium.PdfPage, 'render', side_effect=AssertionError('valid images should survive')):
                rebuilt = inspect_document(args, 0, lambda *a: None)
            self.assertEqual(rebuilt, original)


if __name__ == '__main__':
    unittest.main()
