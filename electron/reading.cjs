const {text} = require('./layout.cjs');
const {ids, marked, hash} = require('./cleanup.cjs');

// Must stay in step with backend/reading.py VERSION. A packaged build pairs one
// asar with one worker binary, so a mismatch rejects every import after extraction.
const VERSION = 7;
const normalized = value => String(value || '').replace(/[\s\u00ad•●▪◦]+/g, '').trim();
// Compare visible content, not JSON property order or editor-added defaults.
function semanticHash(node) {
  function canonical(n) {
    const result={type:n.type};
    const attrs=Object.fromEntries(Object.entries(n.attrs||{}).filter(([k,v])=>!['page','blockId','sourceIds','readingRole','sourceHeading'].includes(k)&&v!=null&&v!==false&&!(['colspan','rowspan'].includes(k)&&v===1)).sort(([a],[b])=>a.localeCompare(b)));
    if(Object.keys(attrs).length)result.attrs=attrs;
    if(n.text!==undefined)result.text=n.text;
    if(n.marks?.length)result.marks=n.marks.map(canonical).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
    if(n.content?.length){result.content=[];for(const child of n.content.map(canonical)){const prev=result.content.at(-1);if(child.type==='text'&&prev?.type==='text'&&JSON.stringify(child.marks)===JSON.stringify(prev.marks))prev.text+=child.text;else result.content.push(child);}}
    return result;
  }
  return hash(canonical(node));
}
function sourceIds(node) { return [...new Set([...ids(node), ...(node.content || []).flatMap(sourceIds)])]; }
function boxOverlap(a,b) {return a&&b&&a[0]<b[2]&&a[2]>b[0]&&a[1]<b[3]&&a[3]>b[1];}
function setAssets(node,id) {
  if(node.type==='image' && node.attrs?.src?.startsWith('assets/')) node.attrs.src=`reader://document/${id}/${node.attrs.src}`;
  (node.content||[]).forEach(n=>setAssets(n,id));
}
function mergeInline(left,right) {
  const a=text(left),b=text(right);
  if(a && b && !/\s$/.test(a) && !/^\s/.test(b) && !(a.endsWith('-')&&/^[a-z]/.test(b)) && !(/[\u3400-\u9fff]$/.test(a)&&/^[\u3400-\u9fff]/.test(b))) (left.content||=[]).push({type:'text',text:' '});
  (left.content||=[]).push(...structuredClone(right.content||[]));
  left.attrs={...left.attrs,sourceIds:[...new Set([...sourceIds(left),...sourceIds(right)])]};
}
function reflow(content, blocks) {
  const result=structuredClone(content),output=[],sources=new Map((blocks||[]).map(b=>[b.id,b]));
  let joins=0;
  for(const node of result.content||[]) {
    const prev=output.at(-1);
    const last=prev?.type==='bulletList'?prev.content?.at(-1)?.content?.at(-1):prev;
    const right=node.type==='paragraph'?node:null;
    const a=last && sourceIds(last).map(id=>sources.get(id)).filter(Boolean).at(-1);
    const b=right && sourceIds(right).map(id=>sources.get(id)).find(Boolean);
    const inProse=last?.type==='paragraph' && !['source','caption','title'].includes(last.attrs?.readingRole) && !['source','caption','title'].includes(right?.attrs?.readingRole);
    const unfinished=last && text(last).trim() && !/[.!?。！？:：;；]$/.test(text(last).trim());
    const nextItem=right && /^\s*(?:\d+[.)]|[•●▪◦])\s/.test(text(right));
    const sameFont=a&&b&&Math.abs((a.font?.size||10)-(b.font?.size||10))<1;
    const columnWrap=a&&b&&a.columns===2&&b.columns===2&&a.column===0&&b.column===1&&a.page===b.page&&a.band===b.band;
    // A table row also has a left cell and a right cell. Only a line that spans
    // the text column is prose continuing into the next column; a short label
    // such as a currency pair must never absorb the sentence beside it.
    const proseColumn=last&&text(last).trim().split(/\s+/).filter(Boolean).length>=3&&(!a.bbox||a.bbox[2]-a.bbox[0]>=120);
    const pageWrap=a&&b&&b.page===a.page+1&&(Math.abs(a.bbox?.[0]-b.bbox?.[0])<35 || a.columns===2&&a.column===1&&b.column===0);
    const continuation=sameFont&&((columnWrap&&proseColumn)||pageWrap);
    if(inProse && unfinished && !nextItem && continuation && !marked(last) && !marked(right)) {mergeInline(last,right);joins++;}
    else if(prev?.type==='bulletList' && node.type==='bulletList') prev.content.push(...node.content);
    else output.push(node);
  }
  result.content=output.length?output:[{type:'paragraph'}];
  // Reflow is structural only. Every retained character is still present.
  if(normalized(text(result))!==normalized(text(content))) throw new Error('段落重排未通过文字保留检查，原版本已保留。');
  return {content:result,joins};
}

