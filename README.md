# PDF Report Reader (拾页 · Local Reader)

**English | [简体中文](README.zh-CN.md)**

![Version](https://img.shields.io/badge/version-v0.5.20-blue)
![License](https://img.shields.io/badge/license-MIT-green)
![Platform](https://img.shields.io/badge/platform-Windows%20x64-lightgrey)
![Stack](https://img.shields.io/badge/stack-Electron%2041%20%7C%20React%2019%20%7C%20Python%203.12-orange)
![AI](https://img.shields.io/badge/AI-xAI%20Grok%20%7C%20DeepSeek%20%7C%20Offline%20CTranslate2-purple)

**A local-first AI desktop reader built specifically for institutional research PDFs from major global investment banks — including Bank of America (BofA), Deutsche Bank, Goldman Sachs, J.P. Morgan, Morgan Stanley, Citi, and more.**

Connecting the **xAI Grok API** (`grok-4.3` / `grok-4.7`) further elevates both **PDF-to-Markdown conversion accuracy** (via multimodal page-image layout preflight & complex column/table disambiguation) and **financial bilingual translation fluency & fidelity**, while deterministic local checks strictly guard every number, table cell, and disclosure boundary.

Instead of letting an LLM freely rewrite documents and hallucinate numbers, PDF Report Reader follows a strict engineering contract: **deterministic code enforces document structure, text conservation, and numeric fidelity; AI handles layout judgment, translation, and structural suggestions; and the human reader keeps final control.**

---

## Screenshots

### 1. Bilingual Side-by-Side Reading
> Institutional macro/fixed-income PDF purified into clean Markdown with synchronized English & Chinese panes, document library management, and one-click PDF/Markdown export.

![Bilingual Side-by-Side Reading](docs/screenshots/bilingual-reading.jpg)

### 2. Chart Extraction, Selection AI Toolbar & Original PDF Verification
> Preserved figure graphics, captions & source lines, inline selection toolbar (AI Format / Ask AI / Highlight / Note), and side-by-side original PDF page inspection.

![Chart Extraction and Original PDF Verification](docs/screenshots/charts-and-source-pdf.jpg)

### 3. Built-in xAI (Grok) Official API Integration
> First-class xAI Grok preset (`https://api.x.ai/v1`, `grok-4.3` / `grok-4.7` multimodal text & vision) with reasoning effort and translation thinking controls.

![Built-in xAI Grok Settings](docs/screenshots/xai-grok-settings.jpg)

---

## Why This Project Exists

Institutional sell-side PDF reports from **Bank of America, Deutsche Bank, Goldman Sachs, J.P. Morgan, Morgan Stanley, Citi**, and similar global research houses routinely break ordinary PDF-to-Markdown tools:
- Multi-column prose gets interleaved left-to-right across column gutters.
- Financial tables lose columns, merge multi-line headers, or turn into unreadable text fragments.
- Disclaimers, analyst contact sidebars, and vertical printer control strips pollute body paragraphs and waste API tokens.
- LLM translation silently alters signs (`-2%` vs `sub-2%`), basis points (`bps`), currency symbols, or percentages without alerting the reader.

**PDF Report Reader** solves this with a multi-stage local Python PDF/OCR pipeline enhanced by **xAI Grok API** multimodal vision & long-context reasoning (as well as DeepSeek or custom OpenAI-compatible endpoints), deterministic post-checks, and a rich bilingual Tiptap editor—while keeping all documents, annotations, and DPAPI-encrypted keys strictly on your machine.

---

## Architecture

```mermaid
flowchart LR
  Ext["Chrome MV3 Extension\nextension/ (shiyue://)"] -->|Deliver URL| Main
  subgraph Electron["Electron 41 Desktop App"]
    UI["Renderer (React 19 + TypeScript + Tiptap 3)\n- Bilingual Dual-Pane Editor & Hover Sync\n- AI Assistant, Decisions & Review Panels\n- Library Folders, Tags, Search & Stats"]
    Main["Main Process (Node.js 24)\n- IPC Router & Job Cancellation\n- DPAPI safeStorage Credentials\n- Store (Atomic JSON + 30 Snapshots)\n- Web Import (Isolated Session + Readability)\n- Export (MD / A4 PDF / Clipboard / Notion)"]
    UI <-->|contextBridge IPC| Main
  end
  Main <-->|JSON-Lines RPC| Worker["Python 3.12 Worker (backend/worker.py)\n- pdfplumber + pypdfium2 Geometry & Tables\n- Strips / Appendix / Furniture Purification\n- RapidOCR (Scanned Pages)\n- Argos en_zh 1.9 + CTranslate2 (Offline)"]
  Main -->|HTTPS /chat/completions| AI["AI Providers\n- xAI (Grok 4.3 / Grok 4.7 Text & Vision)\n- DeepSeek / OpenCode Zen / Custom OpenAI"]
  Main -->|HTTPS API| Notion["Notion API\n(Pages, Blocks, File Uploads, Comments)"]
```

---

## Key Capabilities

| Area | What It Does |
| :--- | :--- |
| **Multi-Stage PDF Purification** | Strips vertical margin control codes (`strips.py`), pre-filters boilerplate legal disclosures & analyst certifications (`appendix.py`), separates author/contact panels & running headers into recoverable `auxiliary` items, and snaps figure crop bounds outside text baselines (`snap_to_rows`). |
| **Table Grid Reconstruction** | Rebuilds multi-column and banded financial tables into editable Tiptap tables with a **non-whitespace character conservation gate**; regions without a provable grid safely fall back to source text instead of dropping cells. |
| **Multimodal Layout Preflight & Visual Review** | Sends only uncertain pages (cover, two-column pages, page-top contacts) with full-page renders + word coordinate ledgers to a vision model; caches verified layouts and remembers confirmed header layout signatures across reports. |
| **Human-in-the-Loop AI Decisions** | Every AI proposal rejected by deterministic validators is translated into plain language in the **AI Decisions** panel, where readers can manually adopt or undo page/region proposals with zero extra API cost. |
| **Reliable Bilingual Translation** | Context-aware batch translation with semantic numeric fidelity (`numeric-fidelity-v3` checking signs, %, bps, currencies, ranges, and glossary rules), **manual review panel** (adopt draft / accept all / retry single segment), and persistent per-segment caching. |
| **Bilingual Reading & Format Sync** | Independent dual-pane scrolling, flicker-free coordinate hover highlighting, inline sentence mirror shading on selection, synchronized bold/italic/highlight marks across English & Chinese (`blockId` pairing), and proportional page zoom (`Ctrl+Wheel`). |
| **AI Assistant & Structural Edits** | Scoped Q&A (selection / chapter / full document with verified citations) and chunked document edits supporting lossless structural actions (`mergePrev`, `mergeNext`, `split`, `toList`, `toParagraph`, `setRole`) mirrored across both languages, plus opt-in `rewrite` and zero-token local line merging. |
| **Web Article Import & Chrome Extension** | Imports web articles in an isolated non-persistent Chromium session using bundled **Mozilla Readability 0.6.0**, downloads images locally with domain circuit-breakers, and supports one-click delivery from Chrome via the `extension/` MV3 extension (`shiyue://`). |
| **Export & Notion Publishing** | Exports clean Markdown (with GFM/HTML tables & assets), rich-text clipboard with inline images, A4 PDFs (`PDF · English` / `PDF · Chinese`), full ZIP document backups, and direct publishing to Notion (single or bilingual, image File Uploads, anchored note comments, and automatic rollback on failure). |

---

## Supported AI Providers & Offline Mode

| Provider | Endpoint / Engine | Highlights |
| :--- | :--- | :--- |
| **xAI (Grok)** *(Built-in)* | `https://api.x.ai/v1` (`grok-4.3`, `grok-4.7`) | **Recommended for Grok for Builders**: natively multimodal — the same Grok model handles both text translation/formatting and PDF page-image layout preflight/review out of the box. |
| **DeepSeek** *(Built-in)* | `https://api.deepseek.com` (`deepseek-flash`, `deepseek-v4-pro`) | Built-in reasoning effort controls, separate translation thinking toggle, and CNY peak/off-peak cost estimation. |
| **OpenCode Zen** *(Built-in)* | `https://opencode.ai/zen/go/v1` | Targets the Go subscription plane with stable `x-opencode-session` routing affinity. |
| **Custom OpenAI-Compatible** | Any `https://.../v1` (or `http://localhost`) | Works with OpenAI, OpenRouter, Ollama, LM Studio, vLLM, etc. supporting `/chat/completions` and JSON mode. |
| **100% Free Offline Mode** | `Argos en_zh 1.9` (`CTranslate2` int8) + `RapidOCR` | Zero cloud requests; runs locally on CPU after initial setup. |

---

## Quick Start

### Option 1: Portable Windows Release (Recommended for Users)

1. Download **`Local-Reader-v0.5.20-win-x64-portable.zip`** from the [GitHub Releases](https://github.com/ivon6424/PDF_report_reader/releases) page.
2. Extract the archive to a writable user folder (e.g., `Documents\LocalReader`) and run **`Local Reader.exe`**. *(No Node.js or Python installation required; all runtime dependencies, OCR, and offline translation models are bundled.)*
3. Open **Settings & Backup (设置与备份)**:
   - To use **xAI Grok**: select **xAI 官方 API · Grok**, choose `grok-4.3` or `grok-4.7`, paste your API key from [console.x.ai](https://console.x.ai), and click **Save & Test Connection**.
   - Or switch to **Offline Mode** for local rule-based extraction + free CPU translation.

### Option 2: Run & Develop from Source

**Requirements:** Windows 10/11 x64, Node.js 24, Python 3.12.

```powershell
# 1. Install Node & Python dependencies and download local models
.\scripts\setup.ps1

# 2. Launch the desktop app in development mode
npm.cmd start

# 3. Run unit & contract regression tests (367 Node tests)
npm.cmd test

# 4. Type-check and build production frontend bundle
npm.cmd run build

# 5. Build portable Windows desktop package
.\scripts\package.ps1
```

If Electron's post-install download hangs on your network, you can mirror-fetch it cleanly:

```powershell
python scripts\download_electron.py
npm.cmd install --ignore-scripts
```

### Optional: Load the Chrome Companion Extension (Stage 1)

1. Open `chrome://extensions` in Chrome and enable **Developer mode**.
2. Click **Load unpacked** and select the [`extension/`](extension/) folder in this repository.
3. Click the extension toolbar icon (or right-click any web page → **送入拾页阅读器**) to send the current article URL into Local Reader via `shiyue://`.

---

## Security & Privacy Guarantees

- **Strict Credential Isolation**: API keys and Notion integration tokens are encrypted at rest in the main process using Electron `safeStorage` (Windows DPAPI). Keys are never returned to the renderer UI, never logged, and never written into exported Markdown, PDFs, backups, or quality reports.
- **Renderer Sandbox**: Main window runs with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, navigation blocked, and a `webRequest` allowlist restricted to `file:`, `reader:`, and `data:`.
- **Isolated Web Fetching**: URL imports render inside a separate non-persistent Chromium partition (`web-import`) that is destroyed immediately after extraction—no cookies or browsing history are retained.
- **Local-First Storage**: Documents live in per-document directories (`data/documents/<id>/`) with atomic temp-file writes, serialized per-document queues, up to 30 automatic history snapshots, and a two-step Trash bin. Original PDFs are never modified.

---

## Project Documentation & Notices

- 中文完整使用与开发文档: [README.zh-CN.md](README.zh-CN.md)
- Detailed Version History: [CHANGELOG.md](CHANGELOG.md)
- Engineering Status: [PROJECT_STATUS.md](PROJECT_STATUS.md)
- Design & Validation Notes: [AI_FORMAT_RULES.md](AI_FORMAT_RULES.md) · [APPENDIX_FILTERING.md](APPENDIX_FILTERING.md) · [SEMANTIC_FIDELITY.md](SEMANTIC_FIDELITY.md) · [BILINGUAL_REVIEW.md](BILINGUAL_REVIEW.md)
- Third-Party Attributions (Argos Translate / OPUS-MT, Mozilla Readability 0.6.0, pdfplumber, RapidOCR, etc.): [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- License: [MIT](LICENSE)
