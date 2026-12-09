/** Unified model catalog and project-scoped routing without GPU or paid calls. */
const {chromium}=require(process.env.MAGENTIC_PLAYWRIGHT||'playwright');
const {spawn,execFileSync}=require('node:child_process');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const choose=require('./dropdown-helper.cjs');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const root=path.resolve(__dirname,'../..'),temp=fs.mkdtempSync(path.join(os.tmpdir(),'magentic-models-ui-'));
 let server,browser;
 const probe=http.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));const base=`http://127.0.0.1:${port}`;
 async function api(route,body,method='POST'){const response=await fetch(base+route,body===undefined?{}:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const d=await response.json();assert(response.ok,JSON.stringify(d));return d;}
 try{
  const weights=path.join(temp,'weights'),repo=path.join(temp,'repo');fs.mkdirSync(path.join(repo,'comfy'),{recursive:true});fs.writeFileSync(path.join(repo,'comfy/sd.py'),'');
  for(const file of ['diffusion_models/MiniMax_H3_FL2VA_pruned_nvfp4.safetensors','text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors','vae/minimax_h3_video_vae_fp16.safetensors','vae/minimax_h3_audio_vae_fp32.safetensors']){fs.mkdirSync(path.dirname(path.join(weights,file)),{recursive:true});fs.writeFileSync(path.join(weights,file),'fixture');}
  const python=execFileSync(process.env.MAGENTIC_PYTHON||'python3',['-c','import sys;print(sys.executable)']).toString().trim();
  const manifest=path.join(temp,'manifest.json');fs.writeFileSync(manifest,JSON.stringify({version:1,models:[{id:'h3-fixture',name:'H3 fixture',engine:'minimax_h3',python,repo_path:repo,model_path:weights,options:{offload:true}}]}));
  server=spawn(python,['-m','studio.server','--provider','demo','--data-dir',path.join(temp,'data'),'--port',String(port),'--local-models',manifest],{cwd:root,stdio:'ignore'});
  for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok)break;}catch{}await pause(100);}
  browser=await chromium.launch({headless:true,args:['--no-sandbox'],...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});
  const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base);await page.waitForFunction(()=>!!window.StudioAgentBridge?.referenceContext().projectId);
  const pid=await page.evaluate(()=>window.StudioAgentBridge.referenceContext().projectId);
  await page.evaluate(()=>window.StudioWorkspaceLayout.openWorkspace('edit'));
  await page.click('#navModels');await page.waitForSelector('#modelLibraryWorkspace:not([hidden])');
  assert.match(await page.locator('#modelLibraryList').innerText(),/H3 fixture/);
  await page.click('[data-model-use="local:h3-fixture"]');
  await page.waitForFunction(()=>window.StudioAgentBridge.referenceContext().videoBackend.id==='local:h3-fixture');
  await page.waitForSelector('#modelLibraryWorkspace[aria-busy="false"]');
  await page.click('[data-model-tab="discover"]');
  await page.click('[data-model-import="minimax_h3"]');
  await page.locator('#modelInstallForm [name="name"]').fill('H3 imported');
  await page.locator('#modelInstallForm [name="model_path"]').fill(weights);
  await page.locator('#modelInstallForm [type="submit"]').click();
  await page.waitForFunction(()=>document.querySelector('#modelLibraryList').textContent.includes('H3 imported'));
  let config=await api('/api/model-library?project='+pid);const imported=config.models.find(m=>m.name==='H3 imported');assert(imported);
  await page.click(`[data-model-detail="${imported.id}"]`);
  assert.match(await page.locator('#modelInstallEditor').innerText(),/NVFP4/);
  await page.locator(`#modelInstallEditor [data-model-use="${imported.id}"]`).click();
  await page.waitForFunction(id=>window.StudioAgentBridge.referenceContext().videoBackend.id===id,imported.id);
  await page.waitForSelector('#modelLibraryWorkspace[aria-busy="false"]');
  const providerConfig=await api('/api/model-providers',{name:'Moark fixture',preset:'moark',base_url:'http://127.0.0.1:9999/v1',api_key:'fixture-key'});
  const remoteId='api:'+providerConfig.providers.find(p=>p.preset==='moark').id+':moark-h3';
  await page.click('[data-model-tab="running"]');await page.click('[data-model-tab="installed"]');
  await page.evaluate(()=>window.dispatchEvent(new Event('model-providers-changed')));
  await page.waitForSelector(`[data-model-detail="${remoteId}"]`);
  await page.click(`[data-model-detail="${remoteId}"]`);await page.click('#modelInstallEditor [data-model-config-api]');
  await page.waitForSelector('#libraryApiForm');assert.equal(await page.locator('#libraryApiForm input[type=password]').count(),0);
  await page.locator('#libraryApiForm [type="submit"]').click();await page.waitForFunction(()=>!document.querySelector('#modelLibraryList').hidden);
  await page.click(`[data-model-use="${remoteId}"]`);
  await page.waitForFunction(id=>window.StudioAgentBridge.referenceContext().videoBackend.id===id,remoteId);
  await page.waitForSelector('#modelLibraryWorkspace[aria-busy="false"]');
  config=await api('/api/model-library?project='+pid);assert.equal(config.api.enabled,false);assert.equal(config.models.find(m=>m.id===imported.id).ready,true);
  await page.click('#modelLibraryBack');
  await page.reload();await page.waitForFunction(id=>window.StudioAgentBridge?.referenceContext().videoBackend?.id===id,remoteId);
  await page.evaluate(()=>window.StudioWorkspaceLayout.openWorkspace('edit'));
  await page.click('[data-dock-tab="inspector"]');
  await choose(page,'#videoModelSelect',imported.id);
  await page.waitForFunction(id=>window.StudioAgentBridge.referenceContext().videoBackend.id===id,imported.id);
  const other=(await api('/api/projects',{name:'Separate project'})).project;
  assert.equal((await api('/api/model-library?project='+other.id)).selection.id,'startup');
  await page.click('#navModels');await page.waitForSelector('#modelLibraryWorkspace:not([hidden])');
  for(const [width,height] of [[1440,900],[1024,600],[390,844]]){
   await page.setViewportSize({width,height});
   await page.click('[data-model-tab="installed"]');
   assert.equal(await page.locator('#modelLibraryWorkspace').evaluate(n=>n.scrollWidth>n.clientWidth+1),false);
   await page.click('[data-model-tab="discover"]');await page.click('[data-model-download="h3-nvfp4"]');
   assert(await page.locator('#modelInstallForm [type="submit"]').isVisible());
   await page.click('[data-model-back]');
  }
  await page.setViewportSize({width:1440,height:900});await page.click('[data-model-tab="installed"]');
  await page.screenshot({path:process.env.MAGENTIC_MODEL_SCREENSHOT||path.join(temp,'model-library.png')});
  await page.reload();await page.waitForFunction(()=>window.StudioAgentBridge?.referenceContext().projectId);await page.click('#navModels');await page.waitForSelector('#modelLibraryWorkspace:not([hidden])');
  assert.equal(await page.locator('dialog[open]').count(),0);
  await page.click('[data-model-tab="running"]');assert.match(await page.locator('#modelLibraryList').innerText(),/没有运行/);
  await page.click('#modelLibraryBack');
  assert.equal(await page.locator('#modelLibraryWorkspace').isVisible(),false);
  assert.equal(await page.evaluate(()=>window.StudioWorkspaceLayout.getMode()),'edit');
  assert.deepEqual(errors,[]);console.log('PASS: local/API coexist, import, project routing, persistence, selector and responsive model management; no weight downloads or inference');
 }finally{await browser?.close();server?.kill();if(server)await new Promise(r=>server.exitCode!==null?r():server.once('exit',r));try{fs.rmSync(temp,{recursive:true,force:true,maxRetries:10,retryDelay:200});}catch(error){console.warn('Test artifacts retained:',temp,error.code);}}
})().catch(e=>{console.error(e);process.exitCode=1;});
