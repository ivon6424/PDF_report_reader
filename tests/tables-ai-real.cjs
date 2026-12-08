const {_electron:electron}=require('playwright');const fs=require('node:fs/promises');const path=require('node:path');const assert=require('node:assert/strict');const {plain,tableChecks}=require('../electron/ai.cjs');
const ROOT=path.resolve(__dirname,'..'),id='23567bc1-ee1c-46ed-9d09-b9d223d297a1',SOURCE=path.join(ROOT,'release/win-unpacked/data'),DATA=path.join(ROOT,'tmp','tables-real-api-'+Date.now());let app;
(async()=>{
 const raw=await fs.readFile(path.join(SOURCE,'documents',id,'document.json'),'utf8');await fs.mkdir(path.join(DATA,'application'),{recursive:true});
 for(const name of ['ai-settings.json','Local State'])await fs.copyFile(path.join(SOURCE,'application',name),path.join(DATA,'application',name));await fs.cp(path.join(SOURCE,'documents',id),path.join(DATA,'documents',id),{recursive:true});
 const exe=process.env.READER_TEST_EXE;app=await electron.launch({executablePath:exe||require('electron'),args:exe?['--disable-gpu']:[ROOT,'--disable-gpu'],env:{...process.env,READER_DATA_DIR:DATA},timeout:60000});const page=await app.firstWindow({timeout:60000});await page.waitForFunction(()=>!!window.reader);
 const doc=await page.evaluate(id=>window.reader.open(id),id);const english={type:'doc',content:doc.english.content.filter(n=>['p2-table-clean-1','p2-table-clean-2'].includes(n.attrs?.blockId))};assert.equal(english.content.length,2);tableChecks(english);
 await page.evaluate(({id,english})=>window.reader.save({id,english}),{id,english});
 const organized=await page.evaluate(id=>window.reader.organize(id),id);assert.deepEqual(organized.english,english);
 await page.exposeFunction('onTestProgress',v=>console.log(v.label));await page.evaluate(()=>window.reader.onProgress(v=>window.onTestProgress(v)));
 const translated=await page.evaluate(id=>window.reader.translate(id),id);tableChecks(translated.chinese);
 assert.deepEqual(translated.english,english);assert.equal(translated.chinese.content[0].content.length,9);assert.ok(translated.chinese.content[0].content.every(r=>r.content.length===10));assert.equal(translated.chinese.content[1].content.length,10);
 assert.match(plain(translated.chinese),/[\u4e00-\u9fff]/);assert.equal(translated.warnings.filter(w=>w.kind==='translation-numbers').length,0);
 assert.equal(await fs.readFile(path.join(SOURCE,'documents',id,'document.json'),'utf8'),raw);
 const result={status:'pass',model:translated.translation.model,scope:'Only the two reported tables, actual configured API with new format prompts',organizationBatches:organized.aiOrganization.batches,translationBatches:translated.translation.batches,translationRequests:translated.translation.requests,usage:{organization:organized.aiOrganization.usage,translation:translated.translation.usage},forecast:{rows:9,columns:10},recommendations:{rows:10,columns:2},numberWarnings:0,formalLibraryUnchanged:true};await fs.writeFile(path.join(DATA,'verification.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));console.log('Evidence:',DATA);await app.close();
})().catch(async e=>{console.error(e.message);if(app)await app.close().catch(()=>{});process.exitCode=1;});
