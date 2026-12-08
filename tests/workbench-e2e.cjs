const {_electron:electron}=require('playwright');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const assert=require('node:assert/strict');
const ROOT=path.resolve(__dirname,'..'),DATA=path.join(ROOT,'tmp','workbench-e2e',Date.now().toString());
const packaged=process.env.READER_TEST_EXE;
let app,page,server,behavior='valid';const errors=[],requests=[];
const p=(text,id)=>({type:'paragraph',attrs:{page:1,blockId:id},content:[{type:'text',text}]});
const fixture={id:'chat-fixture',title:'文档助手验收样本',sourceType:'markdown',createdAt:new Date().toISOString(),english:{type:'doc',content:[{type:'heading',attrs:{level:2,page:1},content:[{type:'text',text:'Research overview'}]},p('Revenue grew 12% in 2025.','p0'),p('A visual line', 'p1'),p('continues here.','p2')]},chinese:null,comments:[],notes:'Private notebook content',pages:[],warnings:[],stats:{pages:0},readingPage:1,engine:'QA'};
async function start(){
 app=await electron.launch({executablePath:packaged||require('electron'),args:packaged?['--disable-gpu']:[ROOT,'--disable-gpu'],env:{...process.env,READER_DATA_DIR:DATA},timeout:60000});
 page=await app.firstWindow();page.on('pageerror',e=>errors.push(e.message));
 await page.locator('.document-list').waitFor();
 await page.waitForFunction(()=>/已就绪|AI ·/.test(document.querySelector('.model-status')?.textContent||''),null,{timeout:60000});
}
async function screenshot(name){const bytes=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));await fs.writeFile(path.join(ROOT,'output',name),Buffer.from(bytes,'base64'));}
async function idle(){await page.waitForFunction(()=>!document.querySelector('.progress-banner'),null,{timeout:180000});await page.evaluate(()=>window.readerFlush());}
async function main(){
 await fs.mkdir(path.join(DATA,'application'),{recursive:true});
 await fs.writeFile(path.join(DATA,'application','ai-settings.json'),JSON.stringify({enabled:false}));
 const {Store}=require('../electron/store.cjs');const store=new Store(DATA);await store.init();await store.write(fixture);
 const legacy=path.join(ROOT,'release','win-unpacked','data','documents','266a692e-4037-446e-9f9c-463f1b27d4bd');
 const legacyExists=await fs.stat(legacy).then(()=>true,()=>false);
 if(legacyExists)await fs.cp(legacy,store.folder('266a692e-4037-446e-9f9c-463f1b27d4bd'),{recursive:true});
 server=http.createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw),input=JSON.parse(body.messages[1].content);requests.push({body,input});
  if(behavior==='hold'){req.on('close',()=>res.destroy());return;}
  let value;
  if(body.messages[0].content.includes('You are a document reading assistant')){
   const first=input.passages.find(p=>p.text.includes('Revenue grew'))||input.passages[0];
   value={answer:'文档指出收入在2025年增长12%。',noEvidence:false,citations:[{id:first.id,quote:behavior==='bad-citation'?'Invented quote':first.text.slice(0,35)}],edits:[]};
   if(input.action==='edit')value.edits=[{id:first.targetId,kind:'replace',spans:first.spans.map(s=>s.replace('Revenue grew 12% in 2025.','In 2025, revenue rose 12%.')),reason:'调整表达顺序，保留数字'}];
  }else if(Array.isArray(input))value={groups:input.map(u=>({ids:[u.id],kind:u.fixed?'keep':u.level?'heading':'paragraph',...(u.level?{level:u.level}:{}),unwrap:false}))};
  else value='OK';
  res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({model:'mock-document-assistant',choices:[{finish_reason:'stop',message:{content:typeof value==='string'?value:JSON.stringify(value)}}],usage:{prompt_tokens:100,completion_tokens:50}}));
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));
 await start();
 await page.getByRole('button',{name:'文档助手验收样本',exact:false}).click();await idle();
 assert.equal(await page.locator('.reader-prose').getAttribute('contenteditable'),'false');
 await page.evaluate(async endpoint=>{await window.reader.saveAiSettings({enabled:true,provider:'custom',baseUrl:endpoint,model:'mock',apiKey:'fake-workbench-key'});},'http://127.0.0.1:'+server.address().port);
 await page.getByRole('button',{name:'设置与备份',exact:true}).click();await page.getByRole('button',{name:'关闭设置',exact:true}).click();
 // Refresh renderer public config without changing any real library.
 await page.reload();await page.locator('.document-list').waitFor();await page.getByRole('button',{name:'文档助手验收样本',exact:false}).click();await idle();
 await page.getByRole('button',{name:'AI 对话',exact:true}).first().click();
 await page.getByLabel('AI 对话输入').fill('解释收入变化');await page.getByRole('button',{name:'发送',exact:true}).click();await idle();
 assert.match(await page.locator('.chat-message.assistant').innerText(),/增长12%/);assert.equal(await page.locator('.chat-citations button').count(),1);
 assert.doesNotMatch(JSON.stringify(requests[0].input),/Private notebook/);
 await page.locator('.chat-citations button').click();await page.locator('.citation-focus').waitFor();
 await screenshot('reader-v040-chat.png');
 await page.getByLabel('对话操作').selectOption('edit');await page.getByLabel('AI 对话输入').fill('改善收入段落的表达');await page.getByRole('button',{name:'发送',exact:true}).click();await idle();
 assert.match(await page.locator('.reader-prose').innerText(),/Revenue grew/);
 await page.getByRole('button',{name:'应用所选修改',exact:true}).click();await idle();assert.match(await page.locator('.reader-prose').innerText(),/In 2025, revenue rose 12%/);
 await page.getByRole('button',{name:'撤销本次修改',exact:true}).click();await idle();assert.match(await page.locator('.reader-prose').innerText(),/Revenue grew/);
 assert.equal((await store.read('chat-fixture')).aiEdited,false);
 const saved=await page.evaluate(async()=>{const docs=await window.reader.list();return window.reader.open(docs.find(d=>d.title==='文档助手验收样本').id);});assert.equal(saved.chat.length,4);
 const before=JSON.stringify(saved.english);behavior='bad-citation';
 await assert.rejects(page.evaluate(()=>window.reader.chat('chat-fixture',{language:'english',scope:'document',action:'ask',message:'坏引用',page:1,selectedIds:[]})),/引用/);
 assert.equal(JSON.stringify((await store.read('chat-fixture')).english),before);assert.equal((await store.read('chat-fixture')).chat.length,4);behavior='valid';
 // Selection tools remain available in read mode; archive and restore without reimport.
 await page.locator('[data-block-id="p0"]').click({clickCount:3});await page.getByRole('button',{name:'询问 AI',exact:true}).waitFor();
 await page.getByRole('button',{name:'移至附属信息',exact:true}).click();await idle();assert.doesNotMatch(await page.locator('.reader-prose').innerText(),/Revenue grew/);
 await page.locator('.auxiliary-info summary').click();await page.getByRole('button',{name:'恢复到正文',exact:true}).click();await idle();assert.match(await page.locator('.reader-prose').innerText(),/Revenue grew/);
 // Test cancellation through the actual renderer and main-process route.
 behavior='hold';const pending=page.evaluate(()=>window.reader.chat('chat-fixture',{language:'english',scope:'document',action:'ask',message:'等待取消',page:1,selectedIds:[]}));await new Promise(r=>setTimeout(r,300));await page.evaluate(()=>window.reader.cancelAi());await assert.rejects(pending,/取消/);behavior='valid';
 if(legacyExists){
  await page.getByRole('button',{name:'德意志银行-市场图谱：解释重大的市场悖论',exact:false}).click();await idle();
  const heading=page.locator('.reader-prose h3').filter({hasText:'Why is there so much background pessimism right now?'});await heading.waitFor();
  const rendered=await page.locator('[data-language="english"] .reader-prose').innerText();assert.doesNotMatch(rendered,/(?:^|\n)T T(?:\n|$)|(?:^|\n)M M(?:\n|$)|(?:^|\n)G G(?:\n|$)/);
  await page.getByRole('button',{name:'AI 对话',exact:true}).first().click();await heading.evaluate(el=>el.scrollIntoView({behavior:'instant',block:'center'}));await page.waitForTimeout(250);await screenshot('reader-v040-db-report.png');
  await page.getByRole('button',{name:'文章目录',exact:true}).click();assert.ok(await page.locator('.outline-list button').count()>0);
  await page.getByRole('button',{name:'文档库',exact:true}).click();await page.getByRole('button',{name:'核对',exact:true}).click();
  await page.getByRole('button',{name:'重新净化与标题修复',exact:true}).click();await page.getByRole('button',{name:'关闭净化预览',exact:true}).waitFor();await screenshot('reader-v040-cleanup.png');await page.getByRole('button',{name:'关闭净化预览',exact:true}).click();
  await page.getByRole('button',{name:'查看原页',exact:true}).click();await page.locator('.page-preview').waitFor();await page.waitForFunction(()=>document.querySelector('.page-preview')?.naturalWidth>0);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1060,780));await screenshot('reader-v040-narrow.png');
 }
 const settings=await page.evaluate(()=>window.reader.savePreferences({ignoreFootnotes:false,ignoreContacts:true}));assert.equal(settings.ignoreFootnotes,false);
 await app.close();app=null;await start();const prefs=await page.evaluate(()=>window.reader.bootstrap());assert.equal(prefs.preferences.ignoreFootnotes,false);
 const history=await store.versions('chat-fixture');assert.ok(history.length>2);assert.deepEqual(errors,[]);
 await fs.writeFile(path.join(DATA,'verification.json'),JSON.stringify({packaged:!!packaged,requests:requests.length,errors,legacyReport:legacyExists,chatMessages:(await store.read('chat-fixture')).chat.length,history:history.length,checks:['read-mode','quoted-answer','immutable-preview','apply-undo','invalid-citation','selection-archive-restore','cancellation','legacy-heading-margin-repair','outline','cleanup-preview','original-page','narrow-layout','preferences-restart']},null,2));
 console.log(JSON.stringify({data:DATA,requests:requests.length,errors,legacyReport:legacyExists}));
}
main().catch(async e=>{console.error(e);if(page)await screenshot('reader-v040-failure.png').catch(()=>{});process.exitCode=1;}).finally(async()=>{if(app)await app.close().catch(()=>{});server?.close();});
