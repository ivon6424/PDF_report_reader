"""Offline document worker. One JSON request/response per line; stdout is protocol only."""
from __future__ import annotations
import collections
import bisect
import copy
import hashlib
import html
import json
import os
import pathlib
import re
import sys
import traceback
import zipfile
from tables import TABLE_VERSION, table_repair_plan, grid_text
from layout import LAYOUT_VERSION, body_font, paragraph_groups, split_columns, is_page_art, legacy_layout, caption_figures, page_furniture, furniture_line, auxiliary_regions, auxiliary_plan, cuts_prose, text_rows, snap_to_rows
from furniture import header_candidates, repeated_band_lines
from ancillary import VERSION as CLEANUP_VERSION, digital_regions, ocr_regions, cleanup_plan
from reading import VERSION as READING_VERSION, document_profile, rich_content, contains as in_region, CAPTION, major_overlap
from visual import VERSION as VISUAL_VERSION, capture as capture_words, evidence as visual_evidence
from preflight import inspect_document, inspect_page, execute as execute_preflight
import appendix
import strips
from page_cache import visible_page
from page_images import PageImages

def emit(value):
    print(json.dumps(value, ensure_ascii=False), flush=True)

def progress(request_id, label, current, total):
    emit({"event": "progress", "id": request_id, "label": label, "current": current, "total": total})

def esc(text):
    return html.escape(str(text or ""))

def attrs(page, block, bbox=None):
    return f' data-page="{page}" data-block-id="{block}"'

def inside(box, target):
    x0, y0, x1, y1 = box
    a, b, c, d = target
    return a - 1 <= (x0 + x1) / 2 <= c + 1 and b - 1 <= (y0 + y1) / 2 <= d + 1

def warning(page, kind, text):
    return {"page": page, "kind": kind, "message": text}

def crosses_column(box, gutter, typical_size):
    """Does this object genuinely span the inferred gutter?

    A left-column chart whose right edge happens to land a few points past the
    gutter used to count as a spanning object. Its top then became a reading
    cut, which hoisted every caption above every chart on that band: two
    side-by-side exhibits came out with the second caption over the first plot.
    """
    crossing = min(box[2] - gutter, gutter - box[0])
    if crossing <= 0:
        return False
    return crossing > max(20.0, typical_size * 2, (box[2] - box[0]) * .15)


def runs_through(row, split):
    """Printed text actually continues across this vertical line.

    Two captions printed side by side share one row in the raw word stream. Such
    a row looks full-width from its outer bounds alone, and using it as the band
    boundary started the parallel band at the caption line instead of above it.
    """
    if row['x0'] >= split - 5 or row['x1'] <= split + 5:
        return False
    previous = None
    for word in sorted(row.get('words') or [], key=lambda w: w['x0']):
        if previous is not None and previous['x1'] < split < word['x0']:
            if word['x0'] - previous['x1'] > max(12, word.get('size', 10) * 2.2):
                return False
        previous = word
    return True


def parallel_bands(page, blocks, number, rows, span=45):
    """Side-by-side crops are read as whole columns, not row by row.

    Two exhibits printed next to each other share one horizontal band, so a
    plain top-to-bottom order interleaves their captions and plots. Each column
    is read down in full instead, from the caption above the plot to the source
    line below it. The band ends at the nearest full-width row above and below,
    so running prose never joins the band.
    """
    boxes = [b['bbox'] for b in blocks
             if b['page'] == number and (b['kind'] in ('figure', 'table') or b.get('role') == 'table-original')]
    bands = []
    for index, first in enumerate(boxes):
        for second in boxes[index + 1:]:
            left, right = (first, second) if first[0] <= second[0] else (second, first)
            if right[0] < left[2] + 2:
                continue
            overlap = min(left[3], right[3]) - max(left[1], right[1])
            if overlap < min(left[3] - left[1], right[3] - right[1]) * .4:
                continue
            split = (left[2] + right[0]) / 2
            top, bottom = min(left[1], right[1]), max(left[3], right[3])
            above = [r for r in rows if r['bottom'] <= top + 1 and runs_through(r, split)]
            below = [r for r in rows if r['top'] >= bottom - 1 and runs_through(r, split)]
            start = max((r['bottom'] for r in above), default=0) + 1 if above else max(0, top - span)
            end = min((r['top'] for r in below), default=page.height) - 1 if below else min(page.height, bottom + span)
            if end - start > 8:
                bands.append((start, end, split))
    return bands

