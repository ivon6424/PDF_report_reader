# Third-party attribution

## English -> Chinese translation model

- Model: Argos Translate `translate-en_zh-1_9`, package version 1.9.
- Download: https://argos-net.com/v1/translate-en_zh-1_9.argosmodel
- SHA256: `433e7c4f034d87fbe2353161e05f18646d7999452f801a4e1f0378522b9850ab`.
- Original OPUS-MT model authors: Jörg Tiedemann and Santhosh Thottingal.
- Attribution: “OPUS-MT — Building open translation services for the World”, Proceedings of the 22nd Annual Conference of the European Association for Machine Translation (EAMT), Lisbon, 2020.
- Original model license: CC BY 4.0, as stated in the included model README.
- License: https://creativecommons.org/licenses/by/4.0/
- This application uses the packaged model through CTranslate2 and SentencePiece, with its own paragraph/sentence splitting and numeric audit. It does not embed the Argos Python application or claim equivalent segmentation behavior.
- Model README is preserved in `resources/models/translate-en_zh-1_9/README.md` in the desktop package.

## Software

The application uses Electron, React, Tiptap/ProseMirror, Lucide, Marked, Turndown, pdfplumber/pdfminer.six, PDFium/pypdfium2, RapidOCR, ONNX Runtime, CTranslate2, SentencePiece, Pillow and their dependencies. Their original notices and licenses remain in the distributed packages. The Electron distribution includes its own `LICENSE` and `LICENSES.chromium.html`.

## Web article extraction

- Component: Mozilla Readability `0.6.0`, bundled as `electron/vendor/Readability.js` (single script, no dependencies). It is shipped inside the asar, not resolved from `node_modules`.
- Source: https://github.com/mozilla/readability
- License: Apache License 2.0. The full text is preserved next to the script as `electron/vendor/Readability.LICENSE.md`.
- Original attribution: the code is based on Arc90's readability.js 1.7.1 (Copyright (c) 2010 Arc90 Inc).
- Used only to extract the main text of a page the user explicitly asks to import; the page is rendered in an isolated, non-persistent session and no content leaves the machine.

RapidOCR model resources are provided by the `rapidocr-onnxruntime` package; original source: https://github.com/RapidAI/RapidOCR

The frontend source is project code; dependency licenses remain applicable independently. Cloud translation is optional and uses the user's configured API provider.

## Character de-duplication adapter

`backend/page_cache.py` adapts the grouping algorithm from pdfplumber 0.11.9,
replacing repeated linear position lookups with an original-position index.

The MIT License (MIT)

Copyright (c) 2015, Jeremy Singer-Vine

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
