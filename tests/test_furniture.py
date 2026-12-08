import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))
from furniture import header_candidates, repeated_band_lines  # noqa: E402


class FakePage:
    def __init__(self, rows, height=792):
        self.height = height
        self.rows = rows

    def extract_words(self, **kwargs):
        return self.rows


def word(text, x0, top):
    return {'text': text, 'x0': x0, 'top': top, 'x1': x0 + 40, 'bottom': top + 8, 'size': 7.5}


class RepeatedBandTests(unittest.TestCase):
    def test_a_line_in_the_same_band_on_two_pages_is_furniture(self):
        pages = [FakePage([word('Global', 45, 37), word('Markets', 90, 37), word('Strategy', 140, 37)]),
                 FakePage([word('Global', 45, 37), word('Markets', 90, 37), word('Strategy', 140, 37)])]
        self.assertIn('Global Markets Strategy', repeated_band_lines(pages))

    def test_a_line_seen_once_is_body(self):
        pages = [FakePage([word('Once', 45, 37)]), FakePage([word('Other', 45, 37)])]
        self.assertEqual(repeated_band_lines(pages), {})

    def test_trailing_page_numbers_are_normalised(self):
        pages = [FakePage([word('FX Markets Weekly', 45, 756), word('12', 400, 756)]),
                 FakePage([word('FX Markets Weekly', 45, 756), word('13', 400, 756)])]
        lines = repeated_band_lines(pages)
        self.assertIn('FX Markets Weekly', lines, 'the trailing page number is normalised away')

    def test_body_lines_are_not_collected(self):
        pages = [FakePage([word('Outlook', 45, 400)]), FakePage([word('Outlook', 45, 400)])]
        self.assertEqual(repeated_band_lines(pages), {})

PAGE = [{"number": 1, "height": 792}, {"number": 2, "height": 792}]


def block(text, page=1, y=37, role='body', size=7.5, kind='text'):
    return {
        "kind": kind,
        "role": role,
        "page": page,
        "text": text,
        "bbox": [45, y, 566, y + 8],
        "font": {"size": size},
    }


class HeaderCandidateTests(unittest.TestCase):
    def test_author_block_with_email_is_a_candidate(self):
        found = header_candidates([block("Meera Chandan AC (44-20) 7134-2924 meera.chandan@jpmorgan.com")], PAGE)
        self.assertEqual([c["page"] for c in found], [1])
        self.assertEqual(found[0]["reason"], "邮箱/电话")

    def test_issuer_line_without_contact_is_a_candidate(self):
        found = header_candidates([block("JPMorgan Chase Bank, N.A., Singapore Branch 05 September 2025")], PAGE)
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0]["reason"], "机构行")

    def test_continuation_of_the_previous_page_is_never_a_candidate(self):
        found = header_candidates([block("as it solely provides its services to eligible clients under the law")], PAGE)
        self.assertEqual(found, [])

    def test_heading_role_is_left_alone(self):
        found = header_candidates([block("FX Derivatives portfolio (relative value) at J.P. Morgan Securities plc", role='title')], PAGE)
        self.assertEqual(found, [])

    def test_larger_than_body_type_is_left_alone(self):
        blocks = [
            block("PPG Industries, Inc. Materials", role='body', size=13),
            block("Ordinary body sentence of the report continues here.", y=200, role='body', size=10),
            block("Another ordinary paragraph used for the type median.", y=300, role='body', size=10),
            block("A third paragraph so the page median stays at body size.", y=400, role='body', size=10),
        ]
        found = header_candidates(blocks, PAGE)
        self.assertEqual(found, [])

    def test_disclosure_wording_is_left_to_the_appendix_rules(self):
        text = "Analyst(s) Certification(s): We, hereby certify that the views expressed are accurate."
        self.assertEqual(header_candidates([block(text)], PAGE), [])

    def test_company_listing_page_is_not_mistaken_for_a_header(self):
        blocks = [
            block("W.W. Grainger Inc. Industrial Services", page=1, y=56, size=10.5),
            block("Datadog Inc. Software & Tech Services", page=2, y=56, size=10.5),
            block("Viatris Inc. Health Care", page=2, y=90, size=10.5),
        ]
        # Three short issuer titles across the document describe entries, not furniture.
        self.assertEqual(header_candidates(blocks, PAGE), [])

    def test_blocks_outside_the_top_band_are_ignored(self):
        found = header_candidates([block("meera.chandan@jpmorgan.com", y=400)], PAGE)
        self.assertEqual(found, [])

    def test_figures_and_empty_text_are_ignored(self):
        blocks = [block("", kind='figure'), {"kind": "text", "role": "body", "page": 1, "text": "", "bbox": [0, 0, 1, 1], "font": {"size": 8}}]
        self.assertEqual(header_candidates(blocks, PAGE), [])

    def test_signature_is_stable_for_the_same_shape(self):
        first = header_candidates([block("meera.chandan@jpmorgan.com")], PAGE)
        second = header_candidates([block("meera.chandan@jpmorgan.com")], PAGE)
        self.assertEqual(first[0]["signature"], second[0]["signature"])

    def test_signature_changes_with_position(self):
        left = header_candidates([block("meera.chandan@jpmorgan.com", y=37)], PAGE)
        right = header_candidates([dict(block("meera.chandan@jpmorgan.com", y=37), bbox=[180, 37, 566, 45])], PAGE)
        self.assertNotEqual(left[0]["signature"], right[0]["signature"])


if __name__ == '__main__':
    unittest.main()
