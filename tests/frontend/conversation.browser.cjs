/** First visit stays conversational; explicit tool requests reveal one workspace. */
const { chromium } = require(process.env.MAGENTIC_PLAYWRIGHT || 'playwright');
const { spawn } = require('node:child_process');
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '../..');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  const temp = fs.mkdtempSync('/tmp/magentic-conversation-');
  let server, browser;
  let requests = 0;
  const mock = http.createServer((req, res) => {
    let raw = ''; req.on('data', chunk => raw += chunk);
    req.on('end', () => {
      JSON.parse(raw); requests++;
      const message = requests === 1
        ? {role:'assistant', content:null, tool_calls:[{id:'open-script',type:'function',function:{name:'open_workspace',arguments:JSON.stringify({workspace:'create'})}}]}
        : {role:'assistant',content:'已打开文稿，可以直接编辑。'};
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({choices:[{message,finish_reason:message.tool_calls?'tool_calls':'stop'}]}));
    });
  });
  await new Promise(resolve => mock.listen(0,'127.0.0.1',resolve));
  const base = 'http://127.0.0.1:8198';
  async function api(route, body) {
    const response = await fetch(base+route, body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {});
    const value = await response.json(); if (!response.ok) throw Error(JSON.stringify(value)); return value;
  }
  try {
    server = spawn('python3',['-m','studio.server','--provider','demo','--port','8198','--data-dir',temp],{cwd:root,stdio:'ignore'});
    for (let i=0;i<100;i++) { try {await api('/api/health');break;} catch {await pause(100);} }
    browser = await chromium.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{}),args:['--no-sandbox']});
    const page = await browser.newPage({viewport:{width:1440,height:1000}});
    const errors=[]; page.on('pageerror', e=>errors.push(e.message));
    await page.goto(base);
    await page.waitForSelector('[data-setup-model]');
    for (const selector of ['.library','.editor','.inspector','.rail','.workspace-bar','#exportProject']) {
      if (await page.locator(selector).isVisible()) throw Error('first visit exposed '+selector);
    }
    await page.keyboard.press('Escape');
    if (!await page.evaluate(()=>window.StudioWorkspaceLayout.isHome())) throw Error('Escape exposed editor');
    fs.mkdirSync(path.join(root,'.local'),{recursive:true});
    await page.screenshot({path:path.join(root,'.local/conversation-first.png')});
    await page.click('[data-setup-model]');
    await page.waitForSelector('#modelsDialog[open]');
    await page.locator('#modelsDialog .close-dialog').click();
    if (!await page.evaluate(()=>window.StudioWorkspaceLayout.isHome())) throw Error('model setup exposed editor');
    const config = await api('/api/model-providers',{name:'Test',preset:'custom',base_url:`http://127.0.0.1:${mock.address().port}/v1`,models:[{alias:'text',model_name:'mock'}]});
    const response = await fetch(base+'/api/agent-models',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({default:{provider_id:config.providers[0].id,model_alias:'text'},roles:{}})});
    if(!response.ok)throw Error('model binding failed');
    await page.reload();
    await page.waitForFunction(()=>!document.getElementById('chatSend').disabled);
    await page.fill('#chatInput','请打开文稿，我来编辑。');
    await page.click('#chatSend');
    await page.waitForSelector('#scriptEditor textarea',{timeout:15000});
    await page.waitForFunction(()=>!document.getElementById('chatInput').disabled);
    await page.click('#returnConversation');
    await page.reload();
    await page.waitForSelector('.chat-assistant');
    if(!await page.evaluate(()=>window.StudioWorkspaceLayout.isHome()))throw Error('history replay exposed editor');
    for(const width of [390,768,1440]) {
      await page.setViewportSize({width,height:900});
      if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('overflow '+width);
      if(!await page.locator('#chatSend').isVisible())throw Error('composer inaccessible '+width);
    }
    await page.click('.chat-workspace-links [data-open-workspace=edit]');
    await page.waitForSelector('.timeline-section');
    await page.reload();
    await page.waitForSelector('.timeline-section');
    if(await page.evaluate(()=>window.StudioWorkspaceLayout.isHome()))throw Error('workspace choice not saved');
    if(errors.length)throw Error(errors.join('\n'));
    console.log('conversation entry, model setup, LLM workspace request, no replay, manual opening, persistence and mobile passed');
  } finally {
    await browser?.close();
    if(server && server.exitCode===null){server.kill();await new Promise(resolve=>server.on('exit',resolve));}
    await new Promise(resolve=>mock.close(resolve));fs.rmSync(temp,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
