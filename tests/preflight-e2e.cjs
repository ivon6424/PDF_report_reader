// Local fixture server only. No real provider or private report upload.
const {_electron:electron}=require('playwright'),http=require('node:http');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const {text}=require('../electron/layout.cjs');
const ROOT=path.resolve(__dirname,'..'),DATA=path.join(ROOT,'tmp/preflight-e2e',String(Date.now()));
const SOURCE=path.join(ROOT,'tmp/tests/preflight/fixture.pdf');
let app,server,page;const errors=[],calls=[];
function classify(p){
 const units=[...p.units].sort((a,b)=>(a.bbox[0]>300)-(b.bbox[0]>300)||a.bbox[1]-b.bbox[1]);
 const groups=[];
 for(const u of units){
  const role=p.page===2?'legal':/@|Jane/.test(u.text)?'author':/outlook|Appendix/.test(u.text)?'heading':'body';
  const prior=groups.at(-1);
  if(prior&&prior.role===role&&['legal','author'].includes(role)){prior.ids.push(u.id);prior.bbox=[Math.min(prior.bbox[0],u.bbox[0]),Math.min(prior.bbox[1],u.bbox[1]),Math.max(prior.bbox[2],u.bbox[2]),Math.max(prior.bbox[3],u.bbox[3])];}
  else groups.push({ids:[u.id],bbox:u.bbox,role,level:role==='heading'?2:0});
 }
 return {page:p.page,section:p.page===2?'Legal':p.page===3?'Methods':'Analysis',regions:groups,issues:[]};
}
async function launch(){const exe=process.env.READER_TEST_EXE;app=await electron.launch({executablePath:exe||require('electron'),args:exe?['--disable-gpu']:[ROOT,'--disable-gpu'],env:{...process.env,READER_DATA_DIR:DATA},timeout:60000});page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));await page.waitForFunction(()=>!!window.reader);}
(async()=>{
 server=http.createServer(async(req,res)=>{try{let body='';for await(const b of req)body+=b;const input=JSON.parse(body),message=input.messages[1].content;const items=JSON.parse(Array.isArray(message)?message[0].text:message);let value;
  if(items.pages){calls.push({kind:'preflight',pages:items.pages.map(p=>p.page)});assert.equal(message.length,items.pages.length+1);value={pages:items.pages.map(classify)};}
  else if(Array.isArray(items)){calls.push({kind:'translation'});assert.ok(items.every(i=>Array.isArray(i.spans)),'no redundant formatting request');assert.doesNotMatch(JSON.stringify(items),/jane@example.com|Copyright|confidential/);value={items:items.map(i=>({id:i.id,spans:i.spans}))};}
  else{calls.push({kind:'fine',page:items.page});value={groups:[],issues:['Fixture local review intentionally unresolved']};}
  res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({model:'local-fixture',choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}],usage:{prompt_tokens:100,completion_tokens:50}}));
 }catch(e){errors.push(e.message);res.writeHead(500);res.end();}});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 await fs.mkdir(path.join(DATA,'application'),{recursive:true});await launch();
 await page.evaluate(baseUrl=>window.reader.saveAiSettings({enabled:true,provider:'custom',baseUrl,model:'fixture',visionMode:'auto',visionModel:'fixture',visionMaxPages:20,apiKey:'local-test-only'}),'http://127.0.0.1:'+server.address().port);
 await app.evaluate(({dialog},source)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[source]});},SOURCE);
 const imported=await page.evaluate(()=>window.reader.importFile());
 assert.equal(imported.preflightAudit.pages.filter(p=>p.status==='accepted').length,3,JSON.stringify(imported.preflightAudit.pages.map(p=>({page:p.page,status:p.status,reason:p.reason}))));
 assert.deepEqual(imported.preflightAudit.excludedPages,[2]);assert.equal(imported.preflightAudit.requests,1);assert.equal(calls.length,1);
 assert.match(text(imported.english),/Growth is 12%/);assert.match(text(imported.english),/3000 consumers/);assert.doesNotMatch(text(imported.english),/Jane|Copyright|confidential/);
 assert.ok(text(imported.english).indexOf('Our analysis')<text(imported.english).indexOf('Right column'));
 await page.reload();await page.locator(`[data-document-id="${imported.id}"] .document-item`).click();await page.locator('.reader-prose').first().waitFor();
 await page.locator('.ai-chat-entry').click();await page.getByRole('button',{name:'核对',exact:true}).click();
 await page.getByText('全文结构预审',{exact:true}).waitFor();await page.screenshot({path:path.join(ROOT,'output/reader-v050-audit.png')});
 const translated=await page.evaluate(id=>window.reader.translate(id),imported.id);assert.equal(translated.translation.layoutBatches,0);assert.equal(calls.length,2);
 const again=await page.evaluate(id=>window.reader.organize(id),imported.id);assert.equal(again.preflightAudit.cachedPages,3);assert.equal(calls.length,2);
 const local=await page.evaluate(id=>window.reader.rebuildReading(id),imported.id);assert.equal(calls.length,2);assert.doesNotMatch(text(local.english),/Jane|Copyright/);
 const aux=local.auxiliary.find(a=>a.kind==='preflight-author');assert.ok(aux);
 const restored=await page.evaluate(({id,key})=>window.reader.restoreAuxiliary(id,key),{id:imported.id,key:aux.id});assert.match(text(restored.english),/jane@example.com/);
 const marked=structuredClone(restored.english),first=marked.content.find(n=>n.type==='paragraph'&&n.content?.some(n=>n.type==='text'));first.content.find(n=>n.type==='text').marks=[{type:'highlight'}];
 await page.evaluate(({id,english})=>window.reader.save({id,english}),{id:imported.id,english:marked});
 const protectedDoc=await page.evaluate(id=>window.reader.organize(id),imported.id);assert.equal(protectedDoc.preflightAudit.pages.find(p=>p.page===1).status,'protected');assert.match(JSON.stringify(protectedDoc.english),/highlight/);assert.match(text(protectedDoc.english),/jane@example.com/);assert.ok(text(protectedDoc.english).indexOf('Our analysis')<text(protectedDoc.english).indexOf('Right column'));assert.equal(protectedDoc.english.content.find(n=>text(n).includes('Consumer outlook')).type,'heading');
 assert.ok((await page.evaluate(id=>window.reader.versions(id),imported.id)).length);
 await page.reload();await page.locator(`[data-document-id="${imported.id}"] .document-item`).click();await page.locator('.reader-prose').first().waitFor();
 await page.screenshot({path:path.join(ROOT,'output/reader-v050-preflight.png')});
 await app.close();app=null;await launch();const reopened=await page.evaluate(id=>window.reader.open(id),imported.id);assert.match(text(reopened.english),/jane@example.com/);assert.match(JSON.stringify(reopened.english),/highlight/);
 assert.deepEqual(errors,[]);const record={status:'pass',packaged:!!process.env.READER_TEST_EXE,calls,errors,scope:'Synthetic local HTTP responses only. Import preflight, strict exclusion, translation skipping format, cache, local rebuild, restore, highlights, history, restart.'};await fs.writeFile(path.join(DATA,'verification.json'),JSON.stringify(record,null,2));console.log(JSON.stringify({...record,evidence:DATA}));
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{if(app)await app.close();server?.close();});