def import_pdf(args, request_id):
    import pdfplumber
    import pypdfium2 as pdfium
    source = pathlib.Path(args["source"])
    output = pathlib.Path(args["output"])
    asset_dir = output / "assets"
    asset_dir.mkdir(parents=True, exist_ok=True)
    page_images = PageImages(source, output)
    pieces, pages, warnings, blocks, auxiliary = [], [], [], [], []
    word_ledger = []
    stats = {"pages": 0, "tables": 0, "figures": 0, "ocrPages": 0, "characters": 0}
    pdf = pdfium.PdfDocument(str(source))
    ocr_engine = None
    try:
        with pdfplumber.open(source) as parsed:
            if len(parsed.pages) > 2000:
                raise ValueError("文档超过 2000 页，请拆分后导入。")
            clean_pages=[]
            for number,raw in enumerate(parsed.pages,1):
                noise=[c for c in raw.chars if c.get('size',10)<2 or c['bottom']<0 or c['top']>raw.height]
                if noise:
                    auxiliary.append({'kind':'nonprinting-text','page':number,'id':f'nonprinting-{number}','text':''.join(c['text'] for c in noise),'bbox':[min(c['x0'] for c in noise),min(c['top'] for c in noise),max(c['x1'] for c in noise),max(c['bottom'] for c in noise)],'reason':'小于 2pt 的不可读辅助文字或页面外文字；原始 PDF 保留','objectOnly':True,'restored':False})
                clean_pages.append(visible_page(raw))
            # Printed control codes down the outer margin are not article text,
            # but each glyph is a real character, so the line grouper fuses them
            # into whichever paragraph shares their rows. Cutting the glyphs here
            # - before inspection, preflight and layout read the page - is the one
            # place that fixes the reading text, its translation and every later
            # check at once.
            clean_pages, strip_notes = strips.cut_all(clean_pages)
            for note in strip_notes:
                auxiliary.append({'kind': 'printed-strip', 'page': note['page'],
                    'id': f'strip-{note["page"]}-{int(note["bbox"][0])}-{int(note["bbox"][1])}',
                    'text': note['text'], 'bbox': note['bbox'],
                    'reason': '页边竖排极小字号印刷控制条；已从正文剔除，原始 PDF 保留',
                    'objectOnly': True, 'restored': False})
            if strip_notes:
                hit = sorted({note['page'] for note in strip_notes})
                warnings.append(warning(hit[0], 'printed-strip',
                    f'第 {"、".join(str(p) for p in hit)} 页页边有 {len(strip_notes)} 条竖排印刷控制条；已从正文剔除，可在核对面板查看。'))
            progress(request_id, '正在分析整份报告的正文、图表与出版信息', 0, len(clean_pages))
            inspected=appendix.apply([inspect_page(p,i+1) for i,p in enumerate(clean_pages)],args.get('preferences'))
            original_pages=clean_pages
            clean_pages=[appendix.filtered_page(p,info['excludedRegions']) for p,info in zip(clean_pages,inspected)]
            for info in inspected:
                if info['localExcluded']:
                    auxiliary.append(dict(kind='disclosure-appendix',page=info['page'],id=f'appendix-{info["page"]}',
                        text='\n'.join(u['text'] for u in info['localExcluded']),
                        bbox=[min(b[0] for b in info['excludedRegions']),min(b[1] for b in info['excludedRegions']),max(b[2] for b in info['excludedRegions']),max(b[3] for b in info['excludedRegions'])],
                        regions=info['excludedRegions'],reason='本地识别披露附录；已在 AI 预审之前分离，不进入正文整理、翻译与默认问答',restored=False))
            planned={p['page']:p for p in (args.get('preflight') or {}).get('pages',[]) if p.get('status')=='accepted'}
            profile_plans={**planned,**{p['page']:{'regions':[{'role':'legal'}]} for p in inspected if p['localExcludedPage']}}
            profile = document_profile(clean_pages, args.get('preferences'), profile_plans)
            furniture = page_furniture(clean_pages)
            repeated_band = repeated_band_lines(original_pages)
            for page_index, page in enumerate(clean_pages):
                # clean_pages already contains exact, indexed de-duplication.
                typical_size = body_font(page)
                number = page_index + 1
                word_ledger.append(capture_words(page))
                progress(request_id, f"正在转换第 {number} 页", number, len(parsed.pages))
                page_filename = f"page-{number:04d}.png"
                # Accepted, local and unreviewed pages share the same verified
                # original image. Source/renderer changes or corruption rerender.
                image = page_images.get(pdf, number)
                pages.append({"number": number, "image": f"assets/{page_filename}", "width": page.width, "height": page.height})
                stats["pages"] += 1
                info=inspected[page_index]
                info['image']=appendix.model_image(image,info,output)
                if info['localExcludedPage']:
                    image.close()
                    continue
                if info['excludedRegions']:
                    from PIL import Image
                    image.close()
                    with Image.open(output/info['image']) as masked:
                        image=masked.copy()

                rows = text_rows(page)
                def crop(box, filename):
                    # Never cut through a line of type. A half-cropped row loses
                    # its other half from the article as well, because the region
                    # is excluded from the text flow once it becomes an image.
                    snapped = snap_to_rows(box, rows, height=page.height)
                    if snapped:
                        box = snapped
                    filename = re.sub(r'[^A-Za-z0-9-]', '', args.get('assetPrefix', f'reading{READING_VERSION}')) + '-' + filename
                    x0, y0, x1, y1 = box
                    sx, sy = image.width / page.width, image.height / page.height
                    bounds = (max(0, int(x0*sx)), max(0, int(y0*sy)), min(image.width, int(x1*sx+1)), min(image.height, int(y1*sy+1)))
                    if bounds[2] > bounds[0] and bounds[3] > bounds[1]:
                        image.crop(bounds).save(asset_dir / filename)
                        return f"assets/{filename}"
                    return None

                if number in planned:
                    planned_pieces,planned_blocks,planned_aux,kept_words=execute_preflight(original_pages[page_index],number,planned[number],crop,info,repeated_band)
                    pieces.extend(planned_pieces);blocks.extend(planned_blocks);auxiliary.extend(planned_aux);word_ledger[-1]=kept_words
                    stats['characters']+=sum(len(b.get('text','')) for b in planned_blocks)
                    stats['figures']+=sum(b['kind']=='figure' for b in planned_blocks)
                    image.close()
                    continue
                chars = [c for c in page.chars if c.get("text", "").strip()]
                if len(chars) < 15:
                    if ocr_engine is None:
                        from rapidocr_onnxruntime import RapidOCR
                        ocr_engine = RapidOCR()
                    import numpy as np
                    results, _ = ocr_engine(np.array(image.convert("RGB")))
                    stats["ocrPages"] += 1
                    warnings.append(warning(number, "ocr", "扫描页已使用 OCR；文字、数字及表格需要对照原页核验。"))
                    if not results:
                        warnings.append(warning(number, "empty", "未识别到文字，已完整保留原页影像。"))
                    extras = ocr_regions(results, image.width, image.height, page.width, page.height, args.get('preferences'))
                    auxiliary.extend({**r, 'page': number, 'id': f'aux-{number}-{i}', 'restored': False} for i, r in enumerate(extras))
                    for index, result in enumerate(results or []):
                        box, text, score = result
                        bbox = [min(p[0] for p in box)*page.width/image.width, min(p[1] for p in box)*page.height/image.height,
                                max(p[0] for p in box)*page.width/image.width, max(p[1] for p in box)*page.height/image.height]
                        if any(inside(bbox, r['bbox']) for r in extras):
                            continue
                        block_id = f"p{number}-ocr-{index}"
                        pieces.append(f'<p{attrs(number, block_id)}>{esc(text)}</p>')
                        blocks.append({"id": block_id, "page": number, "kind": "ocr", "text": text, "bbox": bbox, "confidence": float(score)})
                        stats["characters"] += len(text)
                        if score < .85:
                            warnings.append(warning(number, "low-confidence", f"OCR 待核对：{text[:70]}"))
                    image.close()
                    continue

                sidebars = profile[page_index]['regions']
                auxiliary.extend({**region, 'page': number, 'id': f'aux-{number}-{i}', 'restored': False} for i, region in enumerate(sidebars))
                if profile[page_index]['role'] != 'article':
                    image.close()
                    continue
                regions, excluded = [], [r['bbox'] for r in sidebars if not r.get('imageOnly')]
                decorative = [r['bbox'] for r in sidebars if r.get('imageOnly')]
                # One list of regions from the reading profile. A proven grid is
                # rendered as a table; a region whose grid cannot be proven keeps
                # its text in the article, so nothing is ever replaced by a crop.
                tables = []
                for index, item in enumerate(profile[page_index]['fallbackTables']):
                    grid = item.get('grid')
                    if not grid:
                        if not item.get('nested'):
                            warnings.append(warning(number, 'table-text',
                                '此区域文字结构与列边界无法同时确定，已按原文保留文字；请对照原页核对表格。'))
                        continue
                    box = list(grid['bbox'])
                    block_id = f'p{number}-table-{index}'
                    spans = grid.get('spans') or {}
                    rows_html = []
                    for row_index, row in enumerate(grid['rows']):
                        tag = 'th' if row_index == 0 else 'td'
                        cells = []
                        column = 0
                        while column < len(row):
                            span = spans.get((row_index, column)) if tag == 'td' else None
                            width = span if isinstance(span, int) and span > 1 else 1
                            if tag == 'th':
                                width = 1
                            value = esc(row[column])
                            cells.append(f'<{tag}' + (f' colspan="{width}"' if width > 1 else '') + f'><p>{value}</p></{tag}>')
                            column += width
                        rows_html.append('<tr>' + ''.join(cells) + '</tr>')
                    head, body = rows_html[0], ''.join(rows_html[1:])
                    markup = (f'<table{attrs(number, block_id)}><thead>{head}</thead><tbody>{body}</tbody></table>')
                    regions.append((box[1], box[0], markup))
                    blocks.append({'id': block_id, 'page': number, 'kind': 'table', 'bbox': box,
                                   'rows': grid['rows'], 'columns': grid['columns'],
                                   'spans': [{'row': row, 'column': column, 'colspan': width}
                                             for (row, column), width in spans.items()],
                                   'sourceText': grid_text(grid['rows'])})
                    excluded.append(box)
                    tables.append(grid)
                    stats['tables'] += 1
                captions = profile[page_index].get('chartCaptions') or []
                for index, box in enumerate(profile[page_index]['charts']):
                    # A partial grid can resemble a chart. Never emit another
                    # crop over a table already retained in either form.
                    area=max(1,(box[2]-box[0])*(box[3]-box[1]))
                    if any(max(0,min(box[2],b['bbox'][2])-max(box[0],b['bbox'][0]))*max(0,min(box[3],b['bbox'][3])-max(box[1],b['bbox'][1]))>area*.15
                           for b in blocks if b['page']==number and (b['kind']=='table' or b.get('role')=='table-original')):
                        continue
                    location = crop(box, f'chart-{number}-{index}.png')
                    if location:
                        block_id = f'p{number}-chart-{index}'
                        # The caption travels with its own crop, so the pairing
                        # survives reordering and is visible to the reader.
                        caption = captions[index] if index < len(captions) else ''
                        alt = (esc(caption) + ' · ') if caption else ''
                        regions.append((box[1], box[0], f'<img{attrs(number, block_id)} src="{location}" alt="{alt}图表 · 第 {number} 页"/>'))
                        blocks.append({'id': block_id, 'page': number, 'kind': 'figure', 'bbox': list(box), 'asset': location, **({'caption': caption} if caption else {})})
                        excluded.append(box)
                        stats['figures'] += 1
                for index, item in enumerate(page.images):
                    box = (item["x0"], item["top"], item["x1"], item["bottom"])
                    if box[2]-box[0] < 35 or box[3]-box[1] < 25 or any(inside(box, ex) for ex in excluded+decorative):
                        continue
                    if is_page_art(box, page):
                        continue
                    location = crop(box, f"figure-{number}-{index}.png")
                    if location:
                        block_id = f"p{number}-figure-{index}"
                        regions.append((box[1], box[0], f'<img{attrs(number, block_id)} src="{location}" alt="图形 · 第 {number} 页"/>'))
                        blocks.append({"id": block_id, "page": number, "kind": "figure", "bbox": list(box), "asset": location})
                        stats["figures"] += 1
                        excluded.append(box)
                # Group adjacent PDF vector paths into figure crops. Retain the full
                # page as the authoritative fallback for undetected chart regions.
                shapes = []
                for item in (page.curves + page.lines + page.rects)[:2000]:
                    box = (item["x0"], item["top"], item["x1"], item["bottom"])
                    if any(inside(box, ex) for ex in excluded+decorative):
                        continue
                    area = max(0, box[2]-box[0]) * max(0, box[3]-box[1])
                    if area > page.width * page.height * .08:
                        continue
                    if item.get('object_type') == 'rect' and box[3]-box[1] < 2 and box[2]-box[0] > page.width*.6:
                        continue
                    shapes.append(box)
                groups = []
                for box in shapes:
                    matching = []
                    for gi, group in enumerate(groups):
                        a,b,c,d = group["bbox"]
                        if box[0] <= c+8 and box[2] >= a-8 and box[1] <= d+8 and box[3] >= b-8:
                            matching.append(gi)
                    if not matching:
                        groups.append({"bbox": box, "count": 1})
                        continue
                    merged = [box] + [groups[gi]["bbox"] for gi in matching]
                    count = 1 + sum(groups[gi]["count"] for gi in matching)
                    for gi in reversed(matching):
                        groups.pop(gi)
                    groups.append({"bbox": (min(b[0] for b in merged), min(b[1] for b in merged), max(b[2] for b in merged), max(b[3] for b in merged)), "count": count})
                for index, group in enumerate(groups):
                    box = group["bbox"]
                    if group["count"] < 3 or box[2]-box[0] < 90 or box[3]-box[1] < 55:
                        continue
                    box = (max(0,box[0]-24),max(0,box[1]-16),min(page.width,box[2]+24),min(page.height,box[3]+35))
                    if is_page_art(box, page):
                        continue
                    # A chart's own strokes near the crop edge can chain into a
                    # second, slightly larger box over the same plot; the extra
                    # crop then swallows the caption that sits just above it.
                    if any(major_overlap(box, b['bbox'], .4) for b in blocks
                           if b['page'] == number and b['kind'] in ('figure', 'table')):
                        continue
                    if cuts_prose(page, box, typical_size):
                        warnings.append(warning(number, 'vector-boundary', '推测图形边界穿过正文，已保留可编辑文字；请对照原页核对图形。'))
                        continue
                    location = crop(box, f"vector-{number}-{index}.png")
                    if location:
                        block_id = f"p{number}-vector-{index}"
                        regions.append((box[1], box[0], f'<img{attrs(number, block_id)} src="{location}" alt="矢量图区域 · 第 {number} 页"/>'))
                        blocks.append({"id": block_id, "page": number, "kind": "vector", "bbox": list(box), "asset": location})
                        stats["figures"] += 1
                        excluded.append(box)
                        warnings.append(warning(number, "vector", "矢量图区域已保留截图；请核对图表边界，完整版面可在原页查看。"))
                filtered = page.filter(lambda obj: obj.get("object_type") != "char" or not any(inside((obj["x0"], obj["top"], obj["x1"], obj["bottom"]), ex) for ex in excluded))
                words = filtered.extract_words(extra_attrs=["fontname", "size"], x_tolerance=2, y_tolerance=3)
                # Symbol fonts often encode a bullet as the letter "n" or "l".
                # Decode the font's role before line/paragraph grouping.
                for word in words:
                    if re.search(r'wingdings|zapfdingbats|symbol', word['fontname'], re.I) and word['text'] in ('n','l','\uf06e','\uf0b7'):
                        word['text'] = '•'
                lines = []
                for word in sorted(words, key=lambda w: (round(w["top"]/3)*3, w["x0"])):
                    matching = next((line for line in reversed(lines[-4:]) if abs(line["top"] - word["top"]) < 3), None)
                    if matching is None:
                        matching = {"top": word["top"], "words": []}
                        lines.append(matching)
                    matching["words"].append(word)
                # Keep the page's original column geometry. Re-estimating after
                # removing charts can shift a gutter into the remaining prose.
                split_lines,gutter = split_columns(lines,page.width,typical_size,gutter=profile[page_index]['gutter'],infer=False)
                multi_column = gutter is not None
                # Full-width text below a chart row starts a new reading band;
                # both charts must precede it, even when the text is indented.
                full_lines=sorted([g for g in split_lines if multi_column and g[0]['x0']<gutter-20 and g[-1]['x1']>gutter+20],key=lambda g:g[0]['top'])
                bands=[]
                for group in full_lines:
                    top,bottom=group[0]['top'],max(w['bottom'] for w in group)
                    if bands and top-bands[-1][1]<=typical_size*1.5:bands[-1][1]=max(bottom,bands[-1][1])
                    else:bands.append([top,bottom])
                # A full-width paragraph often ends with a short line. Include
                # that tail in the same band instead of mistaking it for a new
                # left column merely because it stops before the gutter.
                for band in bands:
                    anchor=next(g for g in full_lines if g[0]['top']==band[0])
                    for group in sorted(split_lines,key=lambda g:g[0]['top']):
                        top=group[0]['top']
                        if top<band[1]-1:continue
                        if top-band[1]>typical_size*.8:break
                        if abs(group[0]['x0']-anchor[0]['x0'])>12 or abs(group[0]['size']-anchor[0]['size'])>.8:break
                        if any(other is not group and abs(other[0]['top']-top)<3 for other in split_lines):break
                        band[1]=max(w['bottom'] for w in group)
                cuts=sorted(set(y for band in bands for y in band))
                if multi_column:
                    spanning=[b['bbox'] for b in blocks if b['page']==number and b['kind'] in ('table','figure','vector') and crosses_column(b['bbox'],gutter,typical_size)]
                    cuts=sorted(set(cuts+[y for box in spanning for y in (box[1],box[3])]))
                parallel=parallel_bands(page,blocks,number,rows)
                def column_of(top, x0):
                    # A parallel band carries its own gutter: the pair of crops
                    # decides where the two columns divide.
                    for start, end, split in parallel:
                        if start - 1 <= top < end:
                            return 0 if x0 < split else 1
                    return 0 if (not multi_column or x0 < gutter) else 1
                def reading_order(top, x0):
                    return (bisect.bisect_right(cuts, top), column_of(top, x0), top, x0)
                if multi_column:
                    warnings.append(warning(number, "layout", "检测到多栏或分散文本，阅读顺序需对照原页核验。"))
                text_lines = []
                for group in sorted(split_lines, key=lambda g: reading_order(g[0]['top'], g[0]['x0'])):
                    text = " ".join(w["text"] for w in group)
                    if furniture_line(text, group[0]['top'], number, furniture):
                        continue
                    sizes = collections.Counter()
                    for word in group:
                        if word['text'] not in ('•', '●', '▪', '◦'):
                            sizes[round(word['size'], 1)] += len(word['text'])
                    size = sizes.most_common(1)[0][0] if sizes else typical_size
                    spans = []
                    for word in group:
                        word_bold = 'bold' in word['fontname'].lower()
                        if spans and spans[-1][0] == word_bold:
                            spans[-1][1].append(word['text'])
                        else:
                            spans.append((word_bold, [word['text']]))
                    content = ' '.join(f'<strong>{esc(" ".join(values))}</strong>' if bold_span else esc(' '.join(values)) for bold_span, values in spans)
                    bold = sum(len(w['text']) for w in group if 'bold' in w['fontname'].lower()) > len(text)*.5
                    text_lines.append({"ids": [], "page": number, "top": group[0]["top"], "bottom": max(w["bottom"] for w in group), "x0": group[0]["x0"], "x1": max(w['x1'] for w in group), "content": content, "text": text, "size": size, "bold": bold,"column":column_of(group[0]['top'],group[0]['x0']),"band":bisect.bisect_right(cuts,group[0]['top'])})
                paragraphs = paragraph_groups(text_lines, typical_size)
                for index, paragraph in enumerate(paragraphs):
                    block_id = f"p{number}-text-{index}"
                    tag = f'h{paragraph["level"]}' if paragraph["tag"] == 'heading' else 'p'
                    content = paragraph['content']
                    if paragraph['bullet']:
                        content = re.sub(r'^(\s*(?:<strong>)?)\s*[•●▪◦]\s*', r'\1', content)
                    box = [paragraph['x0'], paragraph['top'], paragraph['x1'], paragraph['bottom']]
                    role = 'title' if any(in_region(t, box) for t in profile[page_index]['titleBoxes']) else 'caption' if CAPTION.search(paragraph['text']) else 'source' if re.match(r'^\s*(?:source|note|来源|注)\s*[:：]',paragraph['text'],re.I) else 'list' if re.match(r'^\s*\d+[.)]\s',paragraph['text']) else 'body'
                    if role == 'title': tag = 'h1'
                    heading_attr = ' data-source-heading="true"' if tag.startswith('h') else ''
                    markup = f'<{tag}{attrs(number, block_id)}{heading_attr} data-reading-role="{role}">{content}</{tag}>'
                    if paragraph['bullet']:
                        markup = f'<ul><li>{markup}</li></ul>'
                    regions.append((paragraph["top"], paragraph["x0"], markup))
                    blocks.append({"id": block_id, "page": number, "kind": "text", "role":role, "text": paragraph["text"], "font": {"size":paragraph['size'],"bold":paragraph['bold']}, "bbox": box,"column":paragraph['column'],"band":paragraph['band'],"columns":2 if multi_column else 1})
                    stats["characters"] += len(paragraph["text"])
                # Column order applies to text and images/tables together, with full-width headings first.
                regions.sort(key=lambda r: reading_order(r[0], r[1]))
                pieces.extend(region[2] for region in regions)
                if not paragraphs and not tables:
                    warnings.append(warning(number, "empty", "文字提取为空，已保留原页影像。"))
                image.close()
    finally:
        pdf.close()
    # New source IDs cannot collide with pre-upgrade IDs preserved in annotations.
    output_html = '\n'.join(pieces)
    renamed = {}
    for block in blocks:
        old = block['id']
        fingerprint=hashlib.sha256(json.dumps([block.get('bbox'),block.get('text'),block.get('rows')],sort_keys=True).encode()).hexdigest()[:12]
        renamed[old] = block['id'] = f'r{READING_VERSION}-p{block["page"]}-{block["kind"]}-{fingerprint}'
    if renamed:
        # One indexed pass instead of a full HTML scan per block: the previous
        # loop was O(blocks x html) and dominated long documents.
        output_html = re.sub(r'data-block-id="([^"]+)"', lambda m: 'data-block-id="' + renamed.get(m.group(1), m.group(1)) + '"', output_html)
    reading = rich_content(output_html)
    # Advisory only: covers and multi-line author blocks that the repeated-line
    # rules miss are reported, never removed. Confirming them is a separate,
    # reversible step (see electron/header-templates.cjs).
    candidates = header_candidates(blocks, pages)
    if candidates:
        hit_pages = sorted({c['page'] for c in candidates})
        warnings.append(warning(hit_pages[0], 'header-candidate',
            f'第 {"、".join(str(p) for p in hit_pages)} 页页顶存在疑似页眉或作者栏 {len(candidates)} 处；已保留在正文，可在核对面板确认。'))
    evidence = [visual_evidence(p, word_ledger[i], blocks, auxiliary, reading['content'], warnings) for i,p in enumerate(pages)]
    for p in evidence:
        info=inspected[p['page']-1]
        p['image']=info['image']
        p['excludedRegions']=info['excludedRegions']
        p['localExcludedPage']=info['localExcludedPage']
        if info['localExcludedPage']:
            p['risks']=[]
        if p['page'] in planned:
            p['preflightAccepted']=True
            p['risks']=[]
    body_pages = sorted(set(b['page'] for b in blocks))
    audit = {'version':READING_VERSION, 'bodyPages':body_pages,
             'appendixVersion':appendix.VERSION,'appendixExcludedPages':[p['page'] for p in inspected if p['localExcludedPage']],
             'appendixExcludedLines':sum(len(p['localExcluded']) for p in inspected),
             'excludedPages':[{'page':p['page'],'reason':p['role']} for p in profile if p['role']!='article'],
             'removed':dict(collections.Counter(r['kind'] for r in auxiliary)),
             'retained':{'textBlocks':sum(b['kind'] in ('text','ocr') for b in blocks),'tables':stats['tables'],'figures':stats['figures']},
             'checks':['document-zones','body-vetoes-staff-page','column-reading-order','repeated-publishing-objects','article-title','necessary-chart-sources','source-preserved'],
             'status':'generated', 'scope':'自动识别阅读内容；原 PDF 和附属信息可随时核对。'}
    return {"html": output_html, "readingContent": reading, "previousReadingContent":rich_content(args['previousHtml']) if args.get('previousHtml') else None, "readingVersion":READING_VERSION, "readingAudit":audit,
            "pages": pages, "warnings": warnings, "blocks": blocks, "headerCandidates": candidates, "sourceLedgerVersion":VISUAL_VERSION, "sourceLedger":evidence,
            "stats": stats, "engine": "pdfplumber + PDFium / RapidOCR", "quality": "待核对", "layoutVersion": LAYOUT_VERSION, "pageFurniture": furniture, "auxiliary": auxiliary, "tableVersion": TABLE_VERSION, "cleanupVersion": CLEANUP_VERSION}

