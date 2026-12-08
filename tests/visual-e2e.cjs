// Packaged workflow test. HTTP is a local fixture, never an external provider.
const {_electron:electron}=require('playwright'),http=require('node:http');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const {text}=require('../electron/layout.cjs');
const ROOT=path.resolve(__dirname,'..'),DATA=path.join(ROOT,'tmp/visual-e2e',String(Date.now()));
const LIVE=path.join(ROOT,'tmp/visual-real/1791811715113'),SOURCE=path.join(ROOT,'release/win-unpacked/data/documents/57a62c97-a615-4892-b41b-d8d2774bbaa8/original.pdf');
let app,server,page,activeId;const errors=[],calls=[];
async function launch(){const exe=process.env.READER_TEST_EXE;app=await electron.launch({executablePath:exe||require('electron'),args:exe?['--disable-gpu']:[ROOT,'--disable-gpu'],env:{...process.env,READER_DATA_DIR:DATA},timeout:60000});page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));await page.waitForFunction(()=>!!window.reader);}
(async()=>{
 const cache=path.join(LIVE,'cache/ubs'),name=(await fs.readdir(cache)).find(n=>n.endsWith('.json')),plan=JSON.parse(await fs.readFile(path.join(cache,name),'utf8')).value;
 server=http.createServer(async(req,res)=>{let body='';for await(const b of req)body+=b;const input=JSON.parse(body),message=input.messages[1].content,images=Array.isArray(message)?message.filter(m=>m.type==='image_url'):[];
  const items=JSON.parse(Array.isArray(message)?message[0].text:message);let value;
  if(images.length){assert.equal(images.length,3);value=items.page===1?plan:{groups:[],issues:['Local failure fixture for non-target pages']};calls.push({kind:'vision',page:items.page});}
  else{value={groups:items.map(u=>({ids:[u.id],kind:'keep'})),issues:[]};calls.push({kind:'format'});if(activeId)await page.evaluate(id=>window.reader.save({id,readingPage:7}),activeId);}
  res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({model:'local-fixture',choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]}));
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));
 await fs.mkdir(path.join(DATA,'application'),{recursive:true});await launch();
 await page.evaluate(baseUrl=>window.reader.saveAiSettings({enabled:true,provider:'custom',baseUrl,model:'fixture',visionMode:'auto',visionModel:'fixture',visionMaxPages:1,apiKey:'fake-local-test-only'}),'http://127.0.0.1:'+server.address().port);
 await app.evaluate(({dialog},source)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[source]});},SOURCE);
 const imported=await page.evaluate(()=>window.reader.importFile());
 activeId=imported.id;
 assert.equal(imported.sourceLedgerVersion,1);assert.equal(imported.sourceLedger,undefined);assert.match(imported.sourceEvidence,/source-evidence-/);
 const result=await page.evaluate(id=>window.reader.organize(id),imported.id);
 assert.equal(result.readingPage,7,'background completion must retain the current reading position');
 assert.equal(result.visualAudit.pages[0].status,'accepted');assert.ok(result.visualAudit.pages.some(p=>p.status==='local'));assert.equal(result.sourceLedger,undefined);
 assert.match(text(result.english),/China consumer survey shows slower income growth/);assert.doesNotMatch(text(result.english),/@ubs\.com/);
 assert.equal(calls.filter(c=>c.kind==='vision'&&c.page===1).length,1);
 const again=await page.evaluate(id=>window.reader.organize(id),result.id);assert.equal(again.visualAudit.cachedPages,1);assert.equal(calls.filter(c=>c.kind==='vision'&&c.page===1).length,1);
 const marked=structuredClone(again.english),first=marked.content.find(n=>n.type==='paragraph'&&n.content?.some(n=>n.type==='text'));first.content.find(n=>n.type==='text').marks=[{type:'highlight'}];
 await page.evaluate(({id,english})=>window.reader.save({id,english}),{id:result.id,english:marked});
 const protectedDoc=await page.evaluate(id=>window.reader.organize(id),result.id);assert.equal(protectedDoc.visualAudit.pages.find(p=>p.page===1).status,'protected');assert.match(JSON.stringify(protectedDoc.english),/highlight/);
 assert.ok((await page.evaluate(id=>window.reader.versions(id),result.id)).length>=1);
 await page.reload();await page.locator(`[data-document-id="${result.id}"] .document-item`).click();await page.locator('.reader-prose').first().waitFor();
 await page.waitForFunction(()=>[...document.querySelectorAll('.reader-prose img')].every(i=>i.complete&&i.naturalWidth>0));
 await page.screenshot({path:path.join(ROOT,'output/reader-v047-workflow.png')});
 await app.close();app=null;await launch();const reopened=await page.evaluate(id=>window.reader.open(id),result.id);assert.deepEqual(reopened.visualAudit,protectedDoc.visualAudit);assert.match(JSON.stringify(reopened.english),/highlight/);
 assert.deepEqual(errors,[]);const record={status:'pass',packaged:!!process.env.READER_TEST_EXE,errors,calls,sourceEvidence:result.sourceEvidence,scope:'Local HTTP fixture using previously validated live plan. Packaged import, sidecar evidence, budget fallback, cache, highlights, history and restart; no external API calls.'};await fs.writeFile(path.join(DATA,'verification.json'),JSON.stringify(record,null,2));console.log(JSON.stringify({...record,evidence:DATA}));
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{if(app)await app.close();server?.close();});
