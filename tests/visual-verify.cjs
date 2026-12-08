// Revalidate previously obtained live plans and render them; makes no API calls.
const {_electron:electron}=require('playwright');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const {validate}=require('../electron/visual.cjs'),{text}=require('../electron/layout.cjs');
const ROOT=path.resolve(__dirname,'..'),DATA=path.resolve(process.argv[2]||'tmp/visual-real/1791811715113');let app;
(async()=>{
 const records=[];
 for(const label of ['ubs','jpm']){
  const doc=JSON.parse(await fs.readFile(path.join(DATA,label+'-result.json'),'utf8'));
  const cache=path.join(DATA,'cache',label),names=(await fs.readdir(cache)).filter(f=>f.endsWith('.json'));assert.equal(names.length,1);
  const cached=JSON.parse(await fs.readFile(path.join(cache,names[0]),'utf8')),checked=validate(doc.sourceLedger[0],cached.value);
  assert.equal(doc.visualAudit.pages[0].status,'accepted');assert.equal(text({content:checked.nodes}),text(doc.english));
  doc.updatedAt=new Date().toISOString();await fs.writeFile(path.join(DATA,'documents',doc.id,'document.json'),JSON.stringify(doc));
  records.push({label,id:doc.id,audit:doc.visualAudit,checkedText:text(doc.english)});
 }
 assert.match(records[0].checkedText,/We expect consumption growth to slow/);assert.doesNotMatch(records[0].checkedText,/@ubs\.com/);
 const t=records[1].checkedText;assert.ok(t.indexOf('whether the election')<t.indexOf('Next two weeks'));assert.ok(t.indexOf('After a decision')<t.indexOf('Next two weeks'));
 const settingsFile=path.join(DATA,'application/ai-settings.json'),settings=JSON.parse(await fs.readFile(settingsFile,'utf8'));settings.enabled=false;await fs.writeFile(settingsFile,JSON.stringify(settings));
 const exe=process.env.READER_TEST_EXE;app=await electron.launch({executablePath:exe||require('electron'),args:exe?['--disable-gpu']:[ROOT,'--disable-gpu'],env:{...process.env,READER_DATA_DIR:DATA},timeout:60000});
 const page=await app.firstWindow(),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.waitForFunction(()=>!!window.reader);
 for(const r of records){
  await page.locator(`[data-document-id="${r.id}"] .document-item`).click();await page.locator('[data-language="english"] .reader-prose').waitFor();
  await page.waitForFunction(()=>[...document.querySelectorAll('.reader-prose img')].every(i=>i.complete&&i.naturalWidth>0));
  if(r.label==='jpm')await page.locator('.reader-prose p').filter({hasText:'Three possible scenarios are:'}).first().evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));
  await page.screenshot({path:path.join(ROOT,'output',`reader-v047-${r.label}-visual.png`)});
  if(r.label==='jpm'){await page.locator('.reader-prose h2').filter({hasText:'Next two weeks:'}).first().evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));await page.screenshot({path:path.join(ROOT,'output','reader-v047-jpm-heading.png')});}
 }
 assert.deepEqual(errors,[]);
 const result={status:'pass',packaged:!!exe,errors,liveRequests:records.map(r=>({report:r.label,requests:r.audit.requests,usage:r.audit.usage})),records:records.map(({checkedText,...r})=>r),scope:'Two authorized real pages; cached live plans revalidated with final code, no additional network calls.'};
 await fs.writeFile(path.join(DATA,'verification.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({status:'pass',packaged:!!exe,liveRequests:result.liveRequests,evidence:DATA}));
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{if(app)await app.close();});
