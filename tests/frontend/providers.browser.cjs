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
    await page.click('#headerMore > summary'); await page.click('#headerModels');
    await page.waitForSelector('#modelsDialog[open]');
    assert.equal(await page.locator('#providerList [data-provider]').count(),0);
    assert.equal(await page.locator('#providerName').inputValue(),'DeepSeek');
    await chooseDropdown(page, '#providerPreset', 'deepseek');
    assert.equal(await page.locator('.provider-model-row').count(),2);
    await page.fill('#providerKey',' test-placeholder ');
    // Native URL/number validation used to prevent submit with no API error.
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
    await page.waitForFunction(()=>document.querySelector('#providerDirty').textContent.startsWith('已保存 · 对话正在使用'));
    const saved=(await config()).providers.find(p=>p.preset==='deepseek');
    assert.equal(saved.name,'DeepSeek');assert.equal(saved.preset,'deepseek');assert.equal(saved.has_api_key,true);
    assert.deepEqual(saved.models.map(m=>m.model_name),['deepseek-flash','deepseek-v4-pro']);
    assert.equal(await page.locator('#providerKey').inputValue(),'');
    // The application stores the trimmed key; no real network request uses it.
    const db=path.join(temp,'studio.sqlite3');
    const {execFileSync}=require('node:child_process');
    execFileSync(python,['-c',`import sqlite3,pathlib; c=sqlite3.connect(${JSON.stringify(db)}); r=c.execute('SELECT key_ref FROM model_providers WHERE id=?',(${JSON.stringify(saved.id)},)).fetchone(); assert (pathlib.Path(${JSON.stringify(temp)})/'credentials'/r[0]).read_text()=='test-placeholder'`]);
    await page.fill('#providerName','DeepSeek 工作区');
    await page.click('#saveProvider');
    await page.waitForFunction(()=>document.querySelector('#providerDirty').textContent.startsWith('已保存 · 对话正在使用'));
    assert.equal((await config()).providers.length,2);
    await page.reload();
    await page.click('#headerMore > summary'); await page.click('#headerModels');
    await page.waitForSelector('#modelsDialog[open]');
    assert.equal(await page.locator('#providerName').inputValue(),'DeepSeek 工作区');
    assert.equal(await page.locator('#providerURL').inputValue(),'https://api.deepseek.com/v1');
    assert.equal(await page.locator('.model-tokens').first().inputValue(),'8192');
    assert.equal((await config()).providers.find(p=>p.id===saved.id).has_api_key,true);
    assert.equal(await page.locator('#providerList [data-provider]').count(),1);
    // An explicitly selected API must take effect over a previous local text binding.
    execFileSync(python,['-c',`import sqlite3; c=sqlite3.connect(${JSON.stringify(db)}); c.execute("INSERT OR REPLACE INTO local_bindings VALUES('text','fixture-local-text')"); c.commit()`]);
    await page.click('[data-model-section="agentModelBindings"]');
    await chooseDropdown(page,'#defaultAgentModel',saved.id+':pro');
    await page.click('#saveAgentModels');
    await page.waitForFunction(()=>document.querySelector('#providerTestResult').textContent.includes('Agent 默认模型和角色分工已保存'));
    execFileSync(python,['-c',`import sqlite3; c=sqlite3.connect(${JSON.stringify(db)}); assert not c.execute("SELECT 1 FROM local_bindings WHERE kind='text'").fetchone()`]);
    await page.click('[data-model-section="providerForm"]');
    await page.fill('#providerName','DeepSeek 工作区');
    await page.click('#saveProvider');
    await page.waitForFunction(()=>document.querySelector('#providerDirty').textContent.startsWith('已保存 · 对话正在使用'));
    assert.equal((await config()).settings.default.model_alias,'pro');
    const beforeMedia=(await config()).settings;
    const beforeMediaProjects=(await (await fetch(base+'/api/state')).json()).projects;
    await page.click('#openImageAPI');
    await page.waitForSelector('#imageApiDialog[open]');
    await page.fill('#imageApiKey','independent-image-key');
    await page.click('#imageApiForm [type=submit]');
    await page.waitForSelector('#imageApiDialog[open]',{state:'detached'});
    assert.deepEqual((await config()).settings,beforeMedia);
    assert.equal(await page.locator('#imageApiKey').inputValue(),'');
    await page.click('#openVideoAPI');
    await page.waitForSelector('#videoApiDialog[open]');
    await page.fill('#videoApiKey','independent-video-key');
    await page.click('#videoApiForm [type=submit]');
    await page.waitForSelector('#videoApiDialog[open]',{state:'detached'});
    assert.deepEqual((await config()).settings,beforeMedia);
    assert.equal(await page.locator('#providerList [data-provider]').count(),1);
    // Saving image/video credentials does not create a project from the home page.
    assert.deepEqual((await (await fetch(base+'/api/state')).json()).projects,beforeMediaProjects);
    execFileSync(python,['-c',`import sqlite3,pathlib; c=sqlite3.connect(${JSON.stringify(db)}); d=pathlib.Path(${JSON.stringify(temp)})/'credentials'; image=c.execute("SELECT key_ref FROM model_providers WHERE id='6d6f61726b696d61676573000000000001'").fetchone()[0]; video=c.execute('SELECT key_ref FROM video_api_settings').fetchone()[0]; chat=c.execute('SELECT key_ref FROM model_providers WHERE id=?',(${JSON.stringify(saved.id)},)).fetchone()[0]; assert (d/image).read_text()=='independent-image-key'; assert (d/video).read_text()=='independent-video-key'; assert (d/chat).read_text()=='test-placeholder'`]);
    // Compact laptops, narrow tablets, phones and short landscape windows.
    for(const [width,height] of [[1366,768],[1024,600],[800,600],[701,500],[390,844],[360,640],[667,375]]) {
      await page.setViewportSize({width,height});
      await page.evaluate(()=>document.querySelector('.models-content').scrollTop=0);
      async function inView(selector) {
        const box=await page.locator(selector).boundingBox();
        assert(box&&box.x>=0&&box.y>=0&&box.x+box.width<=width+1&&box.y+box.height<=height+1,`${selector} clipped at ${width}x${height}: ${JSON.stringify(box)}`);
        const hit=await page.locator(selector).evaluate(node=>{const b=node.getBoundingClientRect();return node.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));});
        assert(hit,`${selector} covered at ${width}x${height}`);
      }
      await inView('#saveProvider');await inView('#saveAgentModels');
      await chooseDropdown(page, '#providerPreset', 'custom');
      await chooseDropdown(page, '#providerPreset', 'deepseek');
      await page.locator('.model-name').first().fill('deepseek-flash');
      await inView('#saveProvider');
      await page.click('#saveProvider');
      await page.waitForFunction(()=>document.querySelector('#providerDirty').textContent.startsWith('已保存 · 对话正在使用'));
      // Reach model selection without scrolling through every provider field.
      await page.click('[data-model-section="agentModelBindings"]');
      await inView('#defaultAgentModelToggle');
      await chooseDropdown(page, '#defaultAgentModel',saved.id+':flash');
      await page.click('#saveAgentModels');
      await page.waitForFunction(()=>document.querySelector('#providerTestResult').textContent.includes('Agent 默认模型和角色分工已保存'));
      assert.equal((await config()).settings.default.model_alias,'flash');
      const overflow=await page.locator('.models-content').evaluate(node=>node.scrollWidth>node.clientWidth+1);
      assert.equal(overflow,false,`horizontal scroll in settings at ${width}x${height}`);
      await page.click('[data-model-section="providerForm"]');
      if(width===390)await page.screenshot({path:path.join(os.tmpdir(),'magentic-provider-mobile.png')});
      if(width===1024)await page.screenshot({path:path.join(os.tmpdir(),'magentic-provider-compact.png')});
    }
    assert.deepEqual(errors,[]);
    console.log('PASS: DeepSeek persistence, main model selection, independent image/video credentials and visible save actions across 7 compact viewports; no model requests');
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
