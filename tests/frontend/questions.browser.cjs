/** Local mock only: choice → continuation → explicit action approval. */
const { chromium } = require(process.env.MAGENTIC_PLAYWRIGHT || 'playwright');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const root = path.resolve(__dirname, '../..');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  const dir = fs.mkdtempSync('/tmp/magentic-questions-');
  let server, browser;
  const calls = [];
  const question = '如何处理未生成的镜头？';
  const mock = http.createServer((req, res) => {
    let raw = '';
    req.on('data', chunk => raw += chunk);
    req.on('end', () => {
      const body = JSON.parse(raw);
      calls.push(body);
      const text = body.messages.filter(message => message.role === 'user').at(-1).content;
      const context = body.messages.find(message => message.role === 'system' && message.content.startsWith('当前项目与选中分镜'));
      const project = JSON.parse(context.content.slice(context.content.indexOf('：') + 1)).project;
      let tool, args;
      if (text.includes('我的选择是：删除镜头')) {
        tool = 'delete_scene';
        args = {scene_id: project.scenes[0].id, revision: project.revision};
      } else if (text.includes('生成第一镜')) {
        tool = 'generate_scenes';
        args = {scene_ids: [project.scenes[0].id], revision: project.revision};
      } else if (!text.includes('我的选择是：')) {
        tool = 'request_user_input';
        args = {question, revision: project.revision, options: [
          {label: '移出剪辑', description: '保留镜头与提示词'},
          {label: '删除镜头', description: '删除故事中的镜头'},
        ]};
      }
      const message = tool
        ? {role:'assistant', content:null, tool_calls:[{id:`call-${calls.length}`, type:'function', function:{name:tool, arguments:JSON.stringify(args)}}]}
        : {role:'assistant', content:'已记录处理范围。'};
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({choices:[{message, finish_reason:tool ? 'tool_calls' : 'stop'}]}));
    });
  });
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
  const probe = http.createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${probe.address().port}`;
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const api = async (route, body, method = 'POST') => {
    const response = await fetch(base + route, body === undefined ? {} : {
      method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
    });
    const value = await response.json();
    if (!response.ok) throw Error(JSON.stringify(value));
    return value;
  };
  try {
    server = spawn('python3', ['-m','studio.server','--provider','demo','--port',String(port),'--data-dir',dir], {cwd:root, stdio:'ignore'});
    for (let i = 0; i < 100; i++) {
      try { await api('/api/health'); break; } catch { await pause(100); }
    }
    const config = await api('/api/model-providers', {name:'Mock',preset:'custom',base_url:`http://127.0.0.1:${mock.address().port}/v1`,models:[{alias:'text',model_name:'mock'}]});
    await api('/api/agent-models', {default:{provider_id:config.providers[0].id,model_alias:'text'},roles:{}}, 'PUT');
    browser = await chromium.launch({headless:true, args:['--no-sandbox'], ...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {})});
    const page = await browser.newPage({viewport:{width:1440,height:1000}});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base);
    await page.waitForFunction(() => document.getElementById('chatModelInfo').textContent.includes('Mock'));
    const initial = await api('/api/state');
    const pid = initial.project.id;
    const state = () => api(`/api/projects/${pid}/production`);
    const pending = page.locator('.approval-pending');
    const submit = pending.locator('[data-decision="approve"]');
    const send = async text => {
      await page.fill('#chatInput', text);
      await page.click('#chatSend');
      await page.waitForFunction(() => !!document.querySelector('.approval-pending [data-decision="reject"]:not(:disabled)'));
    };

    await send('处理未生成的镜头');
    assert.equal(calls.length, 1, 'question must yield without another LLM request');
    assert.equal(await page.locator('dialog[open]').count(), 0);
    assert.equal(await pending.locator('input:checked').count(), 0, 'no implicit selection');
    assert.equal(await submit.isDisabled(), true);
    await pending.locator('input[value="0"]').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await pending.locator('input[value="1"]').isChecked(), true);
    await pending.locator('[data-question-answer]').fill('只删除第一镜');
    await pause(2000); // A production poll must not reset the answer.
    await page.evaluate(() => window.StudioI18n.setLocale('en'));
    assert.equal(await pending.locator('input[value="1"]').isChecked(), true);
    assert.equal(await pending.locator('[data-question-answer]').inputValue(), '只删除第一镜');
    assert.equal(await submit.textContent(), 'Submit answer');
    await page.evaluate(() => window.StudioI18n.setLocale('zh-CN'));
    for (const width of [390, 1440]) {
      await page.setViewportSize({width,height:1000});
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      assert.equal(await submit.isVisible(), true);
    }
    if (process.env.MAGENTIC_SCREENSHOTS) {
      fs.mkdirSync(process.env.MAGENTIC_SCREENSHOTS, {recursive:true});
      await page.screenshot({path:path.join(process.env.MAGENTIC_SCREENSHOTS, 'question-pending.png')});
    }
    assert.equal((await api('/api/state')).project.revision, initial.project.revision);
    await page.reload();
    await page.waitForSelector('.approval-pending .question-options');
    assert.equal(await pending.locator('.approval-heading strong').textContent(), question);
    await page.waitForFunction(() => !document.querySelector('.question-options input').disabled);
    await pending.locator('input[value="1"]').check();
    await pending.locator('[data-question-answer]').fill('只删除第一镜');
    await page.fill('#chatInput', '保留我的下一条草稿');
    await pending.locator('[data-question-answer]').focus();
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('.approval-pending .approval-destructive:not(:disabled)');
    assert.equal(calls.length, 2, 'answer must continue exactly once');
    assert.equal(await page.locator('#chatInput').inputValue(), '保留我的下一条草稿');
    assert.equal((await api('/api/state')).project.scenes.length, initial.project.scenes.length, 'choosing deletion must not execute it');
    assert.equal(await page.locator('.approval-approved .approval-answer').textContent(), '删除镜头；只删除第一镜');
    // A failed approval stays reviewable and can be retried.
    const approvalRoute = '**/api/projects/*/approvals/*';
    await page.route(approvalRoute, route => route.fulfill({status:503, contentType:'application/json', body:JSON.stringify({error:'模拟服务暂不可用'})}));
    await submit.click();
    await page.waitForSelector('.approval-pending .workflow-error:not([hidden])');
    assert.equal((await api('/api/state')).project.scenes.length, initial.project.scenes.length);
    await page.unroute(approvalRoute);
    await submit.evaluate(button => { button.click(); button.click(); });
    await page.waitForFunction(async ({pid, count}) => {
      const result = await fetch(`/api/projects/${pid}/production`).then(response => response.json());
      return result.approvals.length === count && result.approvals.every(card => card.status === 'approved');
    }, {pid, count:2});
    assert.equal((await api('/api/state')).project.scenes.length, initial.project.scenes.length - 1);
    assert.equal(calls.length, 2, 'approval must not trigger another model request');

    await send('生成第一镜');
    assert.equal(await submit.textContent(), '确认生成');
    await pending.locator('[data-decision="reject"]').click();
    await page.waitForFunction(() => !document.querySelector('.approval-pending'));
    assert.equal((await api('/api/state')).jobs.length, 0, 'cancel must enqueue nothing');

    await send('重新选择处理方式');
    // A custom answer needs no radio selection; network failure keeps it in the draft.
    await pending.locator('[data-question-answer]').fill('只处理第二镜 <保留素材>');
    await page.route('**/api/projects/*/chat', route => route.request().method() === 'POST'
      ? route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'模拟发送失败'})})
      : route.continue());
    await submit.click();
    await page.waitForFunction(() => document.getElementById('chatInput').value.includes('只处理第二镜 <保留素材>'));
    assert.equal((await state()).approvals[0].result.answer, '只处理第二镜 <保留素材>');
    assert.equal(await page.locator('.approval-pending').count(), 0);
    await page.unroute('**/api/projects/*/chat');
    await page.click('#chatSend');
    await page.waitForSelector('.chat-assistant .chat-prose');
    await page.waitForFunction(() => !document.querySelector('.chat-thinking'));
    assert.equal(calls.length, 5);
    assert.equal(await page.locator('#chatInput').inputValue(), '');
    await page.reload();
    await page.waitForSelector('.approval-answer');
    assert.equal(await page.locator('.approval-pending').count(), 0);
    for (const width of [390, 1440]) {
      await page.setViewportSize({width,height:900});
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    }
    if (process.env.MAGENTIC_SCREENSHOTS) {
      fs.mkdirSync(process.env.MAGENTIC_SCREENSHOTS, {recursive:true});
      await page.screenshot({path:path.join(process.env.MAGENTIC_SCREENSHOTS, 'questions.png'),fullPage:true});
    }
    assert.deepEqual(errors, []);
    console.log('UI choices, keyboard, draft preservation, reload, explicit deletion, retry, cancel, custom answer and continuation recovery passed');
  } finally {
    await browser?.close();
    if (server && server.exitCode === null) { server.kill(); await new Promise(resolve => server.on('exit', resolve)); }
    await new Promise(resolve => mock.close(resolve));
    fs.rmSync(dir, {recursive:true,force:true});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
