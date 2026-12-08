"""Identify disclosure sections before remote processing, preserving source evidence.

Exact section headings start a scope; a bare 'Appendix' never does. Scope follows
columns and continuation pages, and stops at research/data headings or figures.
No publisher, document name, page number or fixed bottom crop is used.
"""
import hashlib
import json
import re
import statistics

VERSION = 2
START = re.compile(r'^(?:disclosures?(?: appendix)?|(?:important|regulatory|required|general)(?: research)? disclosures?|analyst(?:s[’\']?)? certification|reg\.?\s*AC|(?:legal |research )?disclaimer(?:s)?|披露附录|信息披露|重要披露|分析师(?:认证|声明)|免责声明)\s*[:：]?$', re.I)
APPENDIX = re.compile(r'^(?:appendix(?:\s+[A-Z0-9][A-Z0-9.\-]*)?|附录[一二三四五六七八九十\d]*)\s*[:：]?$', re.I)
RESEARCH = re.compile(r'^(?:(?:appendix(?:\s+[A-Z0-9][A-Z0-9.\-]*)?\s*[:：.\-]?\s*)?(?:methodology|methods?|data(?:\s+(?:appendix|sources?|definitions?))?|technical appendix|empirical results|robustness|references|bibliography)\b|(?:附录.{0,8})?(?:研究方法|数据附录|样本定义|参考文献))', re.I)
FIGURE = re.compile(r'^(?:(?:figure|fig\.?|exhibit|chart|table)\s*\d+\s*[:.：]|[图表]\s*\d+)', re.I)
SOURCE = re.compile(r'^(?:source|units?|notes?|来源|单位|注)\s*[:：]',re.I)
LEGAL = re.compile(r'disclos|disclaim|certif|\breg\.?\s*ac\b|additional information|legal|regulat|copyright|rights reserved|distribut|jurisdiction|conflict|compensation|rating|recommendation|risk warning|selling restriction|research independence|terms of use|\b(?:united states|united kingdom|european|australia|brazil|canada|china|hong kong|india|japan|korea|russia|singapore|taiwan)\b|披露|免责|法律|认证', re.I)
# Boilerplate is often set slightly larger than body text and split across lines,
# so a single line cannot decide that a disclosure section has ended. Only
# disclosure-specific vocabulary is added: generic analysis words such as
# "forecast" or "index" must never keep a disclosure section open.
BOILERPLATE = re.compile(LEGAL.pattern + r'|securit(?:y|ies)|investors?|simulation|past performance|'
                         r'intellectual property|liabilit(?:y|ies)|compliance|registered|'
                         r'terms and conditions|further information', re.I)


def value(unit):
    return re.sub(r'\s+', ' ', unit['text']).strip()


def ordered(units, width):
    # Full-width lines divide horizontal bands; within each band finish a column.
    mid = width / 2
    def lane(u):
        x0, _, x1, _ = u['bbox']
        return 0 if x1 <= mid + 8 else 1 if x0 >= mid - 8 else 2
    spans = sorted([u for u in units if lane(u) == 2], key=lambda u:u['bbox'][1])
    result, pending = [], [u for u in units if lane(u) != 2]
    for span in spans:
        before = [u for u in pending if u['bbox'][1] < span['bbox'][1] - 2]
        result.extend(sorted(before, key=lambda u:(lane(u), u['bbox'][1], u['bbox'][0])))
        taken = {u['id'] for u in before}
        pending = [u for u in pending if u['id'] not in taken]
        result.append(span)
    result.extend(sorted(pending, key=lambda u:(lane(u), u['bbox'][1], u['bbox'][0])))
    return result


