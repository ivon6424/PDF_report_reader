import json
import pathlib
import sys
import unittest
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
from worker import import_pdf, translate_document, numeric_tokens, restore, backup

class WorkerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.output = ROOT / "tmp" / "tests" / "converted"
        cls.result = import_pdf({"source": str(ROOT / "tmp/tests/fixture.pdf"), "output": str(cls.output)}, 1)
        (ROOT / "tmp/tests/conversion-result.json").write_text(json.dumps(cls.result, ensure_ascii=False, indent=2), encoding="utf-8")

    def test_pages_text_table_images_and_ocr(self):
        result = self.result
        self.assertEqual(result["stats"]["pages"], 3)
        self.assertGreaterEqual(result["stats"]["tables"], 1)
        self.assertGreaterEqual(result["stats"]["figures"], 1)
        self.assertIn("<table", result["html"])
        self.assertNotIn("表格 · 原始版式", result["html"])
        self.assertEqual(result["stats"]["ocrPages"], 1)
        self.assertIn("12%", result["html"])
        self.assertIn("18.5%", result["html"])
        self.assertIn("LEFT COLUMN", result["html"])
        self.assertLess(result["html"].index("End of the left"), result["html"].index("RIGHT COLUMN"))
        self.assertIn("Scanned", result["html"])
        self.assertTrue((self.output / "assets/page-0001.png").exists())
        self.assertTrue((self.output / "assets/page-0003.png").exists())
        self.assertNotIn("原表影像", result["html"])
        self.assertNotIn('src="assets/page-', result["html"])
        self.assertNotIn("第 1 页</h2>", result["html"])
        self.assertEqual(result["quality"], "待核对")

    def test_real_translation_and_numeric_audit(self):
        source = "The company reported revenue growth of 12% in 2025."
        content = {"type": "doc", "content": [{"type": "paragraph", "attrs": {"page": 1}, "content": [{"type": "text", "text": source}]}]}
        output = translate_document({"content": content, "modelRoot": str(ROOT / "models")}, 2)
        translated = output["content"]["content"][0]["content"][0]["text"]
        self.assertNotEqual(source, translated)
        self.assertRegex(translated, r"[\u4e00-\u9fff]")
        self.assertEqual(numeric_tokens(source), numeric_tokens(translated))
        self.assertEqual(content["content"][0]["content"][0]["text"], source)
        (ROOT / "tmp/tests/translation-result.json").write_text(json.dumps({"source": source, "translation": translated, "warnings": output["warnings"]}, ensure_ascii=False, indent=2), encoding="utf-8")

    def test_bold_words_translate_as_a_sentence_and_notes_do_not_cross_languages(self):
        content = {"type": "doc", "content": [{"type": "heading", "attrs": {"level": 2}, "content": [
            {"type": "text", "text": "Quarterly", "marks": [{"type": "bold"}, {"type": "annotation", "attrs": {"id": "english-note"}}]},
            {"type": "text", "text": " "},
            {"type": "text", "text": "performance", "marks": [{"type": "bold"}]}
        ]}]}
        translated = translate_document({"content": content, "modelRoot": str(ROOT / "models")}, 3)
        leaves = translated["content"]["content"][0]["content"]
        self.assertEqual(len(leaves), 1)
        self.assertEqual(leaves[0]["marks"], [{"type": "bold"}])
        self.assertRegex(leaves[0]["text"], r"[\u4e00-\u9fff]")

    def test_backup_restore_and_zip_traversal(self):
        doc = {"id": "fixture", "comments": [{"body": "测试备注"}], "pages": self.result["pages"]}
        (self.output / "document.json").write_text(json.dumps(doc), encoding="utf-8")
        archive = ROOT / "tmp/tests/backup.zip"
        backup({"root": str(self.output), "target": str(archive)})
        restored = ROOT / "tmp/tests/restored"
        restore({"source": str(archive), "output": str(restored)})
        self.assertEqual(json.loads((restored / "document.json").read_text())["comments"], doc["comments"])
        self.assertTrue((restored / "assets/page-0003.png").exists())
        unsafe = ROOT / "tmp/tests/unsafe.zip"
        with zipfile.ZipFile(unsafe, "w") as package:
            package.writestr("document.json", "{}")
            package.writestr("../escape.txt", "unsafe")
        with self.assertRaises(ValueError): restore({"source": str(unsafe), "output": str(ROOT / "tmp/tests/unsafe-output")})

if __name__ == "__main__":
    unittest.main()
