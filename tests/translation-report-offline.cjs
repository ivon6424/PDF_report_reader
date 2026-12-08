// Strictly local replay. The fetch implementation below never opens a socket.
// Existing provider outputs are revalidated; only the three known failures
// receive deterministic fixture translations. This is NOT live AI acceptance.
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {AiService}=require('../electron/ai.cjs');
const ROOT=path.resolve(__dirname,'..'),SOURCE=path.join(ROOT,'release/win-unpacked/data'),DATA=path.join(ROOT,'tmp','translation-offline-'+Date.now());
(async()=>{
 const file=path.join(SOURCE,'documents/0618cb2d-4ad9-431a-925d-88a1bedec141/document.json');
 const original=await fs.readFile(file),doc=JSON.parse(original),config=JSON.parse(await fs.readFile(path.join(SOURCE,'application/ai-settings.json')));
 await fs.mkdir(DATA,{recursive:true});await fs.cp(path.join(SOURCE,'application/translation-cache'),path.join(DATA,'translation-cache'),{recursive:true});
 const fixtures=new Map(require('./fixtures/csuite-remaining-translation.json').map(f=>[f.id,f]));const requested=[];
 const service=new AiService(DATA,{decryptString:()=> 'unused-local-fixture'}, {fetch:async(_,options)=>{
  const input=JSON.parse(JSON.parse(options.body).messages[1].content);requested.push(...input);
  if(input.some(i=>!fixtures.has(i.id)||i.spans.join('')!==fixtures.get(i.id).source))return new Response('',{status:401});
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({items:input.map(i=>({id:i.id,spans:[fixtures.get(i.id).translation]}))})}}]});
 }});
 service.raw=async()=>config;
 const result=await service.translate(doc.english);
 const again=await service.translate(doc.english);
 const summary={mode:'offline-cache-and-fixtures-no-network',title:doc.title,originalPages:doc.pages.length,segments:result.segments,translated:result.translatedSegments,cachedSegments:result.cachedSegments,validation:result.validation,fixtureRequests:requested.map(i=>({id:i.id,page:i.page,source:i.spans})),unresolved:result.unresolvedSegments,pending:result.pendingSegments,replayRequests:again.requests,replayEqual:JSON.stringify(again.content)===JSON.stringify(result.content),diagnosticFile:result.diagnosticFile};
 assert.equal(crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex'),crypto.createHash('sha256').update(original).digest('hex'));
 await fs.writeFile(path.join(ROOT,'output/translation-csuite-offline-verification.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify(summary,null,2));
 assert.equal(result.translatedSegments,722);assert.equal(result.unresolvedSegments.length,0);assert.equal(again.requests,0);
})().catch(error=>{console.error(error);process.exitCode=1});
