/** Real media and local assets only; never calls an AI provider. */
const {chromium} = require(process.env.MAGENTIC_PLAYWRIGHT || 'playwright');
const {spawn, execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const root = path.resolve(__dirname, '../..');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  const dir = fs.mkdtempSync('/tmp/magentic-player-');
  const fixture = path.join(dir, 'fixture.mp4');
  const probe = http.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port, base = `http://127.0.0.1:${port}`;
  await new Promise(resolve => probe.close(resolve));
  let server, browser, page;
  const errors = [], violations = [], external = [];
  try {
    execFileSync('ffmpeg', ['-v','error','-f','lavfi','-i','testsrc2=s=320x180:r=24','-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','5','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',fixture]);
    server = spawn('python3', ['-m','studio.server','--provider','demo','--port',String(port),'--data-dir',dir,'--demo-video',fixture], {cwd:root,stdio:'ignore'});
    for (let i=0; i<100; i++) {
      try { if ((await fetch(base+'/api/health')).ok) break; } catch {}
      await pause(100);
    }
    browser = await chromium.launch({headless:true,args:['--no-sandbox'],...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {})});
    page = await browser.newPage({viewport:{width:1600,height:1000}});
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (!request.url().startsWith(base)) external.push(request.url()); });
    await page.exposeFunction('reportViolation', value => violations.push(value));
    await page.addInitScript(() => document.addEventListener('securitypolicyviolation', event => {
      window.reportViolation(`${event.violatedDirective}: ${event.blockedURI}`);
    }));
    await page.goto(base);
    await page.waitForFunction(() => !!window.StudioWorkspaceLayout && !!window.StudioMediaPlayers);
    await page.evaluate(() => window.StudioWorkspaceLayout.openWorkspace('edit'));
    await page.waitForFunction(() => document.getElementById('player').readyState >= 1);
    const state = await (await page.request.get(base+'/api/state')).json();
    const first = state.project.scenes[0], mediaUrl = `/media/${first.media_id}`;
    const monitor = page.locator('#videoStage .studio-player');
    await monitor.waitFor({state:'visible'});
    assert.equal(await page.locator('#player').evaluate(video => video.controls), false);
    assert.equal(await monitor.isVisible(), true);
    assert.equal(await page.locator('#downloadScene,#previewCaption,.preview-footer').count(),0);
    await monitor.locator('.art-control-playAndPause').click();
    await page.waitForFunction(() => document.getElementById('player').currentTime > 0.15);
    await monitor.locator('.art-control-playAndPause').click();
    assert.equal(await page.locator('#player').evaluate(video => video.paused), true);
    // Seek through ArtPlayer, and verify the editor's playhead follows the same node.
    const progress = monitor.locator('.art-progress');
    const bounds = await progress.boundingBox();
    await progress.click({position:{x:bounds.width * 0.4,y:bounds.height / 2}});
    await page.waitForFunction(() => Math.abs(window.StudioTimeline.position - 2) < 0.15);
    await page.evaluate(() => window.StudioTimeline.seek(1));
    await page.waitForFunction(() => Math.abs(document.getElementById('player').currentTime - 1) < 0.1);
    await monitor.locator('[data-frame-step="1"]').click();
    await page.waitForFunction(() => Math.abs(document.getElementById('player').currentTime - 25/24) < .001);
    await monitor.locator('[data-frame-step="-1"]').click();
    await page.waitForFunction(() => Math.abs(document.getElementById('player').currentTime - 1) < .001);
    await monitor.locator('.art-control-volume').click();
    assert.equal(await page.locator('#player').evaluate(video => video.muted), true);
    // No duplicate Space action from the document-level timeline handler.
    await monitor.locator('.art-video-player').focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(() => !document.getElementById('player').paused);
    await page.keyboard.press('Space');
    await page.waitForFunction(() => document.getElementById('player').paused);
    await monitor.locator('.art-control-fullscreen').click();
    await page.waitForFunction(() => !!document.fullscreenElement);
    assert.equal(await page.locator('#subtitleOverlay').evaluate(node => document.fullscreenElement.contains(node)), true);
    await monitor.locator('.art-control-fullscreen').click();
    await page.waitForFunction(() => !document.fullscreenElement);
    const time = await page.locator('#player').evaluate(video => video.currentTime);
    await page.evaluate(() => window.StudioI18n.setLocale('en'));
    assert.equal(await monitor.locator('.art-control-playAndPause').getAttribute('aria-label'), 'Play');
    assert.equal(await monitor.locator('.art-control-playbackRate').getAttribute('aria-label'), 'Playback speed');
    assert(Math.abs(await page.locator('#player').evaluate(video => video.currentTime) - time) < 0.1);
    await monitor.locator('.art-control-playbackRate').focus();
    await page.keyboard.press('Enter');
    await monitor.locator('.art-selector-item[data-value="1.5"]').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#player').evaluate(video => video.playbackRate), 1.5);
    await monitor.locator('.art-selector-item[data-value="1"]').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#player').evaluate(video => video.playbackRate), 1);
    await page.evaluate(() => window.StudioI18n.setLocale('zh-CN'));
    await page.click('#storyLibraryTab');
    await page.locator(`#sceneList [data-scene="${state.project.scenes[1].id}"]`).click();
    assert.equal(await monitor.isVisible(), false, 'empty scene must not retain player chrome');
    await page.locator(`#sceneList [data-scene="${first.id}"]`).click();
    await page.waitForFunction(() => document.getElementById('player').readyState >= 2);
    await page.click('#openCandidates');
    for (const id of ['candidatePlayerA','candidatePlayerB']) {
      await page.waitForFunction(id => document.getElementById(id).readyState >= 2, id);
      assert.equal(await page.locator('#'+id).evaluate(video => video.controls), false);
      assert.equal(await page.locator('#'+id).evaluate(video => video.closest('.studio-player') !== null), true);
    }
    await page.click('#playCandidates');
    await page.waitForFunction(() => ['candidatePlayerA','candidatePlayerB'].every(id => !document.getElementById(id).paused));
    await page.click('#pauseCandidates');
    await page.locator('#candidatesDialog .close-dialog').click();
    await page.click('#mediaLibraryTab');
    await page.locator(`[data-media-id="${first.media_id}"]`).click();
    await page.waitForSelector('#sourceWorkspace .studio-player:not([hidden])');
    await page.waitForFunction(() => document.getElementById('sourcePlayer').readyState >= 2);
    await page.locator('#sourceWorkspace .art-control-playAndPause').click();
    await page.waitForFunction(() => !document.getElementById('sourcePlayer').paused);
    await page.click('#returnCut');
    assert.equal(await page.locator('#sourcePlayer').evaluate(video => video.paused), true);
    // Splitting keeps the original media element and working controls.
    await page.evaluate(() => { window.testOriginalVideo = document.getElementById('player'); window.StudioTimeline.seek(2); });
    await page.click('#splitClip');
    await page.waitForFunction(() => window.StudioAgentBridge.referenceContext().project.scenes.length === 4);
    assert.equal(await page.evaluate(() => document.getElementById('player') === window.testOriginalVideo), true);
    assert.equal(await monitor.count(), 1);
    // Simulate a dynamically rendered library preview and its subsequent removal.
    await page.evaluate(url => {
      const host = document.createElement('section'); host.id = 'dynamicPlayerTest'; host.className = 'asset-version';
      const video = document.createElement('video'); video.id = 'dynamicVideo'; video.src = url; video.controls = true; video.className = 'asset-preview';
      host.append(video); document.body.append(host);
    }, mediaUrl);
    await page.waitForFunction(() => !!window.StudioMediaPlayers.get('dynamicVideo'));
    assert.equal(await page.locator('#dynamicVideo').evaluate(video => video.controls), false);
    await page.evaluate(() => { window.testDynamicVideo = document.getElementById('dynamicVideo'); document.getElementById('dynamicPlayerTest').remove(); });
    await page.waitForFunction(() => !window.StudioMediaPlayers.get(window.testDynamicVideo));
    if (process.env.MAGENTIC_SCREENSHOTS) fs.mkdirSync(process.env.MAGENTIC_SCREENSHOTS, {recursive:true});
    for (const width of [1600, 1100, 800, 390]) {
      await page.setViewportSize({width,height:1000});
      await page.waitForTimeout(100);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'overflow at '+width);
      if (process.env.MAGENTIC_SCREENSHOTS) await page.screenshot({path:path.join(process.env.MAGENTIC_SCREENSHOTS, `player-${width}.png`)});
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(violations, []);
    assert.deepEqual(external, []);
    console.log('ArtPlayer playback, seeking/playhead, Space, mute, fullscreen, locale, empty states, A/B, source, splitting, dynamic previews, CSP and local assets passed');
  } catch (error) {
    console.error({errors, violations, external});
    if (page) {
      console.error(await page.evaluate(() => {const v=document.getElementById('player');return {video:v?.outerHTML,ready:v?.readyState,error:v?.error?.message,codec:v?.canPlayType('video/mp4; codecs="avc1.42E01E"'),players:document.querySelectorAll('.studio-player').length};}));
      await page.screenshot({path:'/tmp/magentic-player-error.png'}).catch(() => {});
    }
    throw error;
  } finally {
    await browser?.close();
    if (server && server.exitCode === null) { server.kill(); await new Promise(resolve => server.on('exit', resolve)); }
    fs.rmSync(dir, {recursive:true,force:true});
  }
})().catch(error => {console.error(error); process.exitCode = 1;});
