const chooseDropdown = require("./dropdown-helper.cjs");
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
  const bodies = [];
  const mock = http.createServer((req, res) => {
    let raw = ''; req.on('data', chunk => raw += chunk);
    req.on('end', () => {
      bodies.push(JSON.parse(raw)); requests++;
      const message = requests === 1
        ? {role:'assistant', content:null, tool_calls:[{id:'open-script',type:'function',function:{name:'open_workspace',arguments:JSON.stringify({workspace:'create'})}}]}
        : {role:'assistant',content:'已打开文稿，可以直接编辑。'};
      res.setHeader('Content-Type','application/json');
      res.end(JSON.stringify({choices:[{message,finish_reason:message.tool_calls?'tool_calls':'stop'}],usage:{prompt_tokens:100,completion_tokens:20,prompt_tokens_details:{cached_tokens:60}}}));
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
    const config = await api('/api/model-providers',{name:'Test',preset:'custom',base_url:`http://127.0.0.1:${mock.address().port}/v1`,models:[{alias:'text',model_name:'mock'},{alias:'writer',model_name:'mock-writer'}]});
    const response = await fetch(base+'/api/agent-models',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({default:{provider_id:config.providers[0].id,model_alias:'text'},roles:{writer:{provider_id:config.providers[0].id,model_alias:'writer'}}})});
    if(!response.ok)throw Error('model binding failed');
    await page.reload();
    await page.waitForFunction(()=>document.getElementById('chatModelInfo').textContent.includes('Test / text'));
    await page.fill('#chatInput','@');
    await page.waitForSelector('#agentMentionMenu:not([hidden])');
    if(await page.locator('#agentMentionMenu [role=option]').count() !== 10) throw Error('incomplete agent catalog');
    await page.screenshot({path:path.join(root,'.local/agent-mentions.png')});
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    if(await page.locator('#chatInput').inputValue() !== '@编剧 ') throw Error('keyboard mention selection failed');
    if(requests)throw Error('Enter submitted instead of selecting');
    await page.fill('#chatInput','@编剧 @港');
    await page.waitForSelector('#agentMentionMenu:not([hidden])');
    await page.keyboard.press('Tab');
    if(await page.locator('#chatInput').inputValue() !== '@编剧 @港剧 ') throw Error('style selection failed');
    await page.fill('#chatInput','@编剧 @港剧 请打开文稿，我来编辑。');
    await page.click('#chatSend');
    await page.waitForSelector('#scriptEditor textarea',{timeout:15000});
    await page.waitForFunction(()=>!document.getElementById('chatInput').disabled);
    if(bodies[0].model !== 'mock-writer')throw Error('mention model binding ignored');
    if(!bodies[0].messages[0].content.includes('风格顾问：港剧'))throw Error('mentioned style missing');
    if(!await page.locator('.chat-agent-event').first().textContent().then(text=>text.includes('编剧')&&text.includes('港剧')))throw Error('mention identity missing');
    await page.fill('#chatInput','下一步建议是什么？');
    await page.click('#chatSend');
    await page.waitForFunction(()=>!document.getElementById('chatInput').disabled);
    if(bodies.at(-1).model !== 'mock')throw Error('mention leaked into next turn');
    await page.click('#headerMore > summary');
    await page.click('#returnConversation');
    await page.reload();
    await page.waitForSelector('.chat-assistant');
    if(!await page.evaluate(()=>window.StudioWorkspaceLayout.isHome()))throw Error('history replay exposed editor');
    for(const width of [390,768,1440]) {
      await page.setViewportSize({width,height:900});
      if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('overflow '+width);
      if(!await page.locator('#chatSend').isVisible())throw Error('composer inaccessible '+width);
    }
    await page.fill('#chatInput','@wr');
    await page.waitForSelector('#agentMentionMenu:not([hidden])');
    await page.click('#agentMentionMenu [role=option]');
    if(await page.locator('#chatInput').inputValue() !== '@编剧 ')throw Error('English ID search or pointer selection failed');
    await page.fill('#chatInput','@');
    await page.keyboard.press('Escape');
    if(!await page.locator('#agentMentionMenu').isHidden())throw Error('Escape did not close menu');
    await page.fill('#chatInput','');
    await page.click('.chat-workspace-links [data-open-workspace=edit]');
    await page.waitForSelector('.timeline-section');
    await page.reload();
    await page.waitForSelector('.timeline-section');
    if(await page.evaluate(()=>window.StudioWorkspaceLayout.isHome()))throw Error('workspace choice not saved');
    await page.click('#headerMore > summary');
    await page.locator(".header-submenu").evaluate(node => node.open = true);
    await page.click('#openUsage');
    await page.waitForSelector('#usageRecords tr time');
    const stats = await api('/api/usage?source=api');
    if(stats.summary.requests!==3 || stats.summary.input_tokens!==300 || stats.summary.cached_tokens!==180)throw Error('usage counters incorrect');
    if(!await page.locator('#usageSummary').textContent().then(text=>text.includes('300')&&text.includes('180')&&text.includes('60.0%')))throw Error('usage summary not rendered');
    await chooseDropdown(page, '#usageKind','audio');
    await page.waitForFunction(()=>document.getElementById('usageGroups').textContent.includes('暂无调用记录'));
    await chooseDropdown(page, '#usageKind','');
    await page.waitForSelector('#usageRecords tr time');
    await page.evaluate(()=>window.StudioI18n.setLocale('en'));
    if(!await page.locator('#usageDialog h2').textContent().then(text=>text==='Usage'))throw Error('usage i18n missing');
    for(const width of [390,1440]) {
      await page.setViewportSize({width,height:1000});
      if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('usage overflows');
    }
    await page.screenshot({path:path.join(root,'.local/usage.png')});
    await page.locator('#usageDialog .close-dialog').click();
    if(errors.length)throw Error(errors.join('\n'));
    console.log('conversation entry, model setup, LLM workspace request, no replay, manual opening, persistence, @mention keyboard/pointer/style routing and mobile passed');
  } finally {
    await browser?.close();
    if(server && server.exitCode===null){server.kill();await new Promise(resolve=>server.on('exit',resolve));}
    await new Promise(resolve=>mock.close(resolve));fs.rmSync(temp,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
