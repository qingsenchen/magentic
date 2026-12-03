/** Standalone editing from an empty project, preview sync, persistence and restore. */
const { chromium } = require(process.env.MAGENTIC_PLAYWRIGHT || 'playwright');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  const temp = fs.mkdtempSync('/tmp/magentic-finishing-browser-');
  let server, browser;
  const probe = http.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  async function api(route, body, method='POST') {
    const response = await fetch(base+route, body===undefined?{}:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const data = await response.json();
    assert(response.ok, JSON.stringify(data));
    return data;
  }
  try {
    server=spawn('python3',['-m','studio.server','--provider','demo','--data-dir',temp,'--port',String(port)],{cwd:root,stdio:'ignore'});
    for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok)break;}catch{}await pause(100);}
    browser=await chromium.launch({headless:true,args:['--no-sandbox'],...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});
    const page=await browser.newPage({viewport:{width:1600,height:1050}}), errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(base);
    await page.waitForFunction(()=>!!window.StudioAgentBridge?.referenceContext().projectId);
    const pid=await page.evaluate(()=>window.StudioAgentBridge.referenceContext().projectId);
    async function open(id){await page.click('#headerMore > summary');await page.click('#'+id);await page.waitForSelector('#finishingDialog[open]');}
    await open('openSubtitles');
    await page.click('[data-add-cue]');
    // Import replaces an unsaved empty row without trying to save it first.
    await page.setInputFiles('#subtitleInput',{name:'captions.srt',mimeType:'text/plain',buffer:Buffer.from('1\n00:00:00,100 --> 00:00:01,500\n独立字幕\n')});
    await page.waitForFunction(()=>document.querySelector('[data-value="text"]')?.value==='独立字幕');
    await page.evaluate(()=>window.StudioI18n.setLocale('en'));
    assert.equal(await page.locator('[data-value="text"]').inputValue(),'独立字幕');
    await page.click('[data-save]');
    await page.waitForSelector('#finishingDialog',{state:'hidden'});
    assert.equal((await api(`/api/projects/${pid}/finishing`)).finishing.subtitles[0].text,'独立字幕');
    await open('openOutput');
    await page.click('[data-preset="1080,1920"]');
    await page.check('[data-output="burn_subtitles"]');
    await page.click('[data-save]');
    await page.waitForSelector('#finishingDialog',{state:'hidden'});
    const tone=path.join(temp,'tone.wav');
    execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=440:duration=1',tone]);
    await open('openSoundtrack');
    await page.setInputFiles('#soundInput',tone);
    await page.waitForSelector('#soundAsset option',{state:'attached'});
    await page.click('[data-add-sound]');
    await page.fill('[data-value="fade_in"]','0.2');
    await page.fill('[data-value="volume"]','0.3');
    await page.click('[data-save]');
    await page.waitForSelector('#finishingDialog',{state:'hidden'});
    // A stale dialog must not silently overwrite edits from the assistant.
    await open('openOutput');
    const fresh=await api(`/api/projects/${pid}/finishing`);
    fresh.finishing.output.fps=30;
    await api(`/api/projects/${pid}/finishing`,{revision:fresh.revision,finishing:fresh.finishing},'PUT');
    await page.click('[data-save]');
    await page.waitForFunction(()=>document.querySelector('#finishingError').textContent.length>0);
    assert.equal((await api(`/api/projects/${pid}/finishing`)).finishing.output.fps,30);
    await page.locator('#finishingDialog .close-dialog').click();
    let p=(await api('/api/state?project='+pid)).project;
    p.scenes[0].prompt='preview';
    p=(await api(`/api/projects/${pid}`,p,'PUT')).project;
    await api(`/api/projects/${pid}/generate`,{scene_ids:[p.scenes[0].id]});
    for(let i=0;i<100;i++){p=(await api('/api/state?project='+pid)).project;if(p.scenes[0].media_id)break;await pause(100);}
    await page.evaluate(async id=>{await window.StudioAgentBridge.sync(id);window.StudioWorkspaceLayout.openWorkspace('edit');},pid);
    await page.waitForSelector('#player:not([hidden])');
    await page.locator('#player').evaluate(video=>{video.currentTime=.5;});
    await page.waitForSelector('#subtitleOverlay:not([hidden])');
    assert.equal(await page.locator('#subtitleOverlay').innerText(),'独立字幕');
    assert.equal(await page.locator('#soundtrackLane .finishing-clip').count(),1);
    await page.reload();
    await page.waitForFunction(()=>window.StudioAgentBridge?.referenceContext().project?.finishing?.output.fps===30);
    // A bundle can be downloaded and reimported as a new independent project.
    await page.click('#headerMore > summary');
    await page.locator('.header-submenu > summary').click();
    const downloadWait=page.waitForEvent('download');
    await page.click('#backupProject');
    const download=await downloadWait, bundle=path.join(temp,'backup.zip');
    await download.saveAs(bundle);
    await page.setInputFiles('#bundleInput',bundle);
    await page.waitForFunction(old=>window.StudioAgentBridge?.referenceContext().projectId&&window.StudioAgentBridge.referenceContext().projectId!==old,pid);
    const restored=await page.evaluate(()=>window.StudioAgentBridge.referenceContext().project);
    assert.equal(restored.finishing.subtitles[0].text,'独立字幕');
    assert.equal(restored.finishing.sounds.length,1);
    for(const width of [390,1600]){
      await page.setViewportSize({width,height:900});
      await open('openSubtitles');
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      await page.locator('#finishingDialog .close-dialog').click();
    }
    assert.deepEqual(errors,[]);
    console.log('Standalone subtitles, audio, settings, stale protection, preview, backup and mobile: passed');
  } finally {
    await browser?.close();server?.kill();if(server)await new Promise(resolve=>server.exitCode!==null?resolve():server.once('exit',resolve));fs.rmSync(temp,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exit(1);});
