/** Image chat, canvas sync, isolated layouts and review cards. Loopback AI only. */
const {chromium}=require(process.env.MAGENTIC_PLAYWRIGHT||'playwright');
const {spawn}=require('node:child_process');
const os=require('node:os'),fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const root=path.resolve(__dirname,'../..'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'omni-image-chat-')),calls=[];
 const fake=http.createServer((req,res)=>{let raw='';req.on('data',c=>raw+=c);req.on('end',()=>{
  const body=JSON.parse(raw);calls.push(body);
  const latest=body.messages.filter(m=>m.role==='user').at(-1).content;
  const context=JSON.parse(body.messages.find(m=>m.role==='system'&&m.content.startsWith('当前项目')).content.split('：').slice(1).join('：')).project;
  const hasResult=body.messages.at(-1).role==='tool';
  let tool,args;
  if(!hasResult){
   if(latest.includes('添加标题')){tool='add_image_text';args={image_revision:context.image_revision,text:'Omni Studio',x:30,y:40,width:320,height:100};}
   else if(latest.includes('删除')){tool='delete_image_layer';args={image_revision:context.image_revision,layer_id:context.layers[0].id};}
   else if(latest.includes('修改天空')){tool='prepare_image_edit';args={prompt:'将天空调整为晴天',operation:'edit'};}
   else if(latest.includes('移动')){tool='update_image_layer';args={image_revision:context.image_revision,layer_id:context.layers[0].id,x:160,opacity:.6};}
  }
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  const packet=value=>res.write('data: '+JSON.stringify(value)+'\n\n');
  if(tool){packet({choices:[{delta:{tool_calls:[{index:0,id:'call-'+calls.length,type:'function',function:{name:tool,arguments:JSON.stringify(args)}}]},finish_reason:'tool_calls'}]});res.end('data: [DONE]\n\n');}
  else {packet({choices:[{delta:{content:'已更新'}}]});setTimeout(()=>{packet({choices:[{delta:{content:'。'},finish_reason:'stop'}]});res.end('data: [DONE]\n\n');},250);}
 });});
 await new Promise(r=>fake.listen(0,'127.0.0.1',r));
 const probe=http.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));const base=`http://127.0.0.1:${port}`;
 let server,browser;
 async function api(route,body,method='POST'){const response=await fetch(base+route,body===undefined?{}:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const value=await response.json();assert(response.ok,JSON.stringify(value));return value;}
 try{
  server=spawn(process.env.MAGENTIC_PYTHON||'python3',['-m','studio.server','--provider','demo','--host','127.0.0.1','--port',String(port),'--data-dir',path.join(dir,'data')],{cwd:root,stdio:['ignore',fs.openSync(path.join(dir,'server.log'),'a'),fs.openSync(path.join(dir,'server.log'),'a')]});
  for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok)break;}catch{}await pause(100);}
  const config=await api('/api/model-providers',{name:'Local Chat',preset:'custom',base_url:`http://127.0.0.1:${fake.address().port}/v1`,models:[{alias:'text',model_name:'fixture-text'}]});
  await api('/api/agent-models',{default:{provider_id:config.providers[0].id,model_alias:'text'},roles:{}},'PUT');
  browser=await chromium.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});
  const page=await browser.newPage({viewport:{width:1600,height:1000}}),errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error('Browser error',e.message);});
  await page.goto(base);await page.waitForFunction(()=>window.StudioAgentBridge?.referenceContext().projectId);
  await page.click('[data-new-project-type="video"]');await page.fill('#hubProjectName','Video Layout');await page.click('#hubConfirmCreate');await page.waitForSelector('.editor:not([hidden])');
  const videoLayout=await page.evaluate(()=>window.StudioWorkspaceLayout.getState());
  await page.click('#navHome');await page.click('[data-new-project-type="image"]');await page.fill('#hubProjectName','Image Chat');await page.click('#hubConfirmCreate');await page.waitForFunction(()=>document.querySelector('#imageDimensions').textContent.includes('1536'));
  const pid=await page.evaluate(()=>window.StudioAgentBridge.referenceContext().projectId);
  assert(await page.locator('#aiPanel').isVisible());assert(await page.locator('.image-panels').isVisible());
  await page.waitForFunction(()=>document.querySelector('#chatModelInfo').textContent.includes('Local Chat'));
  async function send(text){await page.fill('#chatInput',text);await page.click('#chatSend');await page.waitForFunction(()=>!document.querySelector('#chatInput').disabled);await page.waitForFunction(()=>!document.querySelector('#imageWorkspace').inert);}
  await send('添加标题');await page.waitForSelector('.image-layer');
  assert.equal((await api(`/api/projects/${pid}/image-editor`)).document.layers[0].text,'Omni Studio');
  const toolNames=calls[0].tools.map(t=>t.function.name);assert(toolNames.includes('add_image_text'));assert(!toolNames.includes('generate_scenes'));
  assert(await page.locator('.chat-speaker').last().textContent().then(t=>t.includes('美术')));
  await page.locator('.image-layer').dragTo(page.locator('#chatInput'));await page.waitForSelector('#chatReferences .chat-reference');
  await send('移动标题');await page.waitForFunction(()=>document.querySelector('[data-image-property="x"]').value==='160');
  assert(calls.find(b=>b.messages.some(m=>m.role==='user'&&m.content.includes('移动标题'))).messages.some(m=>m.role==='user'&&m.content.includes('image_layer')));
  await page.click('#imageUndo');await page.waitForFunction(()=>document.querySelector('[data-image-property="x"]').value==='30');await page.click('#imageRedo');
  await page.click('#closeChat');assert.equal(await page.locator('#aiPanel').isVisible(),false);assert(await page.locator('#imageWorkspace').isVisible());
  await page.click('#toggleChat');assert(await page.locator('#aiPanel').isVisible());assert.equal(await page.evaluate(()=>window.StudioWorkspaceLayout.getPage()),'image');
  await page.click('#focusChat');assert.equal(await page.locator('#imageWorkspace').isVisible(),false);await page.keyboard.press('Escape');assert(await page.locator('#imageWorkspace').isVisible());
  const handle=page.locator('#chatResizer'),before=await page.locator('#aiPanel').boundingBox(),rect=await handle.boundingBox();await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);await page.mouse.down();await page.mouse.move(rect.x-75,rect.y+rect.height/2,{steps:5});await page.mouse.up();assert((await page.locator('#aiPanel').boundingBox()).width>before.width+50);
  await send('修改天空');await page.waitForFunction(()=>document.querySelector('#imageAIPrompt').textContent==='将天空调整为晴天');assert(await page.locator('#imageChatTask').isVisible());assert.equal((await api(`/api/projects/${pid}/image-editor`)).tasks.length,0);assert.match(await page.locator('#imageAISource').inputValue(),/^image_layer:/);
  await page.locator('#imageCanvasReference').dragTo(page.locator('#chatInput'));await page.waitForFunction(()=>document.querySelectorAll('#chatReferences .chat-reference').length===1);assert.equal(await page.locator('#imageAISource').inputValue(),'canvas');await page.click('#chatReferences [data-remove-reference]');
  await send('删除标题');await page.waitForSelector('[data-decision="approve"]');assert.equal(await page.locator('.image-layer').count(),1);await page.click('[data-decision="approve"]');await page.waitForFunction(()=>document.querySelectorAll('.image-layer').length===0);
  await page.screenshot({path:path.join(dir,'image-chat.png')});
  await page.click('#navHome');await page.locator('#projectHub').getByRole('button',{name:/Video Layout/}).click();await page.waitForFunction(()=>StudioWorkspaceLayout.getPage()==='workspace');assert.deepEqual(await page.evaluate(()=>window.StudioWorkspaceLayout.getState()),videoLayout);
  await page.click('#navHome');await page.locator('#projectHub').getByRole('button',{name:/Image Chat/}).click();await page.waitForFunction(()=>StudioWorkspaceLayout.getPage()==='image');await page.waitForSelector('#aiPanel:not([hidden])');assert(await page.locator('#aiPanel').isVisible());await page.waitForFunction(()=>document.querySelector('#chatMessages').textContent.includes('删除标题'));assert.equal(await page.locator('.image-layer').count(),0);
  await page.reload();await page.waitForSelector('#projectHub:not([hidden])');await page.locator('#projectHub').getByRole('button',{name:/Image Chat/}).click();await page.waitForFunction(()=>StudioWorkspaceLayout.getPage()==='image');await page.waitForSelector('#aiPanel:not([hidden])');assert((await page.locator('#aiPanel').boundingBox()).width>before.width+50);
  assert.deepEqual(errors,[]);console.log('PASS image streaming chat, context, drag references, canvas edits, undo, delete confirmation, layout independence and persistence. Paid calls: 0. Artifacts:',dir);
 }catch(error){if(browser)console.error(await browser.contexts()[0].pages()[0].evaluate(()=>({status:document.querySelector('#chatStatus').textContent,inert:document.querySelector('#imageWorkspace').inert,locked:StudioAgentBridge.isLocked(),input:document.querySelector('#chatInput').disabled})));console.error('Mock calls',calls.length);if(browser)await browser.contexts()[0].pages()[0].screenshot({path:path.join(dir,'failure.png')});console.error('Artifacts:',dir);throw error;}
 finally{await browser?.close();server?.kill('SIGTERM');await new Promise(r=>fake.close(r));}
})().catch(error=>{console.error(error);process.exitCode=1;});