class Translator:
    def __init__(self, model_root):
        import ctranslate2
        import sentencepiece
        root = pathlib.Path(model_root)
        candidates = list(root.rglob("sentencepiece.model"))
        if not candidates:
            raise RuntimeError("未找到英译中模型，请先运行准备环境脚本下载模型。")
        self.root = candidates[0].parent
        # Native model loaders on Windows may not accept Chinese absolute paths.
        # Loading through Python bytes preserves support for Unicode install paths.
        self.tokenizer = sentencepiece.SentencePieceProcessor(model_proto=candidates[0].read_bytes())
        files = {file.name: file.read_bytes() for file in (self.root / "model").iterdir() if file.is_file()}
        self.model = ctranslate2.Translator("local-en-zh", files=files, device="cpu", compute_type="int8", intra_threads=min(4, os.cpu_count() or 2))
        self.cache = {}

    def translate(self, text):
        if not text.strip() or not re.search(r"[A-Za-z]{2}", text):
            return text
        if text in self.cache:
            return self.cache[text]
        leading = text[:len(text)-len(text.lstrip())]
        trailing = text[len(text.rstrip()):]
        sentences = re.split(r"(?<=[.!?;])\s+(?=[A-Z0-9])|\n+", text.strip())
        chunks = []
        for sentence in sentences:
            tokens = self.tokenizer.encode(sentence, out_type=str)
            # Avoid silent model truncation on long paragraphs.
            chunks.extend(tokens[i:i+180] for i in range(0, len(tokens), 180))
        results = self.model.translate_batch(chunks, beam_size=4, max_decoding_length=512, max_input_length=0)
        output = leading + "".join(self.tokenizer.decode(r.hypotheses[0]) for r in results) + trailing
        self.cache[text] = output
        return output

