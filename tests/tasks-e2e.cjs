const { _electron: electron } = require('playwright');
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const ROOT = path.resolve(__dirname, '..'), DATA = path.join(ROOT, 'tmp', 'tasks-e2e', String(Date.now()));
const packaged = process.env.READER_TEST_EXE, errors = [], checks = [];
let app, page, server, behavior = 'hold', requests = 0, disconnected = 0;
const content = text => ({type:'doc',content:[{type:'paragraph',content:[{type:'text',text}]}]});
async function start() {
  app = await electron.launch({ executablePath: packaged || require('electron'), args: packaged ? ['--disable-gpu'] : [ROOT,'--disable-gpu'], env:{...process.env,READER_DATA_DIR:DATA}, timeout:60000 });
  page = await app.firstWindow(); page.on('pageerror',e=>errors.push(e.message));
  await page.waitForFunction(()=>document.querySelectorAll('.document-item').length===2 && !document.querySelector('.document-item:disabled'),null,{timeout:60000});
  await page.evaluate(()=>{window.qaProgress=[];window.reader.onProgress(p=>window.qaProgress.push(p));});
}
async function open(title) { await page.locator('.document-item').filter({hasText:title}).click();await page.locator('.document-header h1').filter({hasText:title}).waitFor(); }
async function idle() { await page.waitForFunction(()=>!document.querySelector('.progress-banner'));await page.evaluate(()=>window.readerFlush()); }
async function action(name) { if(!await page.locator('.document-more').evaluate(el=>el.open))await page.locator('.document-more summary').click();await page.getByRole('button',{name,exact:true}).click(); }
async function localProgress() { await page.waitForFunction(()=>window.qaProgress.some(p=>p.taskId&&!p.remote),null,{timeout:90000}); }
async function resetProgress() { await page.evaluate(()=>window.qaProgress=[]); }
async function cancel() { await page.getByRole('button',{name:'取消任务',exact:true}).click();await idle(); }
async function read(id) { return JSON.parse(await fs.readFile(path.join(DATA,'documents',id,'document.json'),'utf8')); }
async function screenshot() {
  const png=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
  await fs.writeFile(path.join(ROOT,'output','reader-v050-background.png'),Buffer.from(png,'base64'));
}
async function main() {
  await fs.mkdir(path.join(DATA,'application'),{recursive:true});
  await fs.writeFile(path.join(DATA,'application','ai-settings.json'),JSON.stringify({enabled:false}));
  const large=path.join(DATA,'long-report.pdf');
  execFileSync(path.join(ROOT,'.venv','Scripts','python.exe'),['-c',"from reportlab.pdfgen import canvas; import sys; c=canvas.Canvas(sys.argv[1]); [(c.drawString(60,750,'Report section %d: Revenue rose 12 percent in 2025.' % i), c.drawString(60,700,'Analysis and evidence are retained in the reading document.'),c.showPage()) for i in range(1,81)]; c.save()",large]);
  for(const id of ['a','b']) {
    const folder=path.join(DATA,'documents',id);await fs.mkdir(folder,{recursive:true});
    const doc={id,title:'测试文档 '+id.toUpperCase(),createdAt:'2026-10-12T00:00:00Z',updatedAt:'2026-10-12T00:00:00Z',sourceType:id==='a'?'pdf':'markdown',sourceFile:id==='a'?'original.pdf':null,engine:'QA',english:content('Original '+id.toUpperCase()+' revenue 12% in 2025.'),chinese:content('已有译文 12%'),comments:[],chat:[],notes:'原有笔记',readingPage:1,pages:[],warnings:[],stats:{pages:80},readingVersion:5,layoutVersion:3,tableVersion:1,layoutQualityVersion:1};
    await fs.writeFile(path.join(folder,'document.json'),JSON.stringify(doc));
    if(id==='a')await fs.copyFile(large,path.join(folder,'original.pdf'));
  }
  server=http.createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;requests++;
    res.on('close',()=>{if(!res.writableEnded)disconnected++;});
    if(behavior==='hold')return;
    await new Promise(resolve=>setTimeout(resolve,350));
    const body=JSON.parse(raw),message=body.messages[1].content,items=JSON.parse(Array.isArray(message)?message[0].text:message);
    const answer=body.messages[0].content.includes('Classify the reading role')?{items:items.map(i=>({id:i.id,role:'body',confidence:'high',reason:'QA body'}))}:{groups:items.map(i=>({ids:[i.id],kind:'paragraph',level:null,unwrap:false})),issues:[]};
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({model:'qa',choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}]}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  await start();await open('测试文档 A');
  const before=await read('a');
  await action('重建阅读稿');await localProgress();
  assert.equal(await page.locator('.document-item').filter({hasText:'测试文档 B'}).isEnabled(),true);
  await open('测试文档 B');await page.locator('.ai-chat-entry').click();await page.getByRole('button',{name:'备注',exact:true}).click();
  await page.getByLabel('阅读笔记').fill('后台运行时可编辑 B');await page.evaluate(()=>window.readerFlush());
  await screenshot();await cancel();
  assert.deepEqual((await read('a')).english,before.english);assert.deepEqual((await read('a')).chinese,before.chinese);
  assert.equal((await read('b')).notes,'后台运行时可编辑 B');
  assert.equal(await page.locator('.document-header h1').textContent(),'测试文档 B');checks.push('local-rebuild-cancel-preserves-source','read-edit-other-document');console.log('Local rebuild and background editing passed');

  await resetProgress();
  await app.evaluate(({dialog},source)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[source]});},large);
  await page.getByRole('button',{name:'导入文档',exact:false}).first().click();await localProgress();await cancel();
  assert.equal((await page.evaluate(()=>window.reader.list())).length,2);
  assert.deepEqual((await fs.readdir(path.join(DATA,'documents'))).sort(),['a','b']);checks.push('local-import-cancel-removes-incomplete-folder');console.log('Local import cancellation passed');

  await open('测试文档 A');await resetProgress();await action('重新翻译');await localProgress();await cancel();
  assert.deepEqual((await read('a')).chinese,before.chinese);checks.push('offline-translation-cancel-keeps-existing-translation');

  await page.evaluate(async endpoint=>window.reader.saveAiSettings({enabled:true,provider:'custom',baseUrl:endpoint,model:'qa',visionMode:'auto',visionModel:'qa',apiKey:'fake-qa-only',timeoutSeconds:300}),`http://127.0.0.1:${server.address().port}/v1`);
  // Reload to display the settings saved through the real IPC API.
  await page.reload();await page.waitForFunction(()=>document.querySelectorAll('.document-item').length===2&&!document.querySelector('.document-item:disabled'));await open('测试文档 A');
  const count=requests;await action('AI 整理');
  for(let i=0;requests===count&&i<1200;i++)await new Promise(resolve=>setTimeout(resolve,50));assert.ok(requests>count,'AI request started');
  await assert.rejects(page.evaluate(()=>window.reader.deleteDocument('a')),/后台处理/);
  await open('测试文档 B');await cancel();
  assert.deepEqual((await read('a')).english,before.english);
  await page.waitForFunction(()=>!document.querySelector('.progress-banner'));
  assert.ok(disconnected>0,'Cancel aborts the actual HTTP connection');checks.push('ai-cancel-aborts-http','target-delete-protected','no-navigation-takeover');

  await app.evaluate(({dialog},source)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[source]});},path.join(ROOT,'tmp','tests','fixture.pdf'));
  const importCount=requests;await page.getByRole('button',{name:'导入文档',exact:false}).first().click();
  for(let i=0;requests===importCount&&i<1200;i++)await new Promise(resolve=>setTimeout(resolve,50));assert.ok(requests>importCount);
  await cancel();
  assert.equal((await page.evaluate(()=>window.reader.list())).length,2);
  assert.deepEqual((await fs.readdir(path.join(DATA,'documents'))).sort(),['a','b']);
  assert.equal(await page.locator('.document-header h1').textContent(),'测试文档 B');checks.push('import-preflight-cancel-removes-incomplete-document');

  behavior='valid';await open('测试文档 B');await action('AI 整理');await open('测试文档 A');await idle();
  assert.equal(await page.locator('.document-header h1').textContent(),'测试文档 A');
  assert.ok((await read('b')).aiOrganization);checks.push('restart-after-cancel','completion-keeps-current-document');
  assert.deepEqual(errors,[]);
  await fs.writeFile(path.join(DATA,'verification.json'),JSON.stringify({status:'pass',packaged:!!packaged,checks,errors,requests,disconnected},null,2));
  console.log(JSON.stringify({status:'pass',packaged:!!packaged,data:DATA,checks,errors,requests,disconnected}));
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{await app?.close().catch(()=>{});server?.closeAllConnections();server?.close();});