def classify(pages, preferences=None):
    if (preferences or {}).get('ignoreFootnotes') is False:
        return [[] for _ in pages]
    active = False
    output = []
    recurring = {}
    for p in pages:
        for u in p['units']:
            if u['bbox'][1]<p['height']*.12 or u['bbox'][1]>p['height']*.88:
                recurring.setdefault(value(u),set()).add(p['page'])
    for page in pages:
        units = page['units']
        # Ignore running margins for section-state transitions. They are archived
        # with an otherwise fully excluded page, never used as a deletion trigger.
        def furniture(u):
            text=value(u)
            edge=u['bbox'][1]<page['height']*.12 or u['bbox'][1]>page['height']*.88
            protected=START.fullmatch(text) or APPENDIX.fullmatch(text) or RESEARCH.match(text) or FIGURE.match(text) or SOURCE.match(text)
            return edge and not protected and (len(recurring.get(text,()))>=2 or re.fullmatch(r'(?:page\s*)?\d+(?:\s*/\s*\d+)?',text,re.I))
        core = [u for u in units if not furniture(u)]
        sequence = ordered(core, page['width'])
        sizes = [u['font']['size'] for u in core if len(u['text']) > 65]
        typical = statistics.median(sizes) if sizes else 10
        removed = []
        previous_lane=None
        started_here=False
        for index, u in enumerate(sequence):
            text = value(u)
            x0,_,x1,_=u['bbox'];mid=page['width']/2
            lane=0 if x1<=mid+8 else 1 if x0>=mid-8 else 2
            if active and started_here and previous_lane in (0,1) and lane in (0,1) and lane!=previous_lane:
                # An adjacent prose column is not part of a disclosure panel
                # merely because it comes later in reading order.
                if not any(LEGAL.search(value(v)) for v in sequence[index:index+3]):active=False
            previous_lane=lane
            start = bool(START.fullmatch(text))
            if APPENDIX.fullmatch(text):
                # Appendix 1 + Analyst Certification is an explicit disclosure
                # start; Appendix 1 + data/methods is substantive content.
                following = sequence[index+1:index+5]
                start = any(START.fullmatch(value(v)) for v in following) and not any(RESEARCH.match(value(v)) or FIGURE.match(value(v)) for v in following)
            heading = len(text) < 150 and u['font']['size'] >= typical*1.25
            research = bool(RESEARCH.match(text)) and (heading or len(text)<80)
            # A disclosure paragraph set slightly larger than body text is not a
            # new section. Ending the scope needs the line itself AND its
            # continuation to be free of boilerplate, not one line alone.
            lookahead = [value(v) for v in sequence[index+1:index+5]]
            confirmed = (heading and len(text) < 110 and not BOILERPLATE.search(text)
                         and not any(BOILERPLATE.search(v) for v in lookahead))
            resume = research or bool(FIGURE.match(text)) or (confirmed and not start and not APPENDIX.fullmatch(text))
            if resume:
                active = False
            if start:
                if not active:started_here=True
                active = True
            if active:
                removed.append(u['id'])
        if core and len(removed) == len(core):
            removed = [u['id'] for u in units]
        # A scan has no verifiable line evidence. Never propagate a guessed
        # exclusion through it to subsequent pages.
        if not core:
            active = False
        output.append(removed)
    return output


def apply(pages, preferences=None):
    decisions = classify(pages, preferences)
    result = []
    for page, ids in zip(pages, decisions):
        removed = set(ids)
        excluded = [u for u in page['units'] if u['id'] in removed]
        kept = [u for u in page['units'] if u['id'] not in removed]
        boxes = [u['bbox'] for u in excluded]
        full = bool(excluded) and not kept
        if full:
            boxes = [[0, 0, page['width'], page['height']]]
        fingerprint = page['fingerprint'] if not excluded else hashlib.sha256(json.dumps([VERSION, kept, boxes], sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        result.append({**page, 'units':kept, 'fingerprint':fingerprint,
                       'appendixVersion':VERSION, 'excludedRegions':boxes,
                       'localExcluded':excluded, 'localExcludedPage':full})
    return result


def inside(box, regions):
    x, y = (box[0]+box[2])/2, (box[1]+box[3])/2
    return any(b[0]-.1 <= x <= b[2]+.1 and b[1]-.1 <= y <= b[3]+.1 for b in regions)


def filtered_page(page, regions):
    if not regions:
        return page
    return page.filter(lambda obj: not all(k in obj for k in ('x0','top','x1','bottom')) or
                       not inside([obj[k] for k in ('x0','top','x1','bottom')], regions))


def model_image(image, page, output):
    """Only the remote view is masked. Original page PNG/PDF are unchanged."""
    import pathlib
    from PIL import ImageDraw
    from page_images import PageImages
    import io
    if not page['excludedRegions'] or page['localExcludedPage']:
        return page['image']
    view = image.copy()
    draw = ImageDraw.Draw(view)
    sx, sy = view.width/page['width'], view.height/page['height']
    for x0,y0,x1,y1 in page['excludedRegions']:
        draw.rectangle((int(x0*sx),int(y0*sy),int(x1*sx+1),int(y1*sy+1)), fill='white')
    name = f'assets/page-{page["page"]:04d}-body.png'
    buffer = io.BytesIO(); view.save(buffer,format='PNG'); view.close()
    PageImages._write(pathlib.Path(output)/name,buffer.getvalue())
    return name
