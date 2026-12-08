// Real local report, isolated library, no API credentials and no network calls.
const {_electron:electron}=require('playwright');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const {text}=require('../electron/layout.cjs');
const ROOT=path.resolve(__dirname,'..'),DATA=path.join(ROOT,'tmp/visual-recovery',String(Date.now()));
const ID='1ff382d3-3455-47d0-9506-ac2a6fefe8be',ORIGINAL=path.join(ROOT,'release/win-unpacked/data/documents',ID);
let app,page;const errors=[];
async function launch(){const exe=process.env.READER_TEST_EXE;app=await electron.launch({executablePath:exe||require('electron'),args:exe?['--disable-gpu']:[ROOT,'--disable-gpu'],env:{...process.env,READER_DATA_DIR:DATA},timeout:60000});page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));await page.locator('.document-list').waitFor();}
(async()=>{
 await fs.mkdir(path.join(DATA,'application'),{recursive:true});await fs.writeFile(path.join(DATA,'application/ai-settings.json'),JSON.stringify({enabled:false}));
 const original=await fs.readFile(path.join(ORIGINAL,'document.json'),'utf8');await fs.cp(ORIGINAL,path.join(DATA,'documents',ID),{recursive:true});
 const seed=JSON.parse(original);assert.ok(seed.visualAudit.pages.filter(p=>p.status==='fallback').length>=10);seed.readingPage=9;seed.notes='Recovery test: keep my notes';seed.lastSnapshot=Date.now();
 await fs.writeFile(path.join(DATA,'documents',ID,'document.json'),JSON.stringify(seed));
 await launch();await page.locator(`[data-document-id="${ID}"] .document-item`).click();
 await page.locator('.reader-prose').first().waitFor({timeout:240000});await page.evaluate(()=>window.readerFlush());
 const doc=await page.evaluate(id=>window.reader.open(id),ID);
 assert.equal(doc.visualAudit.version,2);assert.equal(doc.visualAudit.requests,0);assert.equal(doc.notes,seed.notes);
 assert.deepEqual(doc.readingAudit.bodyPages,Array.from({length:15},(_,i)=>i+1));assert.deepEqual(doc.readingAudit.excludedPages.map(p=>p.page),[16,17,18,19,20]);
 assert.doesNotMatch(JSON.stringify(doc.english),/visual-original-/);assert.match(text(doc.english),/strength has anchored growth/);assert.match(text(doc.english),/The bullish CNY FX momentum/);assert.doesNotMatch(text(doc.english),/tiffany\.r\.wang@/);
 assert.ok(text(doc.english).length>25000);assert.equal(doc.aiOrganization,undefined);assert.ok((await page.evaluate(id=>window.reader.versions(id),ID)).length>=3);
 await page.waitForFunction(()=>[...document.querySelectorAll('.reader-prose img')].every(i=>i.complete&&i.naturalWidth>0));
 await page.locator('.reader-prose h1').first().evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}));await page.screenshot({path:path.join(ROOT,'output/reader-v048-china-cover.png')});
 await page.locator('.reader-prose p').filter({hasText:'The rather disappointing duration performance'}).first().evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}));await page.screenshot({path:path.join(ROOT,'output/reader-v048-china-body.png')});
 await page.evaluate(()=>window.readerFlush());const versions=await page.evaluate(id=>window.reader.versions(id),ID);const before=JSON.stringify(doc.english);await app.close();app=null;await launch();const reopened=await page.evaluate(id=>window.reader.open(id),ID);
 assert.equal(JSON.stringify(reopened.english),before);assert.deepEqual(await page.evaluate(id=>window.reader.versions(id),ID),versions);assert.equal(await fs.readFile(path.join(ORIGINAL,'document.json'),'utf8'),original);assert.deepEqual(errors,[]);
 const record={status:'pass',packaged:!!process.env.READER_TEST_EXE,errors,readingPages:doc.readingAudit.bodyPages.length,excludedPages:5,characters:text(doc.english).length,requests:0,scope:'Real report recovery on an isolated library; history, notes, restart and original-library invariance. No live AI validation.'};
 await fs.writeFile(path.join(DATA,'verification.json'),JSON.stringify(record,null,2));console.log(JSON.stringify({...record,evidence:DATA}));
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{if(app)await app.close();});
