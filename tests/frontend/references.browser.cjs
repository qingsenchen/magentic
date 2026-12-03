/** Optional browser smoke test. Uses a mock model and disposable project data. */
const { chromium } = require(process.env.MAGENTIC_PLAYWRIGHT || "playwright");
const { spawn } = require("node:child_process");
const http = require("node:http"),
  fs = require("node:fs"),
  path = require("node:path");
const root = path.resolve(__dirname, "../..");
(async () => {
  const dir = fs.mkdtempSync("/tmp/reference-ui-");
  let browser, server;
  const requests = [];
  const model = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (x) => (raw += x));
    req.on("end", () => {
      const body = JSON.parse(raw);
      requests.push(body);
      const tools = body.messages.filter((m) => m.role === "tool");
      let message;
      if (!tools.length) {
        const context = body.messages.find(
          (m) =>
            m.role === "system" && m.content.startsWith("当前项目与选中分镜"),
        );
        const p = JSON.parse(
          context.content.split("：").slice(1).join("："),
        ).project;
        const user = body.messages
          .filter((m) => m.role === "user")
          .at(-1).content;
        const refs = JSON.parse(user.split("：\n")[1]);
        const target = refs.find((r) => r.kind === "dialogue");
        message = {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "adjust",
              type: "function",
              function: {
                name: "update_dialogue",
                arguments: JSON.stringify({
                  clip_id: target.id,
                  revision: p.revision,
                  volume: 0.5,
                }),
              },
            },
          ],
        };
      } else
        message = {
          role: "assistant",
          content: "已将引用对白的音量调整为50%。",
        };
      setTimeout(() => {
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            choices: [
              { finish_reason: tools.length ? "stop" : "tool_calls", message },
            ],
          }),
        );
      }, 200);
    });
  });
  await new Promise((r) => model.listen(0, "127.0.0.1", r));
  try {
    server = spawn(
      "python3",
      [
        "-m",
        "studio.server",
        "--port",
        "8194",
        "--provider",
        "demo",
        "--data-dir",
        dir,
      ],
      { cwd: root, stdio: "ignore" },
    );
    for (let i = 0; i < 80; i++) {
      try {
        if ((await fetch("http://127.0.0.1:8194/api/health")).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    const api = async (path, body, method = "POST") =>
      (
        await fetch("http://127.0.0.1:8194" + path, {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      ).json();
    const config = await api("/api/model-providers", {
      name: "引用测试模型",
      preset: "custom",
      base_url: `http://127.0.0.1:${model.address().port}/v1`,
      models: [{ alias: "agent", model_name: "mock" }],
    });
    await api(
      "/api/agent-models",
      {
        default: { provider_id: config.providers[0].id, model_alias: "agent" },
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
    await page.goto("http://127.0.0.1:8194");
    await page.waitForFunction(() => !!window.StudioWorkspaceLayout);
    await page.evaluate(() => window.StudioWorkspaceLayout.openWorkspace("edit"));
    await page.waitForSelector(".scene-item", { state: "attached" });
    await page.click("#storyLibraryTab");
    await page.click("#addDialogue");
    await page.fill("#dialogueTitle", "角色 A · 旁白");
    await page.fill("#dialogueText", "让城市在清晨醒来。");
    await page.waitForTimeout(900);
    await page.click('[data-dock-tab="chat"]');
    const drop = page.locator("#chatInput");
    await page.locator(".scene-item").nth(1).dragTo(drop);
    await page.waitForFunction(
      () =>
        document.querySelectorAll("#chatReferences .chat-reference").length ===
        1,
    );
    await page.locator("#timeline .timeline-clip").nth(1).dragTo(drop);
    if ((await page.locator("#chatReferences .chat-reference").count()) !== 1)
      throw Error("duplicate reference");
    await page.locator("#sourceTrack [data-scene]").first().dragTo(drop);
    await page.locator(".reference-grip").first().dragTo(drop);
    await page.waitForFunction(
      () =>
        document.querySelectorAll("#chatReferences .chat-reference").length ===
        3,
    );
    await page.locator("#chatContext").dragTo(drop);
    await page.waitForFunction(
      () =>
        document.querySelectorAll("#chatReferences .chat-reference").length ===
        4,
    );
    await page
      .locator('#chatReferences [data-remove-reference^="project:"]')
      .click();
    await page.click("#referencePreview");
    if ((await page.locator("#chatReferences .chat-reference").count()) !== 4)
      throw Error("preview click missing");
    await page
      .locator('#chatReferences [data-remove-reference^="scene:"]')
      .last()
      .click();
    await page.fill(
      "#chatInput",
      "把引用的对白音量调为50%，其他元素保持不变。",
    );
    await page.screenshot({
      path: path.join(dir, "element-references.png"),
      fullPage: true,
    });
    await page.click("#chatSend");
    await page.waitForFunction(
      () =>
        document
          .querySelector("#chatMessages")
          .textContent.includes("已将引用对白的音量调整为50%"),
      null,
      { timeout: 15000 },
    );
    await page.waitForFunction(
      () => !document.querySelector("#chatInput").disabled,
    );
    if (
      (await page.locator(".chat-sent-references .chat-reference").count()) !==
      3
    )
      throw Error("missing persisted references");
    if ((await page.locator("#dialogueVolume").inputValue()) !== "50")
      throw Error("tool failed to sync");
    await page.reload();
    await page.waitForSelector(".chat-sent-references .chat-reference");
    if (
      (await page.locator(".chat-sent-references .chat-reference").count()) !==
      3
    )
      throw Error("reload failed");
    // Timeline reorder still works after dragging a video into chat.
    const before = await page
      .locator("#timeline .timeline-clip")
      .evaluateAll((xs) => xs.map((x) => x.dataset.scene));
    await page
      .locator("#timeline .timeline-clip")
      .first()
      .dragTo(page.locator("#timeline .timeline-clip").last());
    await page.waitForTimeout(900);
    const after = await page
      .locator("#timeline .timeline-clip")
      .evaluateAll((xs) => xs.map((x) => x.dataset.scene));
    if (before.join() === after.join()) throw Error("reorder regressed");
    await page.click("#closeChat");
    await page
      .locator(".scene-item")
      .first()
      .dragTo(page.locator("#toggleChat"));
    await page.waitForFunction(
      () => !document.getElementById("aiPanel").hidden,
    );
    if ((await page.locator("#chatReferences .chat-reference").count()) !== 1)
      throw Error("closed panel drop failed");
    if (errors.length) throw Error(errors.join("\n"));
    console.log(
      "scene/video/source/dialogue/project drag, dedupe/remove, preview shortcut, LLM tool target, history, reorder and collapsed-chat drop passed",
    );
  } finally {
    if (browser) await browser.close();
    server?.kill();
    await new Promise((r) => model.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
