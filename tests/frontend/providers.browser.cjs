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
    // The reported setup state: only an image provider exists, with its own key.
    await put('/api/image-editor/moark',{updated:null,api_key:'image-fixture-secret'});
    await page.goto(base);
    await page.click('#navSettings');
    await page.waitForSelector('.provider-directory-row');
    assert.equal(await page.locator('dialog[open]').count(),0);
    assert.equal(await page.locator('.provider-directory-row').count(),1);
    await page.click('#addProvider');
    await page.waitForSelector('#providerEditorDialog[open]');
    assert.equal(await page.locator('#providerName').inputValue(),'DeepSeek');
    await chooseDropdown(page, '#providerPreset', 'deepseek');
    assert.equal(await page.locator('.provider-model-row').count(),2);
    await page.fill('#providerKey',' test-placeholder ');
    await page.fill('#providerURL','api.deepseek.com');
    await page.click('#saveProvider');
    await page.waitForFunction(()=>document.querySelector('#providerTestResult').getAttribute('role')==='alert');
    assert.match(await page.locator('#providerTestResult').innerText(),/http/);
    assert.equal((await config()).providers.length,1);
    assert.equal(await page.locator('#providerKey').inputValue(),' test-placeholder ');
    await page.fill('#providerURL','https://api.deepseek.com/v1');
    await page.locator('.model-tokens').first().fill('0');
    await page.click('#saveProvider');
    await page.waitForFunction(()=>document.querySelector('#providerTestResult').textContent.includes('token'));
    assert.equal((await config()).providers.length,1);
    await page.locator('.model-tokens').first().fill('8192');
    await page.click('#saveProvider');
    await page.waitForSelector('#providerEditorDialog', {state:'hidden'});
    const saved=(await config()).providers.find(p=>p.preset==='deepseek');
    assert.equal(saved.name,'DeepSeek');assert.equal(saved.has_api_key,true);
    assert.deepEqual(saved.models.map(m=>m.model_name),['deepseek-flash','deepseek-v4-pro']);
    assert.equal(await page.locator('#providerKey').inputValue(),'');
    // Verify trimming on disk without printing credentials or calling the provider.
    const db=path.join(temp,'studio.sqlite3');
    const {execFileSync}=require('node:child_process');
    execFileSync(python,['-c',`import sqlite3,pathlib; c=sqlite3.connect(${JSON.stringify(db)}); r=c.execute('SELECT key_ref FROM model_providers WHERE id=?',(${JSON.stringify(saved.id)},)).fetchone(); assert (pathlib.Path(${JSON.stringify(temp)})/'credentials'/r[0]).read_text()=='test-placeholder'`]);
    const edit=async()=>{await page.locator(`.provider-summary[data-provider="${saved.id}"]`).click();await page.waitForSelector('#providerEditorDialog[open]');};
    await edit();
    assert.equal(await page.locator('#providerIdentity').inputValue(),saved.id);
    await page.fill('#providerName','DeepSeek 工作区');
    await page.click('#saveProvider');
    await page.waitForSelector('#providerEditorDialog',{state:'hidden'});
    await page.reload();
    await page.click('#navSettings');
    await page.waitForSelector('.provider-directory-row');
    assert.equal(await page.locator('.provider-directory-row').count(),2);
    await page.fill('#providerSearch','deepseek-flash');
    assert.equal(await page.locator('.provider-directory-row').count(),1);
    await page.fill('#providerSearch','');
    await edit();
    assert.equal(await page.locator('#providerName').inputValue(),'DeepSeek 工作区');
    assert.equal(await page.locator('#providerURL').inputValue(),'https://api.deepseek.com/v1');
    assert.equal(await page.locator('.model-tokens').first().inputValue(),'8192');
    assert.equal((await config()).providers.find(p=>p.id===saved.id).has_api_key,true);
    // Model kinds, disabled providers, filtering and duplication use the same editor.
    await page.click('#addModelRow');
    await chooseDropdown(page,'.provider-model-row:last-child .model-kind','image');
    await page.locator('.model-alias').last().fill('image');
    await page.locator('.model-name').last().fill('fixture-image');
    await page.click('#saveProvider');
    await page.waitForSelector('#providerEditorDialog',{state:'hidden'});
    await edit();
    await page.fill('#providerModelSearch','fixture-image');
    assert.equal(await page.locator('.provider-model-row:visible').count(),1);
    await page.fill('#providerModelSearch','');
    await page.uncheck('#providerEnabled');
    await page.click('#saveProvider');
    await page.waitForSelector('#providerEditorDialog',{state:'hidden'});
    assert.equal((await config()).providers.find(p=>p.id===saved.id).enabled,false);
    await edit();await page.check('#providerEnabled');await page.click('#saveProvider');
    await page.waitForSelector('#providerEditorDialog',{state:'hidden'});
    await edit();
    await page.click('#duplicateProvider');
    assert.equal(await page.locator('#providerKey').inputValue(),'');
    assert.match(await page.locator('#providerName').inputValue(),/副本/);
    assert.equal(await page.locator('.provider-model-row').count(),3);
    page.once('dialog',d=>d.accept());await page.click('#cancelProviderEditor');
    assert.equal((await config()).providers.length,2);
    await edit();
    await page.fill('#providerName','Unsaved draft');
    await page.fill('#providerKey','draft-only');
    await page.evaluate(()=>window.StudioI18n.setLocale('en'));
    assert.equal(await page.locator('#providerName').inputValue(),'Unsaved draft');
    assert.equal(await page.locator('#providerKey').inputValue(),'draft-only');
    await page.evaluate(()=>window.StudioI18n.setLocale('zh-CN'));
    page.once('dialog',d=>d.dismiss());await page.keyboard.press('Escape');
    assert.equal(await page.locator('#providerEditorDialog').isVisible(),true);
    page.once('dialog',d=>d.accept());await page.click('#cancelProviderEditor');
    await page.waitForFunction(()=>document.querySelector('#providerKey').value==='');
    // Explicitly selecting API text clears the old local text binding.
    execFileSync(python,['-c',`import sqlite3; c=sqlite3.connect(${JSON.stringify(db)}); c.execute("INSERT OR REPLACE INTO local_bindings VALUES('text','fixture-local-text')"); c.commit()`]);
    await page.click('[data-settings-tab="bindings"]');
    await chooseDropdown(page,'#defaultAgentModel',saved.id+':pro');
    page.once('dialog',d=>d.dismiss());await page.click('#navHome');
    assert.equal(await page.locator('#settingsWorkspace').isVisible(),true);
    assert.equal(await page.locator('#defaultAgentModel').inputValue(),saved.id+':pro');
    await page.click('#saveAgentModels');
    await page.waitForFunction(()=>document.querySelector('#bindingSaveStatus').textContent.includes('已保存'));
    execFileSync(python,['-c',`import sqlite3; c=sqlite3.connect(${JSON.stringify(db)}); assert not c.execute("SELECT 1 FROM local_bindings WHERE kind='text'").fetchone()`]);
    assert.equal((await config()).settings.default.model_alias,'pro');
    await page.click('[data-settings-tab="providers"]');
    // Fixed footer must remain usable even on short landscape windows.
    for(const [width,height] of [[1366,768],[1024,600],[800,600],[701,500],[390,844],[360,640],[667,375]]) {
      await page.setViewportSize({width,height});
      async function inView(selector) {
        const box=await page.locator(selector).boundingBox();
        assert(box&&box.x>=0&&box.y>=0&&box.x+box.width<=width+1&&box.y+box.height<=height+1,`${selector} clipped at ${width}x${height}: ${JSON.stringify(box)}`);
        assert(await page.locator(selector).evaluate(node=>{const b=node.getBoundingClientRect();return node.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));}),`${selector} covered at ${width}x${height}`);
      }
      await inView('#addProvider');
      await edit();await inView('#saveProvider');
      await page.locator('.model-name').first().fill('deepseek-flash');
      await inView('#saveProvider');await page.click('#saveProvider');
      await page.waitForSelector('#providerEditorDialog',{state:'hidden'});
      await page.click('[data-settings-tab="bindings"]');
      await inView('#defaultAgentModelToggle');await inView('#saveAgentModels');
      await chooseDropdown(page,'#defaultAgentModel',saved.id+':flash');
      await page.click('#saveAgentModels');
      await page.waitForFunction(()=>document.querySelector('#bindingSaveStatus').textContent.includes('已保存'));
      assert.equal((await config()).settings.default.model_alias,'flash');
      await page.click('[data-settings-tab="providers"]');
      assert.equal(await page.locator('.settings-main').evaluate(node=>node.scrollWidth>node.clientWidth+1),false,`overflow at ${width}x${height}`);
      if(width===390){await edit();await page.screenshot({path:'/tmp/omni-provider-mobile.png'});await page.click('#cancelProviderEditor');}
    }
    // Saved image credentials and mixed-model kinds survive text configuration.
    const all=await config();
    assert.equal(all.providers.find(p=>p.id===saved.id).models.filter(m=>m.kind==='image').length,1);
    const image=await (await fetch(base+'/api/image-editor/moark')).json();assert.equal(image.has_api_key,true);
    await page.setViewportSize({width:1440,height:900});
    await page.screenshot({path:path.join(root,'docs/screenshots/settings.png')});
    await edit();await page.screenshot({path:path.join(root,'docs/screenshots/models.png')});
    await page.click('#cancelProviderEditor');
    await page.click('#settingsBack');
    assert.equal(await page.locator('#settingsWorkspace').isVisible(),false);
    assert.deepEqual(errors,[]);
    console.log('PASS: provider directory/editor, validation, persistence, mixed models, key isolation, locale drafts, navigation guards and 7 compact viewports; no model requests');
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
