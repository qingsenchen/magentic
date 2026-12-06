/** Custom menus and durable clipboard against an isolated local project. */
const {chromium}=require(process.env.MAGENTIC_PLAYWRIGHT||'playwright');
const {spawn,execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const root=path.resolve(__dirname,'../..'),pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{
  const dir=fs.mkdtempSync('/tmp/magentic-menu-');let server,browser,page;
  const probe=http.createServer();await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));const port=probe.address().port,base=`http://127.0.0.1:${port}`;await new Promise(resolve=>probe.close(resolve));
  const api=async(route,body,method='POST')=>{const response=await fetch(base+route,body===undefined?{}:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const result=await response.json();assert(response.ok,JSON.stringify(result));return result;};
  try{
    const fixture=path.join(dir,'clip.mp4');execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=320x180:r=24','-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','5','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',fixture]);
    server=spawn('python3',['-m','studio.server','--provider','demo','--port',String(port),'--data-dir',dir,'--demo-video',fixture],{cwd:root,stdio:'ignore'});
    for(let i=0;i<100;i++){try{await api('/api/health');break;}catch{await pause(100);}}
    let p=(await api('/api/state')).project;const original=p.scenes[0],second=p.scenes[1],pid=p.id;
    original.trim_start=1;original.trim_end=4;
    p.finishing.subtitles=[{id:'test-subtitle',text:'测试字幕',start:0,end:2}];
    await api(`/api/projects/${pid}`,p,'PUT');
    const updated=(await api('/api/state')).project;
    await api(`/api/projects/${pid}/finishing`,{revision:updated.revision,finishing:p.finishing},'PUT');
    browser=await chromium.launch({headless:true,args:['--no-sandbox'],...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});
    page=await browser.newPage({viewport:{width:1600,height:1000}});
    const errors=[],dialogs=[];page.on('pageerror',error=>errors.push(error.message));page.on('dialog',async dialog=>{dialogs.push(dialog.message());await dialog.dismiss();});
    await page.goto(base);await page.waitForFunction(()=>!!window.StudioTimeline);
    await page.evaluate(()=>window.StudioWorkspaceLayout.openWorkspace('edit'));
    const menu=page.locator('#timelineContextMenu');
    const open=async selector=>{await page.waitForFunction(()=>!window.StudioTimeline.isBusy);await page.locator(selector).click({button:'right'});await menu.waitFor({state:'visible'});};
    const choose=async action=>{const button=menu.locator(`[data-clip-action="${action}"]`);await button.waitFor({state:'visible'});await page.waitForFunction(action=>!document.querySelector(`#timelineContextMenu [data-clip-action="${action}"]`).disabled,action);await button.click();await page.waitForFunction(()=>!window.StudioTimeline.isBusy);};
    const state=async()=> (await api('/api/state')).project;
    await open(`#timeline [data-scene="${original.id}"]`);
    const bounds=await menu.boundingBox();assert(bounds.x>=0&&bounds.y>=0&&bounds.y+bounds.height<=1000);
    await page.keyboard.press('ArrowDown');assert.equal(await page.evaluate(()=>document.activeElement.dataset.clipAction),'cut');
    await page.keyboard.press('Escape');assert.equal(await menu.isVisible(),false);
    const rev=(await state()).revision;
    await open(`#timeline [data-scene="${original.id}"]`);await choose('copy');
    assert.equal((await state()).revision,rev,'copy must not edit the sequence');
    await open(`#timeline [data-scene="${second.id}"]`);await choose('paste');
    p=await state();assert.equal(p.timeline_order.length,4);const added=p.timeline_order[1];
    const copy=p.scenes.find(c=>c.id===added);assert.equal(copy.trim_start,1);assert.equal(copy.trim_end,4);assert.notEqual(copy.media_id,original.media_id);
    await open(`#timeline [data-scene="${added}"]`);await choose('delete');
    p=await state();assert.equal(p.timeline_order.length,3);assert(p.scenes.some(c=>c.id===added),'resource must survive deletion from the cut');
    await open(`#timeline [data-scene="${original.id}"]`);await choose('cut');
    assert(!(await state()).timeline_order.includes(original.id));
    await open('#timelineAdd');await choose('paste');
    p=await state();assert(p.timeline_order.includes(original.id));assert.equal(p.scenes.length,4,'cut/paste must reuse the cut identity');
    const originalNode=page.locator(`#timeline [data-scene="${original.id}"]`);
    await originalNode.focus();await page.keyboard.press('Control+c');await page.waitForFunction(()=>!window.StudioTimeline.isBusy);
    await page.keyboard.press('Control+v');await page.waitForFunction(()=>!window.StudioTimeline.isBusy);
    p=await state();assert.equal(p.timeline_order.length,4);const pasted=p.timeline_order.find(id=>!([original.id,second.id,p.scenes[2].id].includes(id)));
    assert(pasted);
    await page.locator(`#timeline [data-scene="${pasted}"]`).focus();await page.keyboard.press('Backspace');await page.waitForFunction(()=>!window.StudioTimeline.isBusy);
    assert.equal((await state()).timeline_order.length,3);
    await page.fill('#chatInput','文字');await page.keyboard.press('Backspace');assert.equal(await page.locator('#chatInput').inputValue(),'文');assert.equal((await state()).timeline_order.length,3);
    // Remove every video occurrence and wait through a workspace poll.
    for(const id of (await state()).timeline_order){await open(`#timeline [data-scene="${id}"]`);await choose('delete');}
    await page.waitForTimeout(2000);
    assert.equal(await page.locator('#timeline .timeline-clip').count(),0);assert.equal(await page.locator('#player').isVisible(),false);
    await page.reload();await page.waitForFunction(()=>!!window.StudioTimeline);
    await open('#timelineAdd');await choose('paste');
    p=await state();assert.equal(p.timeline_order.length,1);const restored=p.timeline_order[0];
    await page.waitForFunction(()=>document.getElementById('player').readyState>=2);
    assert.equal(await page.locator('#videoStage .studio-player').isVisible(),true);
    // A detached sound and a subtitle use the same clipboard menu.
    await open(`#timeline [data-scene="${restored}"]`);await choose('detach');
    await page.reload();await page.waitForSelector('#soundtrackLane [data-sound]');
    const sound=(await state()).finishing.sounds[0];
    await open(`#soundtrackLane [data-sound="${sound.id}"]`);await choose('copy');
    await open(`#soundtrackLane [data-sound="${sound.id}"]`);await choose('paste');
    assert.equal((await state()).finishing.sounds.length,2);
    const copiedSound=(await state()).finishing.sounds.find(c=>c.id!==sound.id);
    await open(`#soundtrackLane [data-sound="${copiedSound.id}"]`);await choose('delete');
    assert.equal((await state()).finishing.sounds.length,1);
    await open('#subtitleLane [data-subtitle="test-subtitle"]');await choose('cut');
    assert.equal((await state()).finishing.subtitles.length,0);
    await open('#subtitleLane');await choose('paste');
    assert.equal((await state()).finishing.subtitles.length,1);
    await page.evaluate(()=>window.StudioTimeline.seek(1.25));
    await page.waitForFunction(()=>!window.StudioTimeline.hasPendingSeek);
    await open(`#timeline [data-scene="${restored}"]`);await choose('split');
    assert.equal((await state()).timeline_order.length,2);
    await page.evaluate(()=>window.StudioI18n.setLocale('en'));await open(`#timeline [data-scene="${restored}"]`);assert.equal(await menu.locator('[data-clip-action="cut"] span').textContent(),'Cut');
    if(process.env.MAGENTIC_SCREENSHOTS){fs.mkdirSync(process.env.MAGENTIC_SCREENSHOTS,{recursive:true});await page.screenshot({path:path.join(process.env.MAGENTIC_SCREENSHOTS,'timeline-menu.png')});}
    await page.keyboard.press('Escape');assert.equal((await api('/api/state')).jobs.length,0);assert.deepEqual(dialogs,[]);assert.deepEqual(errors,[]);
    console.log('Right-click copy/cut/paste/delete, keyboard, safe resources, empty preview, reload, sound/subtitle commands and translations passed');
  }catch(error){if(page){console.error(await page.evaluate(()=>({menu:document.getElementById('timelineContextMenu')?.innerText,error:document.getElementById('toast')?.textContent,busy:window.StudioTimeline?.isBusy})));await page.screenshot({path:'/tmp/magentic-menu-error.png'}).catch(()=>{});}throw error;}
  finally{await browser?.close();if(server&&server.exitCode===null){server.kill();await new Promise(resolve=>server.on('exit',resolve));}fs.rmSync(dir,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