TRANSLATOR = None

def numeric_tokens(text):
    text = text.replace("，", ",").replace("％", "%").replace("−", "-")
    return collections.Counter(re.findall(r"(?<![A-Za-z])[-+]?\d+(?:[,\.]\d+)*(?:%|％)?", text))

def text_content(node):
    if node.get("type") == "text":
        return node.get("text", "")
    return "".join(text_content(child) for child in node.get("content", []))

def translate_document(args, request_id):
    global TRANSLATOR
    if TRANSLATOR is None:
        progress(request_id, "正在加载本地英译中模型", 0, 1)
        TRANSLATOR = Translator(args["modelRoot"])
    document = copy.deepcopy(args["content"])
    targets = []
    def collect(node, page=1):
        page = node.get("attrs", {}).get("page") or page
        if node.get("type") in ("paragraph", "heading") and node.get("content"):
            targets.append((node, page))
        else:
            for child in node.get("content", []):
                collect(child, page)
    collect(document)
    warnings = []
    for index, (node, page) in enumerate(targets):
        source = text_content(node)
        progress(request_id, f"正在离线翻译 {index+1}/{len(targets)} 段", index+1, len(targets))
        # Preserve formatting spans. Uniform paragraphs are translated as a whole.
        leaves = node.get("content", [])
        meaningful = [child for child in leaves if child.get("type") == "text" and child.get("text", "").strip()]
        def formatting(child):
            return [mark for mark in child.get("marks", []) if mark["type"] != "annotation"]
        uniform = bool(meaningful) and all(child.get("type") == "text" for child in leaves) and all(formatting(child) == formatting(meaningful[0]) for child in meaningful)
        if uniform:
            translated = TRANSLATOR.translate(source)
            if translated:
                marks = formatting(meaningful[0])
                node["content"] = [{"type": "text", "text": translated, **({"marks": marks} if marks else {})}]
        else:
            for leaf in leaves:
                if leaf.get("type") == "text":
                    leaf["text"] = TRANSLATOR.translate(leaf["text"])
                    if "marks" in leaf:
                        leaf["marks"] = [mark for mark in leaf["marks"] if mark["type"] != "annotation"]
        target = text_content(node)
        if numeric_tokens(source) != numeric_tokens(target):
            warnings.append(warning(page, "translation-number", f"译文数字或符号存在差异，请核对：{source[:90]}"))
        if source.strip() and not target.strip():
            warnings.append(warning(page, "translation-empty", "译文为空，需重新翻译或修正。"))
    return {"content": document, "warnings": warnings, "engine": "Argos en_zh 1.9 / CTranslate2 int8", "segments": len(targets)}

