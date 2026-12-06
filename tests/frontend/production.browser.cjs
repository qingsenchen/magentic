/** Optional full production smoke test with mock LLM and synthetic media. */
const { chromium } = require(process.env.MAGENTIC_PLAYWRIGHT || "playwright");
const { spawn } = require("node:child_process");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
const http = require("node:http"),
  fs = require("node:fs");
(async () => {
  const dir = fs.mkdtempSync("/tmp/production-ui-");
  let browser, server;
  const calls = [];
  const plan = {
    title: "面包的秘密",
    summary: "10秒温暖故事：先制造误解，再让细节揭示善意。",
    mode: "replace",
    story: { markdown: "# 面包的秘密\n\n狐狸把面包掰碎，喂给树下的小鸟。" },
    shots: [
      {
        title: "误解",
        prompt: "红狐狸在面包店门口拿走一块面包，再掰成碎屑，暖光电影写实。",
        camera: "低机位跟拍，切面包碎屑特写。",
        purpose: "让观众误以为狐狸贪吃，埋下碎面包伏笔。",
        dialogue: "",
      },
      {
        title: "真相",
        prompt: "同一红狐狸把碎面包轻放在受伤的小鸟旁，雪林暖光。",
        camera: "碎面包特写缓慢拉远，揭示小鸟。",
        purpose: "回收第一镜伏笔，反转动机，以善意落幕。",
        dialogue: "",
      },
    ],
  };
  const mock = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (x) => (raw += x));
    req.on("end", () => {
      const body = JSON.parse(raw);
      calls.push(body);
      const tools = body.messages.filter((m) => m.role === "tool");
      let message;
      if (!tools.length) {
        message = { role: "assistant", content: null, tool_calls: [{ id: "delegate", type: "function", function: {
          name: "handoff_agent", arguments: JSON.stringify({agent_id: "writer", styles: ["anime"], task: "设计故事与镜头方案"})
        }}] };
      } else if (tools.length === 1) {
        const context = body.messages.find(
          (m) =>
            m.role === "system" && m.content.startsWith("当前项目与选中分镜"),
        );
        const p = JSON.parse(
          context.content.split("：").slice(1).join("："),
        ).project;
        message = {
          role: "assistant",
          content: "我会先给你看故事结构与分镜方案。",
          tool_calls: [
            {
              id: "plan",
              type: "function",
              function: {
                name: "propose_production",
                arguments: JSON.stringify({ ...plan, revision: p.revision }),
              },
            },
          ],
        };
      } else
        message = {
          role: "assistant",
          content: "方案已准备好，包含伏笔与温暖反转，请在卡片中确认。",
        };
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          choices: [
            { finish_reason: tools.length ? "stop" : "tool_calls", message },
          ],
        }),
      );
    });
  });
  await new Promise((r) => mock.listen(0, "127.0.0.1", r));
  try {
    server = spawn(
      "python3",
      [
        "-m",
        "studio.server",
        "--port",
        "8195",
        "--provider",
        "demo",
        "--data-dir",
        dir,
      ],
      { cwd: root, stdio: "ignore" },
    );
    for (let i = 0; i < 80; i++) {
      try {
        if ((await fetch("http://127.0.0.1:8195/api/health")).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    const api = async (path, body, method = "POST") =>
      (
        await fetch("http://127.0.0.1:8195" + path, {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      ).json();
    const cfg = await api("/api/model-providers", {
      name: "测试导演模型",
      preset: "custom",
      base_url: `http://127.0.0.1:${mock.address().port}/v1`,
      models: [{ alias: "director", model_name: "mock" }],
    });
    await api(
      "/api/agent-models",
      {
        default: { provider_id: cfg.providers[0].id, model_alias: "director" },
        roles: {},
      },
      "PUT",
    );
    browser = await chromium.launch({
      ...(process.env.CHROME_PATH
        ? { executablePath: process.env.CHROME_PATH }
        : {}),
      headless: true,
      args: ["--no-sandbox"],
    });
    const page = await browser.newPage({
      locale: "zh-CN",
      viewport: { width: 1700, height: 1100 },
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("http://127.0.0.1:8195");
    await page.waitForFunction(() => !!window.StudioWorkspaceLayout);
    await page.evaluate(() => window.StudioWorkspaceLayout.openWorkspace("edit"));
    await page.waitForSelector(".scene-item", { state: "attached" });
    if (await page.locator("#chatRole").count()) throw Error("chat should not expose a role selector");
    if (await page.locator("#ideaDialog,#openIdea,.idea-expectations").count()) throw Error("fixed production wizard remains");
    await page.click("[data-workspace=create]");
    await page.click("#storyDiscuss");
    await page.fill("#chatInput", "狐狸偷面包的温暖小故事，请准备两个镜头供我审阅。");
    await page.locator("#chatForm").evaluate(form => form.requestSubmit());
    await page.waitForSelector(".approval-pending [data-plan-start]", { timeout: 15000 });
    await page.waitForSelector(".chat-agent-event small");
    if (!(await page.locator(".chat-agent-event").allTextContents()).some(text => text.includes("编剧") && text.includes("日漫")))
      throw Error("specialist and style handoff are missing from the conversation");
    await page.waitForFunction(
      () => !document.querySelector("[data-plan-start]").disabled,
    );
    if ((await page.locator(".scene-item").count()) !== 3)
      throw Error("project changed before approval");
    if (await page.locator("dialog[open]").count()) throw Error("approval opened a modal");
    if (!await page.locator("#chatMessages .approval-pending").count()) throw Error("approval is outside the transcript");
    await page.locator(".approval-pending .approval-details > summary").click();
    await page.waitForSelector(".approval-pending .plan-script-editor textarea");
    if (await page.locator(".plan-voice").isVisible()) throw Error("voice controls shown without dialogue");
    if (await page.locator(".approval-pending .plan-section").getAttribute("open") !== null) throw Error("shot properties should be optional");
    await page.locator(".approval-pending .plan-section > summary").click();
    await page.locator(".plan-shot > summary").first().click();
    await page.locator(".plan-shot-options > summary").first().click();
    await page.locator('[data-plan-field="camera"]').first().fill("固定机位，保留冲泡动作。");
    await page.locator('[data-plan-field="dialogue"]').first().fill("准备器具。");
    if (!await page.locator(".plan-voice").isVisible()) throw Error("voice controls missing after dialogue edit");
    await page.locator('[data-plan-field="dialogue"]').first().fill("");
    if (await page.locator(".plan-voice").isVisible()) throw Error("unused voice controls remain visible");
    await page.locator('.approval-pending .plan-script-editor textarea').fill('# 咖啡教程\n\n**准备器具**，介绍冲泡步骤。\n');
    if (await page.locator('[data-plan-field="story.hook"]').count()) throw Error('fixed narrative fields remain');
    await page
      .locator(".approval-pending .plan-overview [data-plan-field=title]")
      .fill("面包的秘密 · 用户确认");
    await page.evaluate(()=>window.StudioI18n.setLocale("en"));
    if (await page.locator('.approval-pending .plan-script-editor textarea').inputValue() !== '# 咖啡教程\n\n**准备器具**，介绍冲泡步骤。\n') throw Error('locale switch lost Markdown');
    if(await page.locator(".approval-pending .plan-overview [data-plan-field=title]").inputValue() !== "面包的秘密 · 用户确认")throw Error("locale switch lost plan edits");
    if(!await page.locator("[data-plan-start]").textContent().then(text=>text.includes("Apply and generate")))throw Error("plan labels not translated");
    if(await page.locator('[data-plan-field="camera"]').first().inputValue() !== "固定机位，保留冲泡动作。")throw Error("locale switch lost camera notes");
    if(!await page.locator('[data-plan-field="camera"]').first().isVisible())throw Error("locale switch collapsed optional fields");
    await page.evaluate(()=>window.StudioI18n.setLocale("zh-CN"));
    await page.screenshot({
      path: path.join(dir, "production-plan.png"),
      fullPage: true,
    });
    await page.click("[data-plan-start]");
    await page.waitForSelector(".approval-approved");
    if (await page.locator(".approval-approved [data-plan-start]").count()) throw Error("approval can execute twice");
    await page.waitForFunction(
      () => document.querySelectorAll(".scene-item").length === 2,
      { timeout: 15000 },
    );
    await page.waitForSelector('.approval-pending [data-decision="approve"]', {timeout:25000});
    if (await page.locator('#productionStatus,.ai-panel-heading,#chatModelConfig').count()) throw Error('redundant chat chrome remains');
    await page.reload();
    await page.waitForSelector('.approval-pending [data-decision="approve"]');
    if (await page.locator('dialog[open]').count()) throw Error('confirmation opened a modal');
    await page.click('.approval-pending [data-decision="approve"]');
    await page.waitForFunction(async()=>{
      const state=await fetch('/api/state').then(r=>r.json());
      return state.jobs.some(job=>job.kind==='export'&&job.status==='complete');
    }, null, {timeout:20000});
    const finalState=await (await page.request.get('http://127.0.0.1:8195/api/state')).json();
    const exported=finalState.jobs.find(job=>job.kind==='export'&&job.status==='complete');
    const response=await page.request.get(`http://127.0.0.1:8195/media/${exported.media_id}?download=1`);
    if(response.status()!==200 || (await response.body()).length<1000)throw Error('invalid export');
    await page.screenshot({
      path: path.join(dir, "production-complete.png"),
      fullPage: true,
    });
    if (!calls[0].messages[0].content.includes("Markdown"))
      throw Error("story guidance missing");
    await page.setViewportSize({ width: 390, height: 844 });
    if (
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      )
    )
      throw Error("mobile overflow");
    if (errors.length) throw Error(errors.join("\n"));
    console.log(
      "freeform chat, optional plan properties, edit preservation, generation approval, reload and export passed",
    );
  } finally {
    if (browser) await browser.close();
    if (server && server.exitCode === null) {
      server.kill();
      await new Promise(resolve => server.on('exit', resolve));
    }
    await new Promise((r) => mock.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
