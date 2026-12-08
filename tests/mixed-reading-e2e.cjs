const {_electron:electron}=require('playwright');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const ROOT=path.resolve(__dirname,'..'),DATA=path.join(ROOT,'tmp','mixed-reading-e2e',String(Date.now()));
const ID='57a62c97-a615-4892-b41b-d8d2774bbaa8',ORIGINAL=path.join(ROOT,'release/win-unpacked/data/documents',ID);
const JPM_ID='79bbd06a-3246-4060-9e30-260b3b37164c',JPM_ORIGINAL=path.join(ROOT,'release/win-unpacked/data/documents',JPM_ID);
const packaged=process.env.READER_TEST_EXE,errors=[];
let app,page;
async function idle(){await page.waitForFunction(()=>!document.querySelector('.progress-banner')&&!document.querySelector('.document-item:disabled'),null,{timeout:900000});await page.evaluate(()=>window.readerFlush());}
async function screenshot(name){await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));const data=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));await fs.writeFile(path.join(ROOT,'output',name),Buffer.from(data,'base64'));}
async function start(){
 app=await electron.launch({executablePath:packaged||require('electron'),args:packaged?['--disable-gpu']:[ROOT,'--disable-gpu'],env:{...process.env,READER_DATA_DIR:DATA},timeout:60000});
 page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));
 await page.waitForFunction(()=>/已就绪/.test(document.querySelector('.model-status')?.textContent||''),null,{timeout:60000});
}
async function exportDoc(name){
 const folder=path.join(DATA,'exports',name);await fs.mkdir(folder,{recursive:true});
 await app.evaluate(({dialog,shell},folder)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});shell.showItemInFolder=()=>{};},folder);
 await page.getByRole('button',{name:'导出',exact:true}).click();await idle();
 const exported=path.join(folder,(await fs.readdir(folder))[0]),files=await fs.readdir(exported),mdName=files.find(f=>f.endsWith('.md'));
 const md=await fs.readFile(path.join(exported,mdName),'utf8');
 const target=path.join(ROOT,'output','clean-report-v045',name);await fs.mkdir(target,{recursive:true});
 await fs.copyFile(path.join(exported,mdName),path.join(target,`${name}-纯净阅读稿.md`));
 await fs.cp(path.join(exported,'assets'),path.join(target,'assets'),{recursive:true});
 return md;
}
async function main(){
 await fs.mkdir(path.join(DATA,'application'),{recursive:true});await fs.writeFile(path.join(DATA,'application/ai-settings.json'),JSON.stringify({enabled:false}));
 await fs.mkdir(path.join(DATA,'documents'),{recursive:true});await fs.cp(ORIGINAL,path.join(DATA,'documents',ID),{recursive:true});
 await fs.cp(JPM_ORIGINAL,path.join(DATA,'documents',JPM_ID),{recursive:true});
 const jpmOriginal=await fs.readFile(path.join(JPM_ORIGINAL,'document.json'),'utf8');assert.equal(JSON.parse(jpmOriginal).readingVersion,3);
 const original=await fs.readFile(path.join(ORIGINAL,'document.json'),'utf8'),old=JSON.parse(original);
 assert.ok([2,3].includes(old.readingVersion));if(old.readingVersion===2)assert.ok(!old.readingAudit.bodyPages.includes(1));
 await start();await page.locator(`[data-document-id="${ID}"] .document-item`).click();await idle();
 const doc=await page.evaluate(id=>window.reader.open(id),ID);
 assert.equal(doc.readingVersion,5);assert.deepEqual(doc.readingAudit.bodyPages,[1,2,3,4,5,6,7,8]);
 assert.deepEqual(doc.comments,old.comments);assert.deepEqual(doc.chinese,old.chinese);
 const rendered=await page.locator('[data-language="english"] .reader-prose').innerText();
 for(const phrase of ['China consumer survey shows slower income growth','12M outlook: subdued income','More policy support was received','We expect consumption growth to slow in Q4','3.3%','41% / 48% / 32%'])assert.ok(rendered.includes(phrase),phrase);
 assert.doesNotMatch(rendered,/Ning Zhang|Jennifer Zhong|Grace Wang|Tao Wang|@ubs\.com/);
 assert.equal(await page.locator('.reader-prose img').count(),18);assert.equal(await page.locator('.reader-prose table').count(),1);
 await page.waitForFunction(()=>[...document.querySelectorAll('.reader-prose img')].every(i=>i.naturalWidth>0));
 await page.locator('.reader-prose').locator('h1').first().evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));await screenshot('reader-v045-ubs-restored.png');
 const md=await exportDoc('瑞银消费调查');assert.match(md,/China consumer survey shows slower income growth/);assert.doesNotMatch(md,/@ubs\.com/);
 assert.ok((await page.evaluate(id=>window.reader.versions(id),ID)).length>0);
 await app.close();app=null;await start();await page.locator(`[data-document-id="${ID}"] .document-item`).click();await idle();
 assert.equal(await page.locator('[data-language="english"] .reader-prose').innerText(),rendered);
 // Upgrade the user's existing v3 report, including its saved baseline.
 await page.locator(`[data-document-id="${JPM_ID}"] .document-item`).click();await idle();
 const current=await page.evaluate(async()=>{const docs=await window.reader.list();return window.reader.open(docs.find(d=>d.id!== '57a62c97-a615-4892-b41b-d8d2774bbaa8').id);});
 assert.equal(current.pages.length,52);assert.equal(current.readingVersion,5);assert.ok(current.stats.tables>=10);assert.ok(current.stats.figures>=80);assert.deepEqual(current.readingAudit.bodyPages,Array.from({length:45},(_,i)=>i+1));
 assert.equal(current.readingAudit.preserved.length,0,'editor defaults must not revive obsolete nodes');assert.deepEqual(current.comments,JSON.parse(jpmOriginal).comments);
 const jpmText=await page.locator('[data-language="english"] .reader-prose').innerText();
 assert.ok(jpmText.indexOf('Damp squib')<jpmText.indexOf('Figure 2: US growth'));
 assert.ok(jpmText.indexOf('we have been tracking and illustrates')<jpmText.indexOf('Figure 6: The dispersion'));
 assert.doesNotMatch(jpmText,/@jpmorgan\.com|US growthasbenilx/);
 assert.equal(await page.locator('.reader-prose li').evaluateAll(items=>items.filter(item=>/^[•●▪◦]/.test(item.textContent.trim())).length),0);
 assert.match(jpmText,/re-pricing if US data continues/); // P2 right to P3 left continuation.
 assert.match(jpmText,/fiscal scorecard we have been tracking/); // P3 left to right continuation.
 const prose=page.locator('[data-language="english"] .reader-prose');
 const scenario=await prose.locator('p').filter({hasText:'Three possible scenarios are:'}).innerText();
 assert.match(scenario,/only about one-third of LDP/);assert.match(scenario,/whether the election will be held or not remains highly uncer-tain/);
 assert.doesNotMatch(scenario,/Next two weeks|Figure 15/);
 assert.ok(jpmText.indexOf('Three possible scenarios are:')<jpmText.indexOf('After a decision on an immediate LDP'));
 assert.ok(jpmText.indexOf('After a decision on an immediate LDP')<jpmText.indexOf('Figure 15: Possible developments'));
 const heading=prose.locator('h2,h3').filter({hasText:'Next two weeks:'});assert.equal(await heading.count(),1);
 assert.match(jpmText,/Positioning should be only a temporary issue; we remain/);
 await prose.locator('p').filter({hasText:'Three possible scenarios are:'}).evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));await screenshot('reader-v045-jpm-left-column.png');
 await heading.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));await screenshot('reader-v045-jpm-right-heading.png');
 assert.ok(current.blocks.some(b=>b.page===21&&b.role==='table-original'));
 await fs.writeFile(path.join(DATA,'jpm-upgraded.json'),JSON.stringify(current));
 const jpmMd=await exportDoc('摩根大通外汇周报');assert.ok(jpmMd.indexOf('Damp squib')<jpmMd.indexOf('Figure 2: US growth'));
 await app.close();app=null;await start();await page.locator(`[data-document-id="${JPM_ID}"] .document-item`).click();await idle();
 assert.equal(await page.locator('[data-language="english"] .reader-prose').innerText(),jpmText);
 assert.equal(await fs.readFile(path.join(JPM_ORIGINAL,'document.json'),'utf8'),jpmOriginal);assert.equal(await fs.readFile(path.join(ORIGINAL,'document.json'),'utf8'),original);assert.deepEqual(errors,[]);
 const result={status:'pass',packaged:!!packaged,data:DATA,errors,checks:['existing-ubs-upgraded-cover-preserved','four-complete-cover-paragraphs','author-panel-removed','1-table-18-charts-no-false-grid','comments-and-translation-preserved','history','export','restart','52-page-jpm-v3-migration','page6-scenarios-not-interleaved','right-heading','page26-first-body-line','dense-table-original','staff-directory-removed','left-right-order','cross-column-and-page-continuations','formal-library-unchanged']};
 await fs.writeFile(path.join(DATA,'verification.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}
main().catch(async e=>{console.error(e);if(page)await screenshot('reader-v045-mixed-failure.png').catch(()=>{});process.exitCode=1;}).finally(async()=>{if(app)await app.close().catch(()=>{});});
