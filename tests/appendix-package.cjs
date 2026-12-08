// Packaged import/rebuild/translation checks in an isolated library. Mock API only.
const {_electron:electron}=require('playwright');
const fs=require('node:fs/promises'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {text}=require('../electron/layout.cjs');
const ROOT=path.resolve(__dirname,'..'),VERSION=require('../package.json').version;
const DATA=path.join(ROOT,'tmp','appendix-package-'+Date.now()),LIBRARY=path.join(ROOT,'release/win-unpacked/data');
const cases=[['307b099f-a92f-49b3-849e-4071f83be89e',[11,12,13]],['4edcef26-a158-41ea-9bb4-e4ee4b68859b',[4,5,6,7,8,9,10]]];
const digest=b=>createHash('sha256').update(b).digest('hex');
const forbidden=/Disclosure Appendix|Analyst Certification|personal views are certified|conditions apply to all recipients/i;
let app,server;const requests=[],errors=[],records=[];
(async()=>{
 await fs.mkdir(path.join(DATA,'application'),{recursive:true});
 const before=[];
 for(const [id] of cases){
  before.push(digest(await fs.readFile(path.join(LIBRARY,'documents',id,'document.json'))));
  await fs.cp(path.join(LIBRARY,'documents',id),path.join(DATA,'documents',id),{recursive:true});
 }
 server=http.createServer(async(req,res)=>{
  try{
   let raw='';for await(const c of req)raw+=c;
   const body=JSON.parse(raw),content=body.messages[1].content;
   const items=JSON.parse(Array.isArray(content)?content[0].text:content);
   assert.doesNotMatch(JSON.stringify(items),forbidden);
   let value;
   if(items.pages){
    assert.deepEqual(items.pages.map(p=>p.page),[1,3]);
    assert.deepEqual(items.documentMap.map(p=>p.page),[1,3]);
    const mask=await fs.readFile(path.join(ROOT,'tmp/tests/appendix/assets/page-0001-body.png'));
    assert.equal(digest(Buffer.from(content[1].image_url.url.split(',')[1],'base64')),digest(mask));
    value={pages:items.pages.map(p=>({page:p.page,section:'Reading',issues:[],regions:p.units.map(u=>({ids:[u.id],bbox:u.bbox,role:/methodology/.test(u.text)?'heading':/^Source:/.test(u.text)?'source':'body',level:/methodology/.test(u.text)?2:0}))}))};
    requests.push({kind:'preflight',pages:items.pages.map(p=>p.page),maskedImageVerified:true});
   }else if(Array.isArray(items)){
    requests.push({kind:'translation',units:items.length});value={items:items.map(i=>({id:i.id,spans:i.spans}))};
   }else throw Error('Unexpected follow-up request');
   res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({model:'fixture',choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}],usage:{prompt_tokens:100,completion_tokens:50}}));
  }catch(e){errors.push(e.message);res.writeHead(500);res.end();}
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const launch=async()=>{
  app=await electron.launch({executablePath:path.join(ROOT,`release/v${VERSION}/win-unpacked/Local Reader.exe`),args:['--disable-gpu'],env:{...process.env,READER_DATA_DIR:DATA},timeout:60000});
  const p=await app.firstWindow();await p.waitForFunction(()=>!!window.reader);return p;
 };
 let page=await launch();
 await page.evaluate(baseUrl=>window.reader.saveAiSettings({enabled:true,provider:'custom',baseUrl,model:'fixture',visionMode:'auto',visionModel:'fixture',visionMaxPages:40,apiKey:'mock-only'}),'http://127.0.0.1:'+server.address().port);
 // Existing saved plans must be revalidated against the filtered source without
 // paying for another model pass. Formal library is never written.
 for(const [id,expected] of cases){
  const doc=await page.evaluate(id=>window.reader.rebuildReading(id),id);
  assert.deepEqual(doc.readingAudit.appendixExcludedPages,expected);
  assert.ok(!doc.blocks.some(b=>expected.includes(b.page)),JSON.stringify(doc.readingAudit.preserved));
  assert.doesNotMatch(text(doc.english),forbidden);
  assert.ok(doc.chineseStale||!doc.chinese);
  assert.ok((await page.evaluate(id=>window.reader.versions(id),id)).length);
  records.push({id,excludedPages:expected,bodyPages:doc.readingAudit.bodyPages,historySaved:true});
 }
 assert.equal(requests.length,0);
 await app.evaluate(({dialog},source)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[source]});},path.join(ROOT,'tmp/tests/appendix/fixture.pdf'));
 const imported=await page.evaluate(()=>window.reader.importFile());
 assert.deepEqual(imported.preflightAudit.excludedPages,[2]);assert.equal(imported.preflightAudit.requests,1);
 assert.doesNotMatch(text(imported.english),forbidden);assert.match(text(imported.english),/12%|3000/);
 const translated=await page.evaluate(id=>window.reader.translate(id),imported.id);
 assert.doesNotMatch(text(translated.chinese),forbidden);
 const count=requests.length,again=await page.evaluate(id=>window.reader.organize(id),imported.id);
 assert.equal(requests.length,count);assert.equal(again.preflightAudit.cachedPages,2);
 assert.deepEqual(again.preflightAudit.excludedPages,[2]);
 await app.close();app=null;page=await launch();
 const reopened=await page.evaluate(id=>window.reader.open(id),imported.id);assert.doesNotMatch(text(reopened.english),forbidden);
 for(const [i,[id]] of cases.entries())assert.equal(digest(await fs.readFile(path.join(LIBRARY,'documents',id,'document.json'))),before[i]);
 assert.deepEqual(errors,[]);
 const report={status:'pass',version:VERSION,packaged:true,scope:'Isolated real-document rebuild and synthetic mock-API import/translation/cache/restart; no paid API calls.',records,requests,errors,data:DATA};
 await fs.writeFile(path.join(ROOT,'output/appendix-package-verification.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{if(app)await app.close();server?.close();});
