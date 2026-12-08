const { _electron: electron }=require('playwright');
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const ROOT=path.resolve(__dirname,'..'),SOURCE=path.join(ROOT,'release/win-unpacked/data'),DATA=path.join(ROOT,'tmp','translation-report-package-'+Date.now());
const { newestExe } = require('./exe-path.cjs');
const ID='0618cb2d-4ad9-431a-925d-88a1bedec141';let app;
(async()=>{
 const verified=JSON.parse(await fs.readFile(path.join(ROOT,'output/translation-csuite-real-verification.json')));
 const original=JSON.parse(await fs.readFile(path.join(SOURCE,'documents',ID,'document.json')));
 await fs.mkdir(path.join(DATA,'application'),{recursive:true});
 await fs.cp(path.join(SOURCE,'documents',ID),path.join(DATA,'documents',ID),{recursive:true});
 for(const name of ['ai-settings.json','Local State'])await fs.copyFile(path.join(SOURCE,'application',name),path.join(DATA,'application',name));
 await fs.cp(path.join(verified.isolatedData,'application/translation-cache'),path.join(DATA,'application/translation-cache'),{recursive:true});
 app=await electron.launch({executablePath:newestExe(),args:['--disable-gpu'],env:{...process.env,READER_DATA_DIR:DATA},timeout:60000});
 const page=await app.firstWindow();await page.waitForFunction(()=>!!window.reader);
 const result=await page.evaluate(id=>window.reader.translate(id),ID);
 assert.equal(result.translation.validation.status,'passed-automatic-checks');assert.equal(result.translation.translatedSegments,722);assert.equal(result.translation.requests,0);
 assert.deepEqual(result.english,original.english);assert.equal(result.notes,original.notes);assert.equal(result.translation.pendingSegments.length,0);assert.equal(result.translation.unresolvedSegments.length,0);
 const saved=JSON.parse(await fs.readFile(path.join(DATA,'documents',ID,'document.json')));assert.deepEqual(saved.chinese,result.chinese);
 await page.locator('.document-item').first().click();await page.getByRole('button',{name:'中文译文',exact:true}).click();
 await page.locator('[data-language="chinese"] .reader-prose').waitFor();
  await page.waitForTimeout(600); // Allow the reader's saved-page restoration to settle.
  await page.locator('[data-language="chinese"] .reader-prose p').filter({hasText:'25个百分点'}).first().scrollIntoViewIfNeeded();
  await page.evaluate(()=>window.readerFlush());
 await page.screenshot({path:path.join(ROOT,'output/translation-csuite-v053.png'),timeout:15000});
 const summary={version:'0.5.3',status:'pass',data:DATA,segments:722,requests:0,sourceUnchanged:true,notesUnchanged:true,stored:true,rendered:true,validation:result.translation.validation};
 await fs.writeFile(path.join(ROOT,'output/translation-csuite-package-verification.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify(summary,null,2));
})().catch(error=>{console.error(error);process.exitCode=1}).finally(async()=>{if(app)await app.close()});
