/** Omni task hub, durable layers, mask editing and export. Loopback fake AI only. */
const {chromium}=require(process.env.MAGENTIC_PLAYWRIGHT||'playwright');
const {spawn,execFileSync}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http'),assert=require('node:assert/strict');
const choose=require('./dropdown-helper.cjs');
(async()=>{
 const root=path.resolve(__dirname,'../..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'omni-image-ui-'));
 const fixture=path.join(temp,'image.png');execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=0x54768c:s=640x480','-vf','drawbox=x=60:y=280:w=520:h=160:color=0x284e38:t=fill','-frames:v','1','-threads','1',fixture]);
 const png=fs.readFileSync(fixture),calls=[];
 const fake=http.createServer((req,res)=>{const chunks=[];req.on('data',chunk=>chunks.push(chunk));req.on('end',()=>{calls.push({path:req.url,body:Buffer.concat(chunks)});const data=JSON.stringify({data:[{b64_json:png.toString('base64')}]});res.writeHead(200,{'Content-Type':'application/json'});res.end(data);});});
 await new Promise(r=>fake.listen(0,'127.0.0.1',r));
 const probe=http.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));const base=`http://127.0.0.1:${port}`;
 let server,browser;
 async function api(route){const response=await fetch(base+route);const value=await response.json();assert(response.ok,JSON.stringify(value));return value;}
 try{
  server=spawn(process.env.MAGENTIC_PYTHON||'python3',['-m','studio.server','--provider','demo','--host','127.0.0.1','--port',String(port),'--data-dir',path.join(temp,'data')],{cwd:root,stdio:['ignore',fs.openSync(path.join(temp,'server.log'),'a'),fs.openSync(path.join(temp,'server.log'),'a')]});
  for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  browser=await chromium.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});
  const page=await browser.newPage({viewport:{width:1440,height:960}}),errors=[];page.on('pageerror',error=>errors.push(error.message));
  if(process.env.OMNI_TEST_NO_CANVAS_FILTER)await page.addInitScript(()=>Object.defineProperty(CanvasRenderingContext2D.prototype,'filter',{configurable:true,get(){return undefined;},set(){}}));
  await page.goto(base);await page.waitForFunction(()=>window.StudioAgentBridge?.referenceContext().projectId);
  assert.equal(await page.locator('#projectHub').isVisible(),true);assert.equal(await page.locator('#aiPanel').isVisible(),false);
  await page.click('[data-new-project-type="video"]');await page.fill('#hubProjectName','Video QA');await page.click('#hubConfirmCreate');await page.waitForSelector('.editor:not([hidden])');
  const video=await page.evaluate(()=>window.StudioAgentBridge.referenceContext().project);assert.equal(video.project_type,'video');assert.equal(video.scenes.length,1);
  await page.click('#navHome');await page.click('[data-new-project-type="image"]');await page.fill('#hubProjectName','Image QA');await page.fill('#hubWidth','640');await page.fill('#hubHeight','480');await page.click('#hubConfirmCreate');await page.waitForSelector('#imageWorkspace:not([hidden])');
  await page.waitForFunction(()=>document.querySelector('#imageDimensions').textContent==='640 × 480 px');
  const pid=await page.evaluate(()=>window.StudioAgentBridge.referenceContext().projectId);
  await page.locator('#imageFileInput').setInputFiles(fixture);await page.waitForFunction(()=>document.querySelectorAll('.image-layer').length===1&&document.querySelector('#imageSaveStatus').textContent==='已保存到本机');
  const original=await page.locator('#imageCanvas').evaluate(canvas=>[...canvas.getContext('2d').getImageData(10,10,1,1).data]);
  await page.locator('[data-image-property="brightness"]').press('End');await page.locator('[data-image-property="brightness"]').press('Tab');
  const brighter=await page.locator('#imageCanvas').evaluate(canvas=>[...canvas.getContext('2d').getImageData(10,10,1,1).data]);assert(brighter[0]>original[0]+20,'Brightness must affect exported canvas pixels, including without native Canvas2D filters');
  await page.locator('[data-image-property="brightness"]').evaluate(input=>{input.value='100';input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));});
  let rect=await page.locator('#imageOverlay').boundingBox();
  await page.click('[data-image-tool="text"]');await page.mouse.click(rect.x+rect.width*.2,rect.y+rect.height*.2);await page.locator('[data-image-property="text"]').fill('Omni Studio');await page.locator('[data-image-property="text"]').press('Tab');
  await page.click('[data-image-tool="brush"]');await page.mouse.move(rect.x+rect.width*.2,rect.y+rect.height*.65);await page.mouse.down();await page.mouse.move(rect.x+rect.width*.7,rect.y+rect.height*.7,{steps:8});await page.mouse.up();
  assert.equal(await page.locator('.image-layer').count(),3);await page.click('#imageUndo');assert.equal(await page.locator('.image-layer').count(),2);await page.click('#imageRedo');assert.equal(await page.locator('.image-layer').count(),3);
  await page.click('[data-image-tool="select"]');await page.mouse.move(rect.x+rect.width*.1,rect.y+rect.height*.1);await page.mouse.down();await page.mouse.move(rect.x+rect.width*.9,rect.y+rect.height*.9,{steps:5});await page.mouse.up();await page.click('#imageCrop');
  await page.waitForFunction(()=>document.querySelector('#imageDimensions').textContent==='512 × 384 px');await page.waitForFunction(()=>document.querySelector('#imageSaveStatus').textContent==='已保存到本机');
  await page.reload();await page.waitForSelector('#projectHub:not([hidden])');await page.locator('#projectHub').getByRole('button',{name:/Image QA/}).click();await page.waitForFunction(()=>document.querySelectorAll('.image-layer').length===3&&document.querySelector('#imageDimensions').textContent==='512 × 384 px');
  let state=await api(`/api/projects/${pid}/image-editor`);assert.equal(state.document.layers.find(l=>l.type==='text').text,'Omni Studio');assert(state.document.layers.find(l=>l.type==='paint').strokes[0].points.length>3);
  await page.click('[data-image-panel="ai"]');await page.click('#imageAIConfigure');await page.fill('#imageProviderName','Local fake Images API');await page.fill('#imageProviderURL',`http://127.0.0.1:${fake.address().port}/v1`);await page.fill('#imageProviderModel','fixture-image');await page.click('#imageProviderForm [type="submit"]');await page.waitForSelector('#imageProviderForm[hidden]',{state:'attached'});
  await page.waitForFunction(()=>document.querySelector('#imageAIModel').value!=='');
  const chatConfig=await api('/api/model-providers');assert.equal(chatConfig.settings.default,null,'Image configuration must not select the image model for chat');
  await choose(page,'#imageAIOperation','inpaint');await page.click('[data-image-tool="mask"]');rect=await page.locator('#imageOverlay').boundingBox();await page.mouse.move(rect.x+rect.width*.3,rect.y+rect.height*.3);await page.mouse.down();await page.mouse.move(rect.x+rect.width*.55,rect.y+rect.height*.45,{steps:6});await page.mouse.up();
  await page.fill('#imageAIPrompt','Make the sky brighter');await page.click('#imageAIReview');assert.equal(calls.length,0);assert.equal(await page.locator('#imageAIApproval').isVisible(),true);await page.click('#imageAIConfirm');await page.waitForSelector('#imageAIResult:not([hidden])');
  assert.equal(calls.length,1);assert.equal(calls[0].path,'/v1/images/edits');assert(calls[0].body.includes(Buffer.from('name="mask"')));assert.equal(await page.locator('.image-layer').count(),3);
  const start=calls[0].body.indexOf(Buffer.from('name="mask"')),pixelsStart=calls[0].body.indexOf(Buffer.from('\r\n\r\n'),start)+4,pixelsEnd=calls[0].body.indexOf(Buffer.from('\r\n--'),pixelsStart);
  const alpha=execFileSync('ffmpeg',['-v','error','-i','pipe:0','-vf','alphaextract','-f','rawvideo','pipe:1'],{input:calls[0].body.subarray(pixelsStart,pixelsEnd),maxBuffer:4*1024**2});
  assert.equal(alpha.length,512*384);assert.equal(alpha[0],255);assert(alpha.includes(0),'The painted mask must be transparent for inpainting');
  await page.reload();await page.waitForSelector('#projectHub:not([hidden])');await page.locator('#projectHub').getByRole('button',{name:/Image QA/}).click();await page.click('[data-image-panel="ai"]');await page.waitForSelector('#imageAIResult:not([hidden])');assert.equal(calls.length,1);
  await page.click('#imageAIAddResult');await page.waitForFunction(()=>document.querySelectorAll('.image-layer').length===4&&document.querySelector('#imageSaveStatus').textContent==='已保存到本机');
  const downloadPromise=page.waitForEvent('download');await page.click('#imageExport');const download=await downloadPromise;const exported=path.join(temp,'export.png');await download.saveAs(exported);assert(fs.readFileSync(exported).subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])));
  for(const format of ['jpeg','webp']){await choose(page,'#imageExportFormat',format);const promise=page.waitForEvent('download');await page.click('#imageExport');const item=await promise;await item.saveAs(path.join(temp,'export.'+format));}
  assert.deepEqual(errors,[]);await page.screenshot({path:path.join(temp,'editor.png')});
  await page.click('#navHome');assert.equal(await page.locator('#projectHub').isVisible(),true);
  await page.screenshot({path:path.join(temp,'home.png')});
  console.log('PASS Omni project types, persisted layers, undo/redo, crop, inline AI approval, mask request, recovery and PNG export');console.log('AI calls: 1 loopback fixture; 0 paid requests');console.log('Artifacts:',temp);
 }catch(error){console.error('Artifacts:',temp);if(browser){try{await browser.contexts()[0].pages()[0].screenshot({path:path.join(temp,'failure.png')});}catch{}}throw error;}
 finally{await browser?.close();server?.kill('SIGTERM');await new Promise(r=>fake.close(r));}
})().catch(error=>{console.error(error);process.exitCode=1;});
