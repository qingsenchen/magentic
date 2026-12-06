/** Two distinct sources, trimmed clips and delayed media; no AI calls. */
const {chromium} = require(process.env.MAGENTIC_PLAYWRIGHT || 'playwright');
const {spawn,execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const root = path.resolve(__dirname, '../..');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  const dir = fs.mkdtempSync('/tmp/magentic-seek-');
  let server,browser,page;
  const probe=http.createServer();
  await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
  const port=probe.address().port,base=`http://127.0.0.1:${port}`;
  await new Promise(resolve=>probe.close(resolve));
  try {
    const firstFile=path.join(dir,'moving.mp4'),secondFile=path.join(dir,'blue.mp4');
    for(const [file,input] of [[firstFile,'testsrc2=s=320x180:r=24'],[secondFile,'color=c=blue:s=320x180:r=24']]) {
      execFileSync('ffmpeg',['-v','error','-f','lavfi','-i',input,'-t','5','-c:v','libx264','-pix_fmt','yuv420p',file]);
    }
    server=spawn('python3',['-m','studio.server','--provider','demo','--port',String(port),'--data-dir',dir,'--demo-video',firstFile],{cwd:root,stdio:'ignore'});
    for(let i=0;i<100;i++){try{if((await fetch(base+'/api/health')).ok)break;}catch{}await pause(100);}
    let state=await (await fetch(base+'/api/state')).json(), p=state.project;
    const uploaded=await fetch(`${base}/api/projects/${p.id}/upload`,{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Project-Revision':String(p.revision),'X-File-Name':'blue.mp4'},body:fs.readFileSync(secondFile)});
    assert.equal(uploaded.ok,true,await uploaded.text());
    state=await (await fetch(base+'/api/state')).json();p=state.project;
    const first=p.scenes[0],blue=p.scenes.at(-1),empty=p.scenes[1];
    first.trim_start=1;first.trim_end=4;blue.trim_start=.5;blue.trim_end=4.5;
    p.timeline_order=[first.id,blue.id,empty.id];
    const saved=await fetch(`${base}/api/projects/${p.id}`,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(p)});
    assert.equal(saved.ok,true,await saved.text());
    browser=await chromium.launch({headless:true,args:['--no-sandbox'],...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});
    page=await browser.newPage({viewport:{width:1600,height:1000}});
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    // Reproduce a fast project load before the last deferred editor module arrives.
    await page.route('**/timeline-editor.js',async route=>{await pause(300);await route.continue();});
    await page.route(`**/media/${blue.media_id}`,async route=>{await pause(160);await route.continue();});
    await page.goto(base);await page.waitForFunction(()=>!!window.StudioTimeline);
    await page.evaluate(()=>window.StudioWorkspaceLayout.openWorkspace('edit'));
    await page.waitForFunction(()=>document.getElementById('player').readyState>=2);
    await page.evaluate(()=>{
      window.seekEvents=[];const v=document.getElementById('player');
      for(const event of ['loadedmetadata','loadeddata','canplay','seeking','seeked','emptied','error'])v.addEventListener(event,()=>window.seekEvents.push({event,time:v.currentTime,ready:v.readyState,src:v.currentSrc,pending:window.StudioTimeline.hasPendingSeek}));
    });
    const settled=async(time,source,scene)=>{
      await page.waitForFunction(({time,source,scene})=>{
        const v=document.getElementById('player'),context=window.StudioAgentBridge.referenceContext();
        return context.selected===scene && !window.StudioTimeline.hasPendingSeek && !v.seeking && v.readyState>=2 && Math.abs(v.currentTime-source)<.045 && Math.abs(window.StudioTimeline.position-time)<.045;
      },{time,source,scene},{timeout:8000});
      await page.waitForFunction(()=>!document.querySelector('#videoStage .art-video-player').classList.contains('art-loading-show'));
      assert.equal(await page.locator('#videoStage .art-poster').evaluate(node=>getComputedStyle(node).display),'none','poster masks the decoded frame');
    };
    await page.evaluate(()=>window.StudioTimeline.seek(4.25));
    await settled(4.25,1.75,blue.id);
    const pixel=await page.locator('#player').evaluate(video=>{const c=document.createElement('canvas');c.width=c.height=1;c.getContext('2d').drawImage(video,0,0,1,1);return [...c.getContext('2d').getImageData(0,0,1,1).data];});
    assert(pixel[2]>200&&pixel[0]<30,'preview must show the blue source');
    // The metadata callback must not reset to trim_start on the next task/poll.
    await page.waitForTimeout(500);await settled(4.25,1.75,blue.id);
    await page.evaluate(()=>window.StudioTimeline.seek(.75));await settled(.75,1.75,first.id);
    const frame=()=>page.locator('#player').evaluate(video=>{const c=document.createElement('canvas');c.width=32;c.height=18;const x=c.getContext('2d');x.drawImage(video,0,0,32,18);return [...x.getImageData(0,0,32,18).data].join(',');});
    const earlier=await frame();
    await page.evaluate(()=>window.StudioTimeline.seek(2));await settled(2,3,first.id);
    assert.notEqual(await frame(),earlier,'paused seeking must change the decoded frame');
    // Fast drag back and forth across the boundary; the final position wins.
    const ruler=await page.locator('#ruler').boundingBox();
    await page.mouse.move(ruler.x+70+40*1,ruler.y+12);await page.mouse.down();
    for(const time of [4.75,.5,5,1.25,4.5])await page.mouse.move(ruler.x+70+40*time,ruler.y+12);
    await page.mouse.up();await settled(4.5,2,blue.id);
    // Seeking from source preview must return to the cut monitor.
    await page.click('#mediaLibraryTab');await page.locator(`[data-media-id="${first.media_id}"]`).click();
    await page.waitForSelector('#sourceWorkspace:not([hidden])');
    await page.evaluate(()=>window.StudioTimeline.seek(4));await settled(4,1.5,blue.id);
    assert.equal(await page.locator('#sourceWorkspace').isVisible(),false);
    assert.equal(await page.locator('.preview-section').isVisible(),true);
    // Missing media shows the empty state; it must not retain another clip or spinner.
    await page.evaluate(()=>window.StudioTimeline.seek(8));
    assert.equal(await page.locator('#videoStage .studio-player').isVisible(),false);
    assert.equal(await page.locator('#emptyPreview').isVisible(),true);
    assert.equal(await page.evaluate(()=>window.StudioTimeline.position),8);
    await page.evaluate(()=>window.StudioTimeline.seek(.5));await settled(.5,1.5,first.id);
    assert.deepEqual(errors,[]);
    console.log('Cross-source seek, trim offsets, decoded frames, rapid pointer dragging, paused loading, source preview and empty clips passed');
  } catch(error) {
    if(page)console.error(await page.evaluate(()=>({selected:window.StudioAgentBridge.referenceContext().selected,position:window.StudioTimeline.position,pending:window.StudioTimeline.hasPendingSeek,media:{time:document.getElementById('player').currentTime,ready:document.getElementById('player').readyState,seeking:document.getElementById('player').seeking},events:window.seekEvents})));
    throw error;
  } finally {
    await browser?.close();
    if(server&&server.exitCode===null){server.kill();await new Promise(resolve=>server.on('exit',resolve));}
    fs.rmSync(dir,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
