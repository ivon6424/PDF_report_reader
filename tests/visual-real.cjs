// Bounded live test: isolated settings/document copies, two problem pages.
const {_electron:electron}=require('playwright');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const ROOT=path.resolve(__dirname,'..'),DATA=path.join(ROOT,'tmp','visual-real',String(Date.now()));
const SOURCE=path.join(ROOT,'release/win-unpacked/data/application');
let app;
(async()=>{
 await fs.mkdir(path.join(DATA,'application'),{recursive:true});
 for(const name of ['ai-settings.json','Local State'])await fs.copyFile(path.join(SOURCE,name),path.join(DATA,'application',name));
 app=await electron.launch({executablePath:require('electron'),args:[ROOT,'--disable-gpu'],env:{...process.env,READER_DATA_DIR:DATA},timeout:60000});
 const page=await app.firstWindow();await page.waitForFunction(()=>!!window.reader);
 const settings=await page.evaluate(()=>window.reader.aiSettings());assert.equal(new URL(settings.baseUrl).hostname,'api.deepseek.com');assert.ok(settings.keyConfigured);
 await page.evaluate(s=>window.reader.saveAiSettings({...s,enabled:true,visionMode:'auto',visionModel:'deepseek-flash',visionMaxPages:2,timeoutSeconds:180}),settings);
 const capability=await page.evaluate(()=>window.reader.testVision());
 const records=[];
 for(const [label,pageNumber] of (process.env.VISUAL_TEST_REPORT==='ubs'?[['ubs',1]]:[['ubs',1],['jpm',6]])){
  const result=await app.evaluate(async({safeStorage,nativeImage},{ROOT,DATA,label,pageNumber})=>{
   const require=process.getBuiltinModule('module').createRequire(ROOT+'/package.json');
   const fs=require('node:fs/promises'),path=require('node:path');
   const {AiService}=require(path.join(ROOT,'electron/ai.cjs')),{hash}=require(path.join(ROOT,'electron/cleanup.cjs')),{sourceIds,semanticHash,setAssets}=require(path.join(ROOT,'electron/reading.cjs'));
   const folder=path.join(ROOT,'tmp/v047',label),raw=JSON.parse(await fs.readFile(path.join(folder,'conversion.json'),'utf8'));
   const id=label==='ubs'?'d6c4d59f-918f-46b7-a56f-c6e0c75d472f':'d6c4d59f-918f-46b7-a56f-c6e0c75d472e';
   const english={type:'doc',content:raw.readingContent.content.filter(n=>n.attrs?.page===pageNumber)};setAssets(english,id);
   const doc={...raw,id,title:label+' 原页视觉核对',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),english,chinese:null,comments:[],notes:'',readingPage:pageNumber,sourceType:'pdf',layoutQualityVersion:1,sourceLedger:raw.sourceLedger.filter(p=>p.page===pageNumber),readingBaseline:english.content.map(n=>({key:sourceIds(n).join('|'),hash:hash(n),semanticHash:semanticHash(n)}))};
   const ai=new AiService(path.join(DATA,'application'),safeStorage);
   const images=async p=>{const image=nativeImage.createFromBuffer(await fs.readFile(path.join(folder,p.image))),{width,height}=image.getSize(),half=Math.ceil(width/2);return [image,image.crop({x:0,y:0,width:half,height}),image.crop({x:width-half,y:0,width:half,height})].map(i=>'data:image/png;base64,'+i.toPNG().toString('base64'));};
   const output=await ai.reviewLayout(doc,images,path.join(DATA,'cache',label));
   const repeat=output.visualAudit.pages.every(p=>p.status==='accepted')?await ai.reviewLayout(output,images,path.join(DATA,'cache',label)):output;
   await fs.mkdir(path.join(DATA,'documents',id),{recursive:true});await fs.cp(path.join(folder,'assets'),path.join(DATA,'documents',id,'assets'),{recursive:true});
   await fs.writeFile(path.join(DATA,'documents',id,'document.json'),JSON.stringify(output));
   await fs.writeFile(path.join(DATA,label+'-result.json'),JSON.stringify(output));
   return {id,audit:output.visualAudit,repeat:repeat.visualAudit,text:require(path.join(ROOT,'electron/layout.cjs')).text(output.english)};
  },{ROOT,DATA,label,pageNumber});
  records.push(result);console.log(JSON.stringify({label,audit:result.audit,repeatRequests:result.repeat.requests}));
  await page.reload();await page.waitForFunction(()=>!!window.reader);await page.locator(`[data-document-id="${result.id}"] .document-item`).click();await page.locator('[data-language="english"] .reader-prose').waitFor();
  await page.waitForFunction(()=>[...document.querySelectorAll('.reader-prose img')].every(i=>i.complete&&i.naturalWidth>0));
  await page.screenshot({path:path.join(DATA,label+'-visual.png')});
 }
 await fs.writeFile(path.join(DATA,'verification.json'),JSON.stringify({capability,records},null,2));console.log('Evidence: '+DATA);
 for(const r of records){assert.equal(r.audit.pages[0].status,'accepted');assert.equal(r.repeat.requests,0);}
 assert.match(records[0].text,/We expect consumption growth to slow/);assert.doesNotMatch(records[0].text,/@ubs\.com/);
 if(records[1]){const t=records[1].text;assert.ok(t.indexOf('whether the election')<t.indexOf('Next two weeks'));assert.ok(t.indexOf('After a decision')<t.indexOf('Next two weeks'));}
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{if(app)await app.close();});
