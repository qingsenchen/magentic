/** Library copies, cut reordering and one shared scale across all tracks. */
const {chromium}=require(process.env.MAGENTIC_PLAYWRIGHT||'playwright');
const {spawn,execFileSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const root=path.resolve(__dirname,'../..');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{
  const dir=fs.mkdtempSync('/tmp/magentic-drag-zoom-');let server,browser,page;
  const probe=http.createServer();await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
  const port=probe.address().port,base=`http://127.0.0.1:${port}`;await new Promise(resolve=>probe.close(resolve));
  const api=async(route,body,method='POST')=>{
    const response=await fetch(base+route,body===undefined?{}:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const value=await response.json();assert(response.ok,JSON.stringify(value));return value;
  };
  try {
    const fixture=path.join(dir,'fixture.mp4');
    execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=320x180:r=24','-t','5','-c:v','libx264','-pix_fmt','yuv420p',fixture]);
    server=spawn('python3',['-m','studio.server','--provider','demo','--port',String(port),'--data-dir',dir,'--demo-video',fixture],{cwd:root,stdio:'ignore'});
    for(let i=0;i<100;i++){try{await api('/api/health');break;}catch{await pause(100);}}
    let p=(await api('/api/state')).project;
    const source=structuredClone(p.scenes[0]),oldCount=p.scenes.length+60;
    p.scenes[0].trim_start=1;p.scenes[0].trim_end=4;
    for(let i=0;i<60;i++)p.scenes.push({...p.scenes[1],id:randomUUID(),title:'片段 '+(i+1)});
    p.timeline_order=p.scenes.map(scene=>scene.id);
    await api(`/api/projects/${p.id}`,p,'PUT');
    browser=await chromium.launch({headless:true,args:['--no-sandbox'],...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});
    page=await browser.newPage({viewport:{width:1600,height:1000}});
    const errors=[],violations=[];page.on('pageerror',error=>errors.push(error.message));
    await page.exposeFunction('policyError',message=>violations.push(message));
    await page.addInitScript(()=>document.addEventListener('securitypolicyviolation',event=>window.policyError(event.violatedDirective)));
    await page.goto(base);await page.waitForFunction(()=>!!window.StudioTimeline&&!!window.StudioAgentBridge.referenceContext().project);
    await page.evaluate(()=>window.StudioWorkspaceLayout.openWorkspace('edit'));
    await page.click('#mediaLibraryTab');
    const resource=page.locator(`[data-media-id="${source.media_id}"]`);
    assert.equal(await resource.getAttribute('draggable'),'true');
    const first=page.locator(`#timeline [data-scene="${source.id}"]`);
    await resource.dragTo(first,{targetPosition:{x:1,y:20}});
    await page.waitForFunction(count=>window.StudioAgentBridge.referenceContext().project.scenes.length===count,oldCount+1);
    let saved=(await api('/api/state')).project;
    const inserted=saved.timeline_order[0];assert.notEqual(inserted,source.id);
    assert.equal(saved.scenes.find(c=>c.id===source.id).trim_start,1);
    assert.equal(saved.scenes.find(c=>c.id===source.id).trim_end,4);
    assert.equal(saved.scenes.find(c=>c.id===inserted).trim_start,0);
    assert.equal(saved.scenes.find(c=>c.id===inserted).trim_end,5);
    await resource.dragTo(page.locator('#timelineAdd'));
    await page.waitForFunction(count=>window.StudioAgentBridge.referenceContext().project.scenes.length===count,oldCount+2);
    saved=(await api('/api/state')).project;
    const last=saved.timeline_order.at(-1);assert.notEqual(last,inserted);
    assert.notEqual(saved.scenes.find(c=>c.id===last).media_id,saved.scenes.find(c=>c.id===inserted).media_id);
    // Reorder an existing clip without creating another resource.
    await first.scrollIntoViewIfNeeded();
    const target=await first.boundingBox();
    await page.locator(`#timeline [data-scene="${inserted}"]`).dragTo(first,{targetPosition:{x:target.width-2,y:20}});
    await page.waitForFunction(id=>window.StudioAgentBridge.referenceContext().project.timeline_order[0]===id,source.id);
    await page.waitForFunction(()=>document.getElementById('saveState').textContent==='已保存到本机');
    assert.equal((await api('/api/state')).project.scenes.length,oldCount+2);
    const geometry=()=>page.evaluate(id=>{
      const px=window.StudioTimeline.pixelsPerSecond;
      return {px,video:parseFloat(document.querySelector(`#timeline [data-scene="${id}"]`).style.width),audio:parseFloat(document.querySelector(`#sourceTrack [data-scene="${id}"]`).style.width),scroll:document.querySelector('.timeline-scroll').scrollLeft};
    },source.id);
    const initial=await geometry();assert.equal(initial.px,40);
    await page.click('#timelineZoomOut');
    const reduced=await geometry();assert(reduced.px<initial.px);assert(Math.abs(reduced.video-3*reduced.px)<.01);assert(Math.abs(reduced.audio-reduced.video)<.01);
    await page.click('#timelineZoomIn');
    assert(Math.abs((await geometry()).px-initial.px)<.01);
    await page.click('#timelineFit');
    await page.waitForFunction(()=>document.querySelector('.timeline-scroll').scrollWidth<=document.querySelector('.timeline-scroll').clientWidth+2);
    assert.equal(await page.locator('#timelineFit').getAttribute('aria-pressed'),'true');
    const fitted=await geometry();assert(fitted.px<initial.px);assert(Math.abs(fitted.audio-fitted.video)<.01);
    assert(await page.locator('#ruler span').count()<30,'ruler must stay bounded');
    await page.reload();await page.waitForFunction(()=>!!window.StudioTimeline&&!!window.StudioAgentBridge.referenceContext().project);
    assert.equal(await page.locator('#timelineFit').getAttribute('aria-pressed'),'true');
    await page.waitForFunction(()=>document.querySelector('.timeline-scroll').scrollWidth<=document.querySelector('.timeline-scroll').clientWidth+2);
    await page.evaluate(()=>window.StudioTimeline.seek(100));
    const position=await page.evaluate(()=>window.StudioTimeline.position);
    const before=await geometry();
    const box=await page.locator('.timeline-scroll').boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+25);await page.keyboard.down('Control');await page.mouse.wheel(0,-100);await page.keyboard.up('Control');
    await page.waitForFunction(old=>window.StudioTimeline.pixelsPerSecond>old,before.px);
    assert.equal(await page.evaluate(()=>window.StudioTimeline.position),position);
    // Seek uses the current scale after zooming, rather than the former fixed 40px.
    const scale=(await geometry()).px;
    const desired=102;
    await page.locator('#ruler').click({position:{x:70+desired*scale,y:12}});
    assert(Math.abs(await page.evaluate(()=>window.StudioTimeline.position)-desired)<.05);
    assert.equal((await api('/api/state')).jobs.length,0);
    await page.click('#timelineFit');
    if(process.env.MAGENTIC_SCREENSHOTS){fs.mkdirSync(process.env.MAGENTIC_SCREENSHOTS,{recursive:true});await page.screenshot({path:path.join(process.env.MAGENTIC_SCREENSHOTS,'timeline-drag-zoom.png')});}
    for(const width of [800,390]){
      await page.setViewportSize({width,height:1000});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      assert.equal(await page.locator('#timelineZoom').isVisible(),true);
    }
    assert.deepEqual(errors,[]);assert.deepEqual(violations,[]);
    console.log('Library drag copies, insertion/append/reorder, independent trims, shared audio/video zoom, fit, persistence, wheel and scaled seeking passed');
  }catch(error){if(page){await page.screenshot({path:'/tmp/magentic-drag-zoom-error.png'}).catch(()=>{});console.error(await page.evaluate(()=>({count:window.StudioAgentBridge?.referenceContext().project?.scenes.length,error:document.getElementById('toast')?.textContent,zoom:window.StudioTimeline?.pixelsPerSecond})));}throw error;}
  finally{await browser?.close();if(server&&server.exitCode===null){server.kill();await new Promise(resolve=>server.on('exit',resolve));}fs.rmSync(dir,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
