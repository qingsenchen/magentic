/** Unified shell, project tabs and material management. No model calls. */
const {chromium}=require(process.env.MAGENTIC_PLAYWRIGHT||'playwright');
const {spawn,execFileSync}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const root=path.resolve(__dirname,'../..'),dir=fs.mkdtempSync('/tmp/omni-shell-');let browser,server;
 const fixture=path.join(dir,'Frame.png');execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=0x54768c:s=640x480','-frames:v','1','-threads','1',fixture]);
 const probe=http.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));const base=`http://127.0.0.1:${port}`;
 async function api(route,body,method='POST'){const r=await fetch(base+route,body===undefined?{}:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const value=await r.json();assert(r.ok,JSON.stringify(value));return value;}
 try{
  server=spawn(process.env.MAGENTIC_PYTHON||'python3',['-m','studio.server','--provider','demo','--host','127.0.0.1','--port',String(port),'--data-dir',path.join(dir,'data')],{cwd:root,stdio:['ignore',fs.openSync(path.join(dir,'server.log'),'a'),fs.openSync(path.join(dir,'server.log'),'a')]});
  for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok)break;}catch{}await pause(100);}
  browser=await chromium.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});
  const page=await browser.newPage({viewport:{width:1600,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base);await page.waitForFunction(()=>StudioAgentBridge?.referenceContext().projectId);
  async function create(kind,name){await page.click('#navHome');await page.click(`[data-new-project-type="${kind}"]`);await page.fill('#hubProjectName',name);await page.click('#hubConfirmCreate');await page.waitForFunction(kind=>StudioWorkspaceLayout.getPage()===(kind==='image'?'image':'workspace'),kind);return page.evaluate(()=>StudioAgentBridge.referenceContext().projectId);}
  const video=await create('video','Video'),image=await create('image','Image');await page.waitForFunction(()=>document.querySelector('#imageDimensions').textContent.includes('1536'));
  assert.equal(await page.locator('#workspaceModes [data-workspace]').count(),0);assert.equal(await page.locator('#projectTabs [role=tab]').count(),2);
  assert.equal(await page.locator('#projectTabs [aria-selected=true]').textContent(),'Image');
  await page.locator('#imageFileInput').setInputFiles(fixture);await page.waitForSelector('.image-material');await page.waitForSelector('.image-layer');
  const materials=await api(`/api/projects/${image}/image-editor/library`);assert.equal(materials.files.length,1);
  await page.locator('.image-material').dragTo(page.locator('#imageOverlay'));await page.waitForFunction(()=>document.querySelectorAll('.image-layer').length===2);
  await page.fill('#imageMaterialSearch','missing');assert.equal(await page.locator('.image-material').count(),0);await page.fill('#imageMaterialSearch','Frame');assert.equal(await page.locator('.image-material').count(),1);
  await page.locator('.image-material-remove').click();await page.waitForFunction(()=>document.querySelectorAll('.image-material').length===0);assert.equal(await page.locator('.image-layer').count(),2);
  await page.fill('#chatInput','Unsent image draft');await page.locator('[data-image-property="x"]').fill('73');
  await page.click(`[data-project-tab="${video}"]`);await page.waitForFunction(()=>StudioWorkspaceLayout.getPage()==='workspace');assert.equal(await page.locator('#projectTabs [aria-selected=true]').textContent(),'Video');
  await page.screenshot({path:path.join(dir,'video.png')});
  function neutral(rgb){const numbers=rgb.match(/\d+/g).slice(0,3).map(Number);assert(Math.max(...numbers)-Math.min(...numbers)<=5,rgb);}
  for(const selector of ['#aiPanel','#chatForm','#chatSend','.library','.timeline-section'])neutral(await page.locator(selector).evaluate(node=>getComputedStyle(node).backgroundColor));
  await page.click(`[data-project-tab="${image}"]`);await page.waitForFunction(()=>StudioWorkspaceLayout.getPage()==='image');await page.waitForFunction(()=>document.querySelectorAll('.image-layer').length===2);
  assert.equal(await page.locator('#chatInput').inputValue(),'Unsent image draft');assert.equal(await page.locator('[data-image-property="x"]').inputValue(),'73');assert.equal(await page.locator('.image-material').count(),0);
  await page.locator('#imageFileInput').setInputFiles(fixture);await page.waitForSelector('.image-material');await page.waitForFunction(()=>document.querySelectorAll('.image-layer').length===3);
  const doc=await api(`/api/projects/${image}/image-editor`),persisted=JSON.stringify(doc.document);
  await page.click(`[data-close-project-tab="${image}"]`);await page.waitForFunction(()=>StudioWorkspaceLayout.getPage()==='workspace');assert.equal(await page.locator('#projectTabs [role=tab]').count(),1);
  await page.click('#navHome');await page.locator('#projectHub').getByRole('button',{name:/^Image /}).click();await page.waitForFunction(()=>StudioWorkspaceLayout.getPage()==='image');await page.waitForFunction(()=>document.querySelectorAll('.image-layer').length===3);assert.equal(await page.locator('#projectTabs [role=tab]').count(),2);assert.equal(JSON.stringify((await api(`/api/projects/${image}/image-editor`)).document),persisted);
  // Enough rows to scroll the material browser; titlebar stays at the same position.
  const file=(await api(`/api/projects/${image}/image-editor/library`)).files[0];
  await page.evaluate(()=>document.querySelector('#imageMaterialList').style.minHeight='1800px');
  const top=await page.locator('header.topbar').boundingBox();await page.mouse.move(150,700);await page.mouse.wheel(0,1800);await page.evaluate(()=>window.scrollTo(0,10000));const after=await page.locator('header.topbar').boundingBox();assert.equal(after.y,top.y);assert.equal(after.height,40);assert.equal(await page.evaluate(()=>document.scrollingElement.scrollTop),0);await page.evaluate(()=>document.querySelector('#imageMaterialList').style.minHeight='');
  await page.screenshot({path:path.join(dir,'image.png')});
  await page.reload();await page.waitForSelector('#projectHub:not([hidden])');assert.equal(await page.locator('#projectTabs [role=tab]').count(),2);await page.click(`[data-project-tab="${image}"]`);await page.waitForSelector('.image-material');await page.waitForFunction(()=>document.querySelectorAll('.image-layer').length===3);
  // Keyboard navigation and long tab rows do not enlarge the app body.
  await page.locator(`[data-project-tab="${video}"]`).focus();await page.keyboard.press('ArrowRight');assert.equal(await page.evaluate(()=>document.activeElement.dataset.projectTab),image);await page.keyboard.press('Enter');await page.waitForFunction(()=>StudioWorkspaceLayout.getPage()==='image');
  for(let i=0;i<10;i++){const created=await api('/api/projects',{name:'Long project '+i,project_type:'video'});await page.evaluate(id=>StudioAgentBridge.openProject(id),created.project.id);}
  assert(await page.locator('#projectTabs').evaluate(node=>node.scrollWidth>node.clientWidth));assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),1600);
  for(const viewport of [{width:1100,height:650},{width:390,height:700}]){await page.setViewportSize(viewport);await page.mouse.wheel(0,1500);const bounds=await page.locator('header.topbar').boundingBox();assert.equal(bounds.y,0);assert.equal(bounds.height,40);assert(await page.locator('#newProject').isVisible());}
  await page.setViewportSize({width:1600,height:900});
  while(await page.locator('[data-close-project-tab]').count()){const count=await page.locator('[data-close-project-tab]').count();await page.locator('[data-close-project-tab]').last().click();await page.waitForFunction(count=>document.querySelectorAll('[data-close-project-tab]').length===count-1,count);}
  assert(await page.locator('#projectHub').isVisible());assert.equal((await api('/api/state')).projects.length,13);
  assert.deepEqual(errors,[]);console.log('PASS neutral theme, image materials/import/drag/search/remove, project tab lifecycle/drafts/persistence/keyboard and fixed header. Paid model calls: 0. Artifacts:',dir);
 }catch(error){console.error('Artifacts:',dir);if(browser)await browser.contexts()[0].pages()[0].screenshot({path:path.join(dir,'failure.png')});throw error;}
 finally{await browser?.close();server?.kill('SIGTERM');}
})().catch(error=>{console.error(error);process.exitCode=1;});