def backup(args):
    root = pathlib.Path(args["root"]).resolve()
    target = pathlib.Path(args["target"])
    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for file in root.rglob("*"):
            if file.is_file() and file.name != "document.json.tmp":
                archive.write(file, file.relative_to(root).as_posix())
    return {"path": str(target)}

def restore(args):
    root = pathlib.Path(args["output"]).resolve()
    with zipfile.ZipFile(args["source"]) as archive:
        if sum(member.file_size for member in archive.infolist()) > 2_000_000_000:
            raise ValueError("备份包解压后超过 2GB，无法导入。")
        if "document.json" not in archive.namelist():
            raise ValueError("不是有效的拾页备份包。")
        for member in archive.infolist():
            if not (root/member.filename).resolve().is_relative_to(root):
                raise ValueError("备份包包含不安全的路径。")
        json.loads(archive.read("document.json"))
        archive.extractall(root)
    return {"ok": True}

def health(args):
    import pdfplumber, pypdfium2, ctranslate2, sentencepiece
    return {"ready": True, "modelReady": bool(list(pathlib.Path(args["modelRoot"]).rglob("sentencepiece.model"))), "engine": "Argos en_zh 1.9"}

def main():
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stdin.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        request = None
        try:
            request = json.loads(line)
            method, args, rid = request["method"], request.get("args", {}), request["id"]
            if method == "health":
                result = health(args)
            elif method == 'inspect':
                result = inspect_document(args,rid,progress)
            elif method == "import":
                result = import_pdf(args, rid)
            elif method == "translate":
                result = translate_document(args, rid)
            elif method == "tables":
                result = table_repair_plan(args)
            elif method == "auxiliary":
                result = auxiliary_plan(args)
            elif method == "cleanup":
                result = cleanup_plan(args)
            elif method == "layout":
                result = legacy_layout(args)
                converted = import_pdf(args, rid)
                result['figures'] = [block for block in converted['blocks'] if block['kind'] in ('vector', 'figure')]
                captions = [block for block in converted['blocks'] if block['kind'] == 'text' and re.match(r'^FIGURE\s+\d+[.:]', block['text'])]
                result['captions'] = captions
                for figure in result['figures']:
                    nearby = [c for c in captions if c['page'] == figure['page'] and abs(c['bbox'][0]-figure['bbox'][0]) < 25 and
                              0 <= figure['bbox'][1]-c['bbox'][3] < 45]
                    if nearby:
                        figure['caption'] = max(nearby, key=lambda c: c['bbox'][1])
                result['oldBlocks'] = args.get('blocks', [])
                result['stats'] = converted['stats']
                result['warnings'] = converted['warnings']
                result['auxiliaryPlan'] = auxiliary_plan(args)
            elif method == "backup":
                result = backup(args)
            elif method == "restore":
                result = restore(args)
            else:
                raise ValueError("Unknown worker operation")
            emit({"id": rid, "result": result})
        except Exception as error:
            traceback.print_exc(file=sys.stderr)
            emit({"id": request.get("id") if request else None, "error": str(error)})

if __name__ == "__main__":
    main()
