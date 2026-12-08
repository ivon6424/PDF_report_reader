const path=require('node:path');
const {hash}=require('./cleanup.cjs');
const visual=require('./visual.cjs');
const reading=require('./reading.cjs');
const planner=require('./preflight.cjs');
const {signatureOf}=require('./header-templates.cjs');

function guardedPages(doc){
  const guarded=visual.protectedPages(doc),blocks=new Map((doc.blocks||[]).map(b=>[b.id,b.page]));
  for(const a of doc.auxiliary||[])if(a.restored)guarded.add(a.page);
  const spans=(doc.english?.content||[]).map(n=>[n.attrs?.page,...reading.sourceIds(n).map(id=>blocks.get(id))].filter(Boolean));
  let changed=true;while(changed){changed=false;for(const pages of spans)if(pages.some(p=>guarded.has(p)))for(const p of pages)if(!guarded.has(p)){guarded.add(p);changed=true;}}
  return guarded;
}
async function extract({doc,folder,call,ai,loadImages,preferences,progress,remote=true,templates}){
  // 阶段推进由主进程维护（main.cjs 的 beginStages/enterStage）：这里只报告
  // “要开始哪一步了”，进度条才知道当前分母是页数还是批数。
  progress.enter?.('inspect');
  const source=path.join(folder,doc.sourceFile||'original.pdf'),guarded=guardedPages(doc);
  // Which pages are worth asking about. The old rule was "the top band carries
  // contact details", which described one failure mode (author blocks) rather
  // than the condition the model is actually for: the program is unsure. Three
  // signals say that, and contact lines are only one of them.
  const signatureByPage=new Map();
  const blind=[],seen=new Set();
  const push=page=>{if(!seen.has(page)){seen.add(page);blind.push(page);}};
  let columnPages=0,coverPages=0,remembered=0,requested=0;
  let audit;
  const settings=await ai.settings();
  if(remote&&settings.enabled&&visual.modelFor(settings)){
    const inspection=await call('inspect',{source,output:folder,preferences});
    const selectable=(inspection.pages||[]).filter(page=>!page.localExcludedPage);
    // A cover repeats nowhere, so no repeated-line rule can ever confirm it.
    if(selectable.length){push(selectable[0].page);coverPages=1;}
    // Two columns: a wrong split swaps whole paragraphs, and the local vote is
    // weakest exactly on the figure-heavy pages that carry them.
    for(const page of selectable)if((page.columns||1)>1){push(page.page);columnPages++;}
    // Page-top contact lines: the shape the repeated-line rules go blind on.
    for(const page of selectable){const signature=signatureOf(page);if(signature)signatureByPage.set(page.page,signature);}
    const store=templates?await templates.read():null;
    for(const [page,signature] of signatureByPage){
      // A layout accepted twice for the same series is settled locally.
      if(templates&&templates.confirmed(store,signature.signature)){remembered++;continue;}
      push(page);
    }
    requested=blind.length+remembered;
    progress.enter?.('preflight');
    audit=await ai.preflight(inspection,loadImages,path.join(folder,'preflight-cache'),preferences,progress,guarded,{onlyPages:blind});
    if(audit&&!audit.status){
      // Count only independently accepted pages: a rejected plan teaches nothing
      // about the layout, and a single acceptance may be a coincidence.
      const accepted=new Set((audit.pages||[]).filter(p=>p.status==='accepted').map(p=>p.page));
      const learned=[...accepted].map(page=>signatureByPage.get(page)).filter(Boolean);
      if(templates&&learned.length)await templates.observe(learned.map(item=>item.signature),learned[0]?.signature);
      audit.selection={candidates:requested,remembered,sent:blind.length,accepted:accepted.size,skipped:Math.max(0,(inspection.pages||[]).length-blind.length),cover:coverPages,columns:columnPages,contact:signatureByPage.size};
    }
  }else if(doc.preflightAudit){
    // Local rebuilding revalidates saved decisions against the current source.
    const inspection=await call('inspect',{source,output:folder,preferences});
    audit={...doc.preflightAudit,requests:0,cachedPages:0,usage:{prompt_tokens:0,completion_tokens:0},pages:[]};
    for(const p of inspection.pages){
      if(guarded.has(p.page)){audit.pages.push({page:p.page,status:'protected',reason:'已有编辑或跨页关联内容，保持当前阅读稿'});continue;}
      if(p.localExcludedPage){audit.pages.push({page:p.page,status:'excluded',reason:'本地识别为披露附录，跳过后续模型处理'});continue;}
      const old=doc.preflightAudit.pages.find(q=>q.page===p.page);
      try{
        if(guarded.has(p.page)||inspection.sourceHash!==doc.preflightAudit.sourceHash||old?.status!=='accepted'||old.fingerprint!==p.fingerprint)throw Error('此页使用本地提取或保留已有编辑');
        const plan={page:p.page,section:old.section,issues:[],regions:old.regions.map(({ids,role,bbox,level})=>({ids,role,bbox,level}))};
        // Re-validating a saved plan regenerates the decision record, so a
        // rebuilt document keeps the same explanation without another request.
        const decisions=[];
        audit.pages.push({...planner.validate(p,plan,preferences,decisions),cached:true,decisions});audit.cachedPages++;
      }catch(error){audit.pages.push({page:p.page,status:guarded.has(p.page)?'protected':'local',reason:error.message,decisions:old?.decisions?[...old.decisions,{scope:'page',code:'plan',verdict:'rejected',reason:error.message}]:undefined});}
    }
    audit.excludedPages=audit.pages.filter(p=>p.status==='excluded'||p.status==='accepted'&&p.regions.every(r=>planner.DROP.includes(r.role))).map(p=>p.page);
    audit.excludedRegions=audit.pages.reduce((n,p)=>n+(p.excluded||0),0);
  }
  progress.enter?.('extract');
  const result=await call('import',{source,output:folder,preferences,preflight:audit,assetPrefix:'reading-'+Date.now(),previousHtml:doc.html});
  if(audit){
    result.preflightAudit=audit;
    for(const p of audit.pages){
      if(p.status==='local')result.warnings.push({page:p.page,kind:'preflight-local',message:'结构预审未通过，保留本地阅读稿：'+p.reason});
      for(const note of p.notes||[])result.warnings.push({page:p.page,kind:'preflight-retained',message:note});
    }
  }
  return result;
}
async function finish(doc,{ai,loadImages,folder,preferences,progress}){
  if(doc.preflightAudit){
    // Already approved pages and their exclusions never re-enter model input.
    // At most two additional requests for unresolved local pages per operation.
    // The budget follows the number of page-top candidates (2..5) instead of a
    // fixed 2: those pages are where the visual check actually changes a result.
    progress.enter?.('review');
    doc=await ai.reviewLayout({...doc,readingPreferences:preferences},loadImages,path.join(folder,'visual-cache'),progress,{maxRequests:'auto'});
  }
  doc.aiOrganization={engine:doc.preflightAudit?'全文结构预审 / 原文坐标提取':'本地原文与图表提取',at:new Date().toISOString()};
  doc.engine=doc.aiOrganization.engine;
  const {sourceIds,semanticHash}=reading;
  doc.readingBaseline=doc.english.content.map(n=>({key:sourceIds(n).join('|'),hash:hash(n),semanticHash:semanticHash(n)}));
  doc.readingSourceHash=hash(doc.english);
  return doc;
}
function rebuild(doc,extraction){
  const guarded=guardedPages(doc),result=reading.rebuildDocument(doc,extraction);
  if(!guarded.size)return result;
  const oldBlocks=new Map((doc.blocks||[]).map(b=>[b.id,b.page])),newBlocks=new Map(result.blocks.map(b=>[b.id,b.page]));
  const pages=(n,blocks)=>[...new Set([n.attrs?.page,...reading.sourceIds(n).map(id=>blocks.get(id))].filter(Boolean))];
  const kept=(doc.english?.content||[]).filter(n=>pages(n,oldBlocks).some(p=>guarded.has(p)));
  const fresh=result.english.content.filter(n=>!pages(n,newBlocks).some(p=>guarded.has(p))),output=[];
  let index=0;
  for(const n of fresh){const p=Math.min(...pages(n,newBlocks));while(index<kept.length&&Math.min(...pages(kept[index],oldBlocks))<=p)output.push(structuredClone(kept[index++]));output.push(n);}
  output.push(...structuredClone(kept.slice(index)));result.english.content=output;
  result.blocks=[...result.blocks.filter(b=>!guarded.has(b.page)),...(doc.blocks||[]).filter(b=>guarded.has(b.page))];
  result.auxiliary=[...result.auxiliary.filter(a=>!guarded.has(a.page)),...(doc.auxiliary||[]).filter(a=>guarded.has(a.page))];
  result.readingAudit.bodyPages=[...new Set([...result.blocks.map(b=>b.page),...kept.flatMap(n=>pages(n,oldBlocks))])].sort((a,b)=>a-b);
  result.readingAudit.excludedPages=result.readingAudit.excludedPages.filter(p=>!guarded.has(p.page));
  if(result.readingAudit.appendixExcludedPages)result.readingAudit.appendixExcludedPages=result.readingAudit.appendixExcludedPages.filter(p=>!guarded.has(p));
  result.readingAudit.preserved=kept.map(n=>({page:pages(n,oldBlocks)[0],text:require('./layout.cjs').text(n).slice(0,150),reason:'保留整页已有阅读顺序、编辑和恢复内容'}));
  result.readingPreservedKeys=[...new Set([...result.readingPreservedKeys,...kept.map(n=>reading.sourceIds(n).join('|'))])];
  result.readingBaseline=output.map(n=>({key:reading.sourceIds(n).join('|'),hash:hash(n),semanticHash:reading.semanticHash(n)}));result.readingSourceHash=hash(result.english);
  return result;
}
module.exports={extract,finish,rebuild,guardedPages};