function rebuildDocument(doc, extraction) {
  if(extraction.readingVersion!==VERSION || extraction.readingContent?.type!=='doc') throw new Error(`阅读稿生成结果无效（处理组件 v${extraction.readingVersion ?? '未知'} / 程序 v${VERSION}），原文已保留。`);
  const result=structuredClone(extraction),fresh=result.readingContent;
  setAssets(fresh,doc.id);
  const oldBlocks=new Map((doc.blocks||[]).map(b=>[b.id,b])),newBlocks=new Map(result.blocks.map(b=>[b.id,b]));
  const baseline=new Map((doc.readingBaseline||[]).map(item=>[item.key,item]));
  const previous=new Map();
  if(result.previousReadingContent?.type==='doc'){
    setAssets(result.previousReadingContent,doc.id);
    for(const n of reflow(result.previousReadingContent,doc.blocks).content.content){
      const key=sourceIds(n).join('|');
      // Only trust recovered baseline nodes that match the saved historical
      // digest exactly. AI/user changes after generation remain protected.
      if(hash(n)===baseline.get(key)?.hash)previous.set(key,semanticHash(n));
    }
  }
  // A v3 paragraph may have joined fragments from opposite columns. Preserve
  // annotations on each unchanged source fragment, not the obsolete join/order.
  const oldNodes=(doc.english?.content||[]).flatMap(node=>{
    const originals=sourceIds(node).map(id=>oldBlocks.get(id)).filter(Boolean);
    if(node.type!=='paragraph'||!marked(node)||originals.length<2||normalized(text(node))!==normalized(originals.map(b=>b.text||'').join(' ')))return [node];
    let cursor=0;const pieces=[];
    for(const block of originals){
      const span=findSpan(text(node).slice(cursor),block.text||'');if(!span)return [node];
      const part=sliceInline(node,cursor+span[0],cursor+span[1]);cursor+=span[1];
      part.attrs={...part.attrs,blockId:block.id,sourceIds:[block.id],page:block.page};pieces.push(part);
    }
    return pieces;
  }),protectedNodes=[],protectedIds=new Set();
  for(const [index,node] of oldNodes.entries()) {
    const nodeIds=sourceIds(node), originals=nodeIds.map(id=>oldBlocks.get(id)).filter(Boolean);
    if(!text(node).trim() && node.type==='paragraph') continue;
    const cnMarked=(doc.chinese?.content||[]).some(n=>sourceIds(n).some(id=>nodeIds.includes(id)) && marked(n));
    const corresponding=fresh.content.filter(n=>sourceIds(n).some(id=>{
      const block=newBlocks.get(id);return originals.some(b=>b.page===block?.page&&boxOverlap(b.bbox,block.bbox));
    }));
    const baselineEntry=baseline.get(nodeIds.join('|'));
    let changed;
    if(!originals.length || (doc.readingPreservedKeys||[]).includes(nodeIds.join('|'))) changed=true;
    else if(baselineEntry) changed=baselineEntry.semanticHash ? baselineEntry.semanticHash!==semanticHash(node) : baselineEntry.hash!==hash(node)&&previous.get(nodeIds.join('|'))!==semanticHash(node);
    else if(['paragraph','heading','bulletList','orderedList'].includes(node.type)) changed=!originals.length||normalized(text(node))!==normalized(originals.map(b=>b.text||'').join(' '));
    else if(node.type==='table') changed=corresponding.filter(n=>n.type==='table').length!==1||normalized(text(node))!==normalized(text(corresponding.find(n=>n.type==='table')||{}));
    else if(node.type==='image') changed=!originals.length||!!originals[0].asset&&!node.attrs?.src?.endsWith(originals[0].asset);
    else changed=true;
    if(marked(node)||cnMarked||changed) {
      protectedNodes.push({node:structuredClone(node),originals,index,reason:marked(node)||cnMarked?'已有批注／高亮':'已有编辑或自建内容'});
      nodeIds.forEach(id=>protectedIds.add(id));
    }
  }
  // Replace source-overlapping fresh blocks with the user's existing rich nodes.
  // Multiple protected nodes in one extracted paragraph are inserted together.
  const consumed=new Set(),output=[];
  for(const node of fresh.content) {
    const originals=sourceIds(node).map(id=>newBlocks.get(id)).filter(Boolean);
    const matches=protectedNodes.filter(p=>p.originals.some(a=>originals.some(b=>a.page===b.page&&boxOverlap(a.bbox,b.bbox))));
    if(matches.length) {
      // If a fresh paragraph spans beyond a protected source block, retaining
      // only the protected fragment would lose the rest. Split it by source text.
      let remainder=structuredClone(node);
      for(const p of matches) {
        const oldValue=p.originals.map(b=>b.text||'').join(' ').trim();
        if(!remainder)break;
        const current=text(remainder),span=findSpan(current,oldValue);
        if(span && ['paragraph','heading'].includes(remainder.type)) {
          const before=sliceInline(remainder,0,span[0]),after=sliceInline(remainder,span[1],current.length);
          if(text(before).trim())output.push(before);
          if(!consumed.has(p)){output.push(p.node);consumed.add(p);}
          remainder=after;
        } else if(['image','table'].includes(remainder.type)&&p.node.type===remainder.type || normalized(oldValue).includes(normalized(current))&&normalized(current)) {remainder=null;break;}
        // Ambiguous overlap never authorizes dropping fresh body text.
      }
      if(remainder&&text(remainder).trim())output.push(remainder);
      for(const p of matches) if(!consumed.has(p)){output.push(p.node);consumed.add(p);}
    } else output.push(node);
  }
  for(const p of protectedNodes.filter(p=>!consumed.has(p))) {
    const page=p.originals[0]?.page||p.node.attrs?.page||1;
    const top=p.originals[0]?.bbox?.[1]??Infinity;
    const next=output.findIndex(n=>{const b=newBlocks.get(sourceIds(n)[0]);return b&&(b.page>page||b.page===page&&b.bbox?.[1]>top);});
    output.splice(next<0?output.length:next,0,p.node);
  }
  fresh.content=output;
  const keptOld=(doc.blocks||[]).filter(b=>protectedIds.has(b.id)&&!newBlocks.has(b.id));
  const flow=reflow(fresh,[...result.blocks,...keptOld]);
  const audit={...result.readingAudit,joins:flow.joins,preserved:protectedNodes.map(p=>({page:p.originals[0]?.page||p.node.attrs?.page||1,text:text(p.node).slice(0,150),reason:p.reason})),generatedAt:new Date().toISOString()};
  const previousAux=(doc.auxiliary||[]).filter(a=>a.savedContent||a.restored);
  const next={...doc,...result,english:flow.content,blocks:[...result.blocks,...keptOld],readingAudit:audit,readingPage:audit.bodyPages?.[0]||1,
    auxiliary:[...result.auxiliary.map((a,i)=>({...a,id:`reading-${VERSION}-${i}`})),...previousAux],layoutQualityVersion:1,
    chineseStale:!!doc.chinese||doc.chineseStale};
  delete next.readingContent;
  delete next.previousReadingContent;
  delete next.visualAudit; // A local rebuild is not a new visual verification.
  next.readingBaseline=next.english.content.map(n=>({key:sourceIds(n).join('|'),hash:hash(n),semanticHash:semanticHash(n)}));
  next.readingPreservedKeys=protectedNodes.map(p=>sourceIds(p.node).join('|'));
  // Restore actions and future rebuilds must not silently resurrect old content.
  next.readingSourceHash=hash(next.english);
  return next;
}
function findSpan(value,query) {
  const positions=[];let normalizedValue='';
  for(let i=0;i<value.length;i++)if(!/[\s\u00ad•●▪◦]/.test(value[i])){positions.push(i);normalizedValue+=value[i];}
  const target=normalized(query);if(!target)return null;
  const start=normalizedValue.indexOf(target);
  return start<0?null:[positions[start],positions[start+target.length-1]+1];
}
function sliceInline(node,start,end) {
  const result=structuredClone(node);let offset=0;
  result.content=(result.content||[]).flatMap(child=>{const length=child.type==='text'?child.text.length:child.type==='hardBreak'?1:0;const a=Math.max(0,start-offset),b=Math.min(length,end-offset);offset+=length;return b>a?[child.type==='text'?{...child,text:child.text.slice(a,b)}:child]:[];});
  return result;
}
module.exports={VERSION,reflow,rebuildDocument,sourceIds,setAssets,normalized,sliceInline,semanticHash};
