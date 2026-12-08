"""Page-top furniture candidates.

The local rules (``layout.page_furniture``, ``layout.auxiliary_regions``) work on
repeated lines across pages. They miss the covers and the pages whose header
carries several author blocks: three or four lines, contact details, and an
issuer line whose wording differs per page. Those blocks then stay in the body.

This module only *detects* them. It never changes the article: the caller turns
the result into a warning so the reader can confirm it in the review panel.
Detection is intentionally conservative - a wrong exclusion costs more than a
missed header - hence the gates below (see tests/test_furniture.py).
"""
import re

TOP_RATIO = 0.13
EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[A-Za-z]{2,}", re.I)
PHONE = re.compile(r"\(\s*\d{2,4}\s*\)\s*\d{3,4}[-\s]\d{4}|\b\d{2,4}[-\s]\d{3,4}[-\s]\d{4}\b")
ORG = re.compile(
    r"\b(?:plc|LLC|L\.L\.C\.?|N\.A\.?|Branch|Securities|Limited|Ltd\.?|Inc\.?|S\.A\.?|GmbH|Co\.)\b"
)
DISCLOSURE = re.compile(
    r"analyst(?:\(s\))?\s+certification|important\s+(?:information|disclosure)|disclaimer"
    r"|eligible clients|regulated by|all opinions, projections|distribution of this (?:report|material)"
    r"|hereby certify|CIN\s*:|registered office",
    re.I,
)
HEADING_ROLES = {"title", "subtitle", "heading"}
WORD = re.compile(r"[A-Za-z]{2,}")


def _squash(text):
    return re.sub(r"\s+", " ", text or "").strip()


def _words(text):
    return WORD.findall(text)


def _median(values):
    ordered = sorted(v for v in values if v)
    if not ordered:
        return 0.0
    return ordered[len(ordered) // 2]


def _signature(rows, size, xs, has_email, has_phone, repeated):
    """A layout fingerprint, not an institution name: the same header geometry
    can be reused for the same report series without matching on file names."""
    return "|".join(
        [
            str(rows),
            f"{size:.1f}",
            ",".join(str(int(x)) for x in sorted(xs)),
            "1" if has_email else "0",
            "1" if has_phone else "0",
            "1" if repeated else "0",
        ]
    )


def repeated_band_lines(pages, ratio=TOP_RATIO):
    """Header/footer lines that repeat on two or more pages.

    The model labels page-top blocks it does not recognise as ``unknown``, and
    that label used to be rendered as body text - which is how a run of author
    lines ended up in the article while every other page lost it. A line that
    repeats in the same band across pages is furniture by construction, whoever
    labelled it. Returns ``{canonical text: {pages}}``.
    """
    counts = {}
    for page in pages or []:
        height = getattr(page, "height", 792) or 792
        rows = {}
        for word in page.extract_words(x_tolerance=2, y_tolerance=3):
            top = word["top"]
            if not (top < height * ratio or top > height * (1 - ratio)):
                continue
            rows.setdefault(round(top), []).append(word)
        for words in rows.values():
            text = _squash(" ".join(w["text"] for w in sorted(words, key=lambda w: w["x0"])))
            if text:
                canonical = re.sub(r"\s+\d+\s*$", "", text)
                counts[canonical] = counts.get(canonical, 0) + 1
    return {text: total for text, total in counts.items() if total >= 2}


def header_candidates(blocks, pages, top_ratio=TOP_RATIO):
    """Return page-top blocks that look like furniture, with the reason.

    ``blocks`` are the document's reading blocks (kind/role/text/bbox/font) and
    ``pages`` carries the page heights. The result is advisory only.
    """
    heights = {}
    for page in pages or []:
        number = page.get("number")
        if number is not None:
            heights[number] = page.get("height") or 792
    texts = {}
    body_sizes = {}
    listing = set()
    for block in blocks or []:
        if block.get("kind") != "text":
            continue
        text = _squash(block.get("text"))
        if text:
            texts[text] = texts.get(text, 0) + 1
        size = (block.get("font") or {}).get("size")
        if block.get("role") == "body" and size:
            body_sizes.setdefault(block.get("page"), []).append(size)
        # "Issuer + sector" entry titles (company-by-company reports) repeat the
        # same shape across pages. Three of them make a listing, not a header.
        if (
            text
            and not EMAIL.search(text)
            and not PHONE.search(text)
            and ORG.search(text)
            and len(_words(text)) <= 8
            and text.rstrip()[-1:] not in ".!?;:"
        ):
            listing.add(text)
    typical_by_page = {page: _median(sizes) for page, sizes in body_sizes.items()}
    typical_all = _median([size for sizes in body_sizes.values() for size in sizes]) or 10.0

    bands = {}
    for block in blocks or []:
        if block.get("kind") != "text":
            continue
        text = _squash(block.get("text"))
        if not text or not block.get("bbox"):
            continue
        height = heights.get(block.get("page")) or 792
        if block["bbox"][1] > height * top_ratio:
            continue
        bands.setdefault(block.get("page"), []).append((block, text))

    found = []
    for page, items in sorted(bands.items()):
        typical = typical_by_page.get(page) or typical_all
        for block, text in items:
            has_email = bool(EMAIL.search(text))
            has_phone = bool(PHONE.search(text))
            has_org = bool(ORG.search(text))
            if not (has_email or has_phone or has_org):
                continue
            if str(block.get("role") or "").lower() in HEADING_ROLES:
                continue
            size = (block.get("font") or {}).get("size") or 0
            if size and typical and size >= typical * 1.1:
                continue
            # A lowercase opening means the previous page's sentence continues
            # here. Contact lines are exempt: they legitimately start lowercase.
            if text[:1].islower() and not (has_email or has_phone):
                continue
            if DISCLOSURE.search(text):
                continue
            if text in listing and len(listing) >= 3:
                continue
            words = _words(text)
            if not has_email and not has_phone and (len(words) > 40 or text.rstrip()[-1:] in ".!?"):
                continue
            repeated = texts.get(text, 0) > 1
            reason = "邮箱/电话" if (has_email or has_phone) else "机构行"
            found.append(
                {
                    "page": page,
                    "bbox": [round(v, 1) for v in block["bbox"]],
                    "text": text[:120],
                    "reason": reason,
                    "repeated": repeated,
                    "signature": _signature(1, size or typical, [block["bbox"][0]], has_email, has_phone, repeated),
                }
            )
    return found
