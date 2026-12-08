"""Lossless inspection and deterministic execution of a checked region plan."""
import collections
import hashlib
import html
import json
import pathlib
from visual import capture, evidence
from page_cache import visible_page
from page_images import PageImages
from layout import split_columns
from tables import table_grid, grid_text
from furniture import EMAIL, PHONE
import appendix
import strips

DROP={'legal','author','publication','decoration'}

def visible(page):
    return visible_page(page)

def column_count(width,words):
    """Cheap column hint used only to decide whether a page is worth asking about.

    The reading pass infers the gutter later from the cleaned page; this runs on
    the inspection ledger and must never build the article. Two columns are the
    shape where a wrong split costs the most - whole paragraphs swap places - and
    where the local vote is least reliable on figure-heavy pages.
    """
    rows=[]
    for word in sorted(words,key=lambda w:(round(w['top']/3)*3,w['x0'])):
        row=next((r for r in reversed(rows[-6:]) if abs(r['top']-word['top'])<3),None)
        if row is None:
            row=dict(top=word['top'],bottom=word['bottom'],x0=word['x0'],x1=word['x1'],words=[])
            rows.append(row)
        row['words'].append(word)
        row['x1']=max(row['x1'],word['x1']);row['bottom']=max(row['bottom'],word['bottom'])
    if len(rows)<3:return 1
    # Office-address blocks sit in several side-by-side lanes and look exactly
    # like columns to a gutter vote. They are not prose: short lines that carry
    # a phone number or an address label must not decide a page's column count.
    kept=[]
    for row in rows:
        text=' '.join(w['text'] for w in row['words'])
        if len(text)<25 or PHONE.search(text) or EMAIL.search(text):continue
        kept.append(row)
    if len(kept)<3:return 1
    rows=kept
    sizes=sorted(w.get('size') or 10 for w in words)
    body_size=sizes[len(sizes)//2] if sizes else 10
    try:
        _,gutter=split_columns(rows,width,body_size)
    except Exception:
        return 1
    return 2 if gutter is not None else 1

def inspect_page(page,number,with_columns=False):
    page=visible(page)
    raw=evidence(dict(number=number,width=page.width,height=page.height,image=f'assets/page-{number:04d}.png'),capture(page),[],[],[],[])
    units=[]
    for i,u in enumerate(raw['units']):
        units.append(dict(id=f'p{number}l{i}',text=u['text'],bbox=u['bbox'],font=u['font'],content=u['node']['content']))
    fingerprint=hashlib.sha256(json.dumps(units,sort_keys=True,ensure_ascii=False).encode()).hexdigest()
    columns=column_count(page.width,raw['words']) if with_columns else 1
    return dict(page=number,width=page.width,height=page.height,image=raw['image'],units=units,fingerprint=fingerprint,columns=columns)

def inspect_document(args,request_id,progress):
    import pdfplumber
    import pypdfium2 as pdfium
    source=pathlib.Path(args['source']);output=pathlib.Path(args['output']);(output/'assets').mkdir(parents=True,exist_ok=True)
    images=PageImages(source,output)
    digest=images.source_hash
    # v3 adds the per-page column hint that decides preflight selection. Older
    # sidecars carry no hint, so they must not be reused as if they did.
    # v4 removes printed edge strips before the units are captured, which changes
    # every fingerprint: a v3 sidecar describes a different page text layer.
    cached=output/f'preflight-inspection-v4-{digest}.json'
    if cached.exists():
        try:
            result=json.loads(cached.read_text('utf-8'))
            pages=result['pages']
            checksum=hashlib.sha256(json.dumps(pages,sort_keys=True,ensure_ascii=False).encode()).hexdigest()
            if result.get('version')==4 and result.get('sourceHash')==digest and result.get('pagesHash')==checksum and pages and all(
                p['page']==i+1 and p['image']==f'assets/page-{i+1:04d}.png' and images.valid(i+1) for i,p in enumerate(pages)):
                return prepare_model_view(result, images, output, args.get('preferences'))
        except (OSError,ValueError,KeyError,TypeError):
            pass
    pages=[]
    with pdfplumber.open(source) as pdf:
        if len(pdf.pages)>2000:raise ValueError('文档超过 2000 页，请拆分后导入。')
        renderer=pdfium.PdfDocument(str(source))
        try:
            # Two streaming passes instead of holding every visible page at once:
            # the candidate list between them is a few small dicts per page, while
            # a retained page carries one object per glyph.
            sizes=collections.Counter()
            for p in pdf.pages:
                for char in visible(p).chars:
                    if (char.get('text') or '').strip():sizes[round(char.get('size') or 0,1)]+=1
            typical=sizes.most_common(1)[0][0] if sizes else 0
            found=strips.confirm([strips.page_strips(visible(p),typical) for p in pdf.pages],len(pdf.pages))
            for i,p in enumerate(pdf.pages):
                progress(request_id,'准备全文预审：原页与文字坐标',i+1,len(pdf.pages))
                item=inspect_page(strips.cut(visible(p),found[i]),i+1,with_columns=True);image=images.get(renderer,i+1)
                image.close();pages.append(item)
        finally:renderer.close()
    result=dict(version=4,sourceHash=digest,pages=pages,pagesHash=hashlib.sha256(json.dumps(pages,sort_keys=True,ensure_ascii=False).encode()).hexdigest())
    PageImages._write(cached,json.dumps(result,ensure_ascii=False).encode('utf-8'))
    return prepare_model_view(result, images, output, args.get('preferences'))


def prepare_model_view(result, images, output, preferences):
    pages=appendix.apply(result['pages'],preferences)
    for page in pages:
        if page['excludedRegions'] and not page['localExcludedPage']:
            image=images.read(page['page'])
            try:page['image']=appendix.model_image(image,page,output)
            finally:image.close()
    return {**result,'pages':pages,'appendixVersion':appendix.VERSION}

def execute(page,number,plan,crop,source=None,repeated=None):
    """Uses original text only. Non-content regions never enter extraction."""
    source=source or inspect_page(page,number)
    if plan.get('fingerprint')!=source['fingerprint']:raise ValueError('预审源页已改变，拒绝执行旧区域方案')
    units={u['id']:u for u in source['units']};seen=[];pieces=[];blocks=[];aux=[]
    # Carry the local column hint into the rebuilt blocks. Writing 1 here erased
    # the only record that a page was two-column, so every later check (visual
    # ranking included) saw it as single-column prose.
    columns=int(source.get('columns') or 1) if isinstance(source,dict) else 1
    repeated=repeated or {}
    def escape(v):return html.escape(str(v or ''))
    for index,r in enumerate(plan['regions']):
        selected=[units[i] for i in r['ids']];seen.extend(r['ids']);box=r['bbox'];role=r['role']
        ident=f'preflight-p{number}-r{index}'
        # ``unknown`` means "I could not tell". It must not become body text: a
        # page might keep its running author block that way while every other
        # page loses it. A line repeating in the same band on other pages is
        # furniture by construction, so it is separated instead.
        if role=='unknown' and repeated:
            lines=[u['text'].strip() for u in selected if u.get('text','').strip()]
            # Word extraction splits issuer lines differently from page to page
            # ("N.A.," vs "N. A."), so compare a stable prefix rather than the
            # whole line.
            prefixes={text[:18] for text in repeated if len(text)>=18}
            hit=any(line[:18] in prefixes for line in lines if len(line)>=18) or any(line in repeated for line in lines if len(line)<18)
            if hit:
                aux.append(dict(page=number,id=ident,kind='preflight-unknown-repeated',text='\n'.join(lines),bbox=box,reason='预审未判定，但该行在页眉/页脚带内跨页重复，按页眉处理',restored=False))
                continue
        if role in DROP:
            aux.append(dict(page=number,id=ident,kind='preflight-'+role,text='\n'.join(u['text'] for u in selected),bbox=box,reason='全文预审分类与独立排除检查通过；已跳过后续处理',restored=False))
            continue
        if role in ('figure','table'):
            # A figure stays a crop. A table is rebuilt as a grid; when its
            # columns cannot be proven the region's own text is kept instead of
            # being replaced by a picture.
            if role=='table':
                grid=table_grid(page,box)
                if grid:
                    spans=grid.get('spans') or {}
                    rows=[]
                    for row_index,row in enumerate(grid['rows']):
                        tag='th' if row_index==0 else 'td'
                        cells=[];column=0
                        while column<len(row):
                            span=spans.get((row_index,column)) if tag=='td' else None
                            width=span if isinstance(span,int) and span>1 else 1
                            if tag=='th':width=1
                            cells.append(f'<{tag}'+(f' colspan="{width}"' if width>1 else '')+f'><p>{escape(row[column])}</p></{tag}>')
                            column+=width
                        rows.append('<tr>'+''.join(cells)+'</tr>')
                    pieces.append(f'<table data-page="{number}" data-block-id="{ident}"><thead>{rows[0]}</thead><tbody>{"".join(rows[1:])}</tbody></table>')
                    blocks.append(dict(id=ident,page=number,kind='table',bbox=grid['bbox'],rows=grid['rows'],columns=grid['columns'],
                                       spans=[{'row':row,'column':column,'colspan':width} for (row,column),width in spans.items()],
                                       sourceText=grid_text(grid['rows'])))
                    continue
                for unit in selected:
                    pieces.append(f'<p data-page="{number}" data-block-id="{ident}-{unit["id"]}">{escape(unit["text"])}</p>')
                    blocks.append(dict(id=f'{ident}-{unit["id"]}',page=number,kind='text',text=unit['text'],bbox=unit['bbox'],font=unit['font'],column=index,band=0,columns=columns))
                continue
            location=crop(box,f'planned-{number}-{index}.png')
            if not location:raise ValueError('预审图表边界无法裁切')
            pieces.append(f'<img data-page="{number}" data-block-id="{ident}" src="{location}" alt="{escape("图表")} · 第 {number} 页"/>')
            blocks.append(dict(id=ident,page=number,kind='figure',role='figure',bbox=box,asset=location,sourceText='\n'.join(u['text'] for u in selected)))
            continue
        spans=[];value=''
        for u in selected:
            if value and not value.endswith(('-', ' ')):spans.append(' ');value+=' '
            for item in u['content']:
                token=escape(item['text']);spans.append(f'<strong>{token}</strong>' if item.get('marks') else token)
                value+=item['text']
        tag=f'h{r["level"]}' if role=='heading' else 'p'
        mark=' data-source-heading="true"' if role=='heading' else ''
        pieces.append(f'<{tag} data-page="{number}" data-block-id="{ident}" data-reading-role="{role}"{mark}>{"".join(spans)}</{tag}>')
        blocks.append(dict(id=ident,page=number,kind='text',role='title' if role=='heading' else role,text=value,bbox=box,font=selected[0]['font'],column=index,band=0,columns=columns))
    if len(seen)!=len(set(seen)) or set(seen)!=set(units):raise ValueError('预审内容清单覆盖不完整')
    # Kept word evidence only; excluded source material stays in the original
    # PDF, inspection sidecar and auxiliary archive, never downstream prompts.
    excluded=[r for r in plan['regions'] if r['role'] in DROP]
    def kept(w):
        x,y=(w['x0']+w['x1'])/2,(w['top']+w['bottom'])/2
        return not any(r['bbox'][0]<=x<=r['bbox'][2] and r['bbox'][1]<=y<=r['bbox'][3] for r in excluded)
    return pieces,blocks,aux,[w for w in capture(visible(page)) if kept(w) and not appendix.inside([w[k] for k in ('x0','top','x1','bottom')],source.get('excludedRegions',[]))]
