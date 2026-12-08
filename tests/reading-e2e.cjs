const {_electron:electron}=require('playwright');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const ROOT=path.resolve(__dirname,'..'),DATA=path.join(ROOT,'tmp','reading-e2e',String(Date.now()));
const ID='b8680939-60bf-4383-93a8-1a832ec72eff',ORIGINAL=path.join(ROOT,'release/win-unpacked/data/documents',ID);
const packaged=process.env.READER_TEST_EXE,errors=[];
let app,page;
async function idle(){await page.waitForFunction(()=>!document.querySelector('.progress-banner'),null,{timeout:180000});await page.evaluate(()=>window.readerFlush());}
async function screenshot(name){await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));const data=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));await fs.writeFile(path.join(ROOT,'output',name),Buffer.from(data,'base64'));}
async function start(){
 app=await electron.launch({executablePath:packaged||require('electron'),args:packaged?['--disable-gpu']:[ROOT,'--disable-gpu'],env:{...process.env,READER_DATA_DIR:DATA},timeout:60000});
 page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));
 await page.locator('.document-list').waitFor();
 await page.waitForFunction(()=>/已就绪/.test(document.querySelector('.model-status')?.textContent||''),null,{timeout:60000});
}
async function main(){
 await fs.mkdir(path.join(DATA,'application'),{recursive:true});await fs.writeFile(path.join(DATA,'application/ai-settings.json'),JSON.stringify({enabled:false}));
 await fs.mkdir(path.join(DATA,'documents'),{recursive:true});await fs.cp(ORIGINAL,path.join(DATA,'documents',ID),{recursive:true});
 const original=await fs.readFile(path.join(ORIGINAL,'document.json'),'utf8');
 await start();await page.locator(`[data-document-id="${ID}"] .document-item`).click();await idle();
 const doc=await page.evaluate(id=>window.reader.open(id),ID);
 assert.equal(doc.readingVersion,5);assert.deepEqual(doc.readingAudit.bodyPages,[1,2,3,4]);assert.equal(doc.stats.figures,3);
 const figure1=doc.english.content.findIndex(n=>JSON.stringify(n).includes('Figure 1:'));
 const figure2=doc.english.content.findIndex(n=>JSON.stringify(n).includes('Figure 2:'));
 assert.ok(doc.english.content.slice(figure1+1,figure2).some(n=>n.type==='image'),'figure/caption association');
 const rendered=await page.locator('[data-language="english"] .reader-prose').innerText();
 assert.match(rendered,/US and the UK in the spotlight/);assert.match(rendered,/optimism priced into risk assets/);
 assert.doesNotMatch(rendered,/Henry Allen|Macro Strategist|7T2se3r0Ot6kwoPa|DETAILS\.|Analyst Certification|Important Disclosures/);
 assert.equal(await page.locator('.reader-prose img').count(),3);assert.equal(await page.locator('.reader-prose [data-reading-role="caption"]').count(),3);
 assert.equal(await page.locator('.reader-prose [data-reading-role="source"]').count(),3);
 await page.waitForFunction(()=>[...document.querySelectorAll('.reader-prose img')].every(i=>i.naturalWidth>0));
 await page.getByRole('button',{name:'AI 对话',exact:true}).first().click();await page.getByRole('button',{name:'显示或隐藏侧栏',exact:true}).click();
 await page.getByRole('button',{name:'文章目录',exact:true}).click();await screenshot('reader-v045-clean-start.png');
 await page.locator('.reader-prose [data-reading-role="caption"]').first().evaluate(el=>el.scrollIntoView({block:'start',behavior:'instant'}));
 await page.waitForFunction(()=>{const r=document.querySelector('.reader-prose [data-reading-role="caption"]').getBoundingClientRect();return r.top>=0&&r.top<400;});await screenshot('reader-v045-clean-charts.png');
 await page.getByRole('button',{name:'显示或隐藏侧栏',exact:true}).click();await page.getByRole('button',{name:'核对',exact:true}).click();await screenshot('reader-v045-audit.png');
 // Full regeneration is one operation, not a list of individual fixes.
 const before=rendered;
 await page.getByRole('button',{name:'从原 PDF 重建阅读稿',exact:true}).click();await idle();
 assert.equal(await page.locator('[data-language="english"] .reader-prose').innerText(),before);
 assert.ok((await page.evaluate(id=>window.reader.versions(id),ID)).length>=2);
 const exportRoot=path.join(DATA,'export');await fs.mkdir(exportRoot,{recursive:true});
 await app.evaluate(({dialog,shell},folder)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});shell.showItemInFolder=()=>{};},exportRoot);
 await page.getByRole('button',{name:'导出',exact:true}).click();await idle();
 const exported=path.join(exportRoot,(await fs.readdir(exportRoot))[0]);const files=await fs.readdir(exported),mdName=files.find(f=>f.endsWith('.md'));
 const md=await fs.readFile(path.join(exported,mdName),'utf8');
 assert.equal((md.match(/!\[/g)||[]).length,3);assert.doesNotMatch(md,/Henry Allen|7T2se3r0Ot6kwoPa|Important Disclosures/);assert.match(md,/#{2,3} Why is there so much background pessimism/);
 const deliverable=path.join(ROOT,'output','clean-report-v045');await fs.mkdir(deliverable,{recursive:true});
 await fs.copyFile(path.join(exported,mdName),path.join(deliverable,'德银市场图谱-纯净阅读稿.md'));
 await fs.cp(path.join(exported,'assets'),path.join(deliverable,'assets'),{recursive:true});
 await app.close();app=null;await start();await page.locator(`[data-document-id="${ID}"] .document-item`).click();await idle();
 assert.equal(await page.locator('[data-language="english"] .reader-prose').innerText(),before);
 assert.equal(await fs.readFile(path.join(ORIGINAL,'document.json'),'utf8'),original);assert.deepEqual(errors,[]);
 const result={status:'pass',packaged:!!packaged,data:DATA,exported:deliverable,errors,checks:['existing-v040-report-rebuilt','four-body-pages-three-charts','no-publication-fragments','complete-captions-and-sources','cross-page-prose','one-click-regeneration-idempotent','history','clean-markdown-export','restart','formal-library-unchanged']};
 await fs.writeFile(path.join(DATA,'verification.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}
main().catch(async e=>{console.error(e);if(page)await screenshot('reader-v045-failure.png').catch(()=>{});process.exitCode=1;}).finally(async()=>{if(app)await app.close().catch(()=>{});});
