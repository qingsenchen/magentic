const chooseDropdown = require("./dropdown-helper.cjs");
/** Provider persistence and visible validation; never calls a model endpoint. */
const { chromium } = require(process.env.MAGENTIC_PLAYWRIGHT || 'playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  const root = path.resolve(__dirname, '../..'), temp = fs.mkdtempSync(path.join(os.tmpdir(),'magentic-providers-'));
  const python = process.env.MAGENTIC_PYTHON || 'python3';
  const probe = http.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${probe.address().port}`;
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  let browser;
  const server = spawn(python, ['-m','studio.server','--provider','demo','--data-dir',temp,'--port',String(port)], {cwd:root,stdio:'ignore'});
  try {
    for (let i=0;i<100;i++) {try {if ((await fetch(base+'/api/health')).ok) break;} catch {} await pause(100);}
    browser = await chromium.launch({headless:true,args:['--no-sandbox'],...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});
    const page = await browser.newPage({viewport:{width:1440,height:900}}), errors=[];
    page.on('pageerror', error => errors.push(error.message));
    const config = async () => (await fetch(base+'/api/model-providers')).json();
    const put = async (url,body) => {
      const response=await fetch(base+url,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      assert(response.ok,await response.text());
    };
    await put('/api/image-editor/moark',{updated:null,api_key:'image-fixture-secret'});
    await page.goto(base);await page.click('#navSettings');await page.waitForSelector('.provider-directory-row');
    assert.equal(await page.locator('dialog[open]').count(),0);
    await page.click('#addProvider');await page.waitForSelector('#providerEditorDialog[open]');
    assert.equal(await page.locator('#providerEditorDialog .model-name').count(),0,'Connections do not edit models');
    await chooseDropdown(page,'#providerPreset','deepseek');
    await page.fill('#providerKey',' test-placeholder ');await page.fill('#providerURL','invalid');
    await page.click('#saveProvider');await page.waitForFunction(()=>document.querySelector('#providerTestResult').getAttribute('role')==='alert');
    assert.equal((await config()).providers.length,1);
    await page.fill('#providerURL','https://api.deepseek.com/v1');await page.click('#saveProvider');
    await page.waitForSelector('#providerEditorDialog',{state:'hidden'});
    const saved=(await config()).providers.find(p=>p.preset==='deepseek');assert(saved.has_api_key);
    assert.equal(await page.locator('#providerKey').inputValue(),'');
    const edit=async()=>{await page.locator(`.provider-summary[data-provider="${saved.id}"]`).click();await page.waitForSelector('#providerEditorDialog[open]');};
    await edit();await page.fill('#providerName','DeepSeek 工作区');await page.click('#saveProvider');
    await page.waitForSelector('#providerEditorDialog',{state:'hidden'});
    await page.reload();await page.click('#navSettings');await page.waitForSelector('.provider-directory-row');await edit();
    assert.equal(await page.locator('#providerName').inputValue(),'DeepSeek 工作区');
    await page.fill('#providerName','Unsaved');await page.fill('#providerKey','draft-key');
    await page.evaluate(()=>window.StudioI18n.setLocale('en'));
    assert.equal(await page.locator('#providerName').inputValue(),'Unsaved');assert.equal(await page.locator('#providerKey').inputValue(),'draft-key');
    await page.evaluate(()=>window.StudioI18n.setLocale('zh-CN'));
    page.once('dialog',d=>d.dismiss());await page.keyboard.press('Escape');assert(await page.locator('#providerEditorDialog').isVisible());
    page.once('dialog',d=>d.accept());await page.click('#cancelProviderEditor');
    await page.click('[data-settings-tab="bindings"]');await page.locator('#textModelSettings summary').click();
    await chooseDropdown(page,'#textModelProvider',saved.id);
    await page.locator('.model-tokens').first().fill('8192');await page.locator('#textModelForm [type=submit]').click();
    await page.waitForFunction(()=>document.querySelector('#bindingSaveStatus').textContent==='已保存');
    assert.equal((await config()).providers.find(p=>p.id===saved.id).models[0].max_output_tokens,8192);
    await chooseDropdown(page,'#defaultAgentModel',saved.id+':pro');
    page.once('dialog',d=>d.dismiss());await page.click('#navHome');assert(await page.locator('#settingsWorkspace').isVisible());
    await page.click('#saveAgentModels');await page.waitForFunction(()=>document.querySelector('#bindingSaveStatus').textContent.includes('分工已保存'));
    assert.equal((await config()).settings.default.model_alias,'pro');
    await page.click('[data-settings-tab="providers"]');
    for(const [width,height] of [[1366,768],[1024,600],[800,600],[701,500],[390,844],[360,640],[667,375]]){
      await page.setViewportSize({width,height});await edit();
      const box=await page.locator('#saveProvider').boundingBox();assert(box.y>=0&&box.y+box.height<=height+1);
      assert(await page.locator('#saveProvider').evaluate(node=>{const r=node.getBoundingClientRect();return node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}));
      await page.click('#cancelProviderEditor');
      assert.equal(await page.locator('.settings-main').evaluate(n=>n.scrollWidth>n.clientWidth+1),false);
    }
    await page.setViewportSize({width:1440,height:900});
    await page.screenshot({path:path.join(root,'docs/screenshots/settings.png')});await edit();
    await page.screenshot({path:path.join(root,'docs/screenshots/models.png')});await page.click('#cancelProviderEditor');
    await page.click('#settingsBack');await page.click('#navModels');await page.waitForSelector('#modelLibraryWorkspace:not([hidden])');
    const library=await (await fetch(base+'/api/model-library')).json();
    assert.equal(library.models.filter(m=>m.source==='api').length,4,'Only registered Moark adapters become media cards');
    assert.equal(await page.locator('[data-model-detail^="api:"]').count(),4);
    const h3=library.models.find(m=>m.adapter_id==='moark-h3');
    await page.click(`[data-model-config-api="${h3.id}"]`);await page.waitForFunction(()=>!!document.querySelector('#libraryApiForm')||document.querySelector('#modelLibraryError').textContent);assert.equal(await page.locator('#modelLibraryError').innerText(),'');await page.waitForSelector('#libraryApiForm');
    assert.equal(await page.locator('#libraryApiForm input[type=password]').count(),0,'Model options never contain credentials');
    await page.click(`[data-model-provider="${h3.provider_id}"]`);await page.waitForSelector('#providerEditorDialog[open]');
    assert.equal(await page.locator('#providerPreset').inputValue(),'moark');await page.click('#cancelProviderEditor');
    assert.deepEqual(errors,[]);
    console.log('PASS connection-only settings, separate text models, adapted cards, shared credentials, persistence, draft guards and 7 viewports; no model requests');
  } finally {
    await browser?.close();
    if(process.platform==='win32'&&server.exitCode===null){
      // The Windows venv launcher owns the server process; close both before removing its workspace.
      try { require('node:child_process').execFileSync(python,['-c',`import psutil; p=psutil.Process(${server.pid}); assert ${JSON.stringify(temp)} in p.cmdline(); [child.terminate() for child in p.children(recursive=True)]`]); } catch {}
    }
    server.kill();
    await new Promise(resolve=>server.exitCode!==null?resolve():server.once('exit',resolve));
    try { fs.rmSync(temp,{recursive:true,force:true,maxRetries:10,retryDelay:100}); }
    catch { console.warn('Temporary workspace cleanup deferred:',temp); }
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
