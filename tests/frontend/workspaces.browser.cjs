/** Writing and editing views; candidates and audio stay within editing. */
const { chromium } = require(process.env.MAGENTIC_PLAYWRIGHT || "playwright");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs"),
  path = require("node:path");
const root = path.resolve(__dirname, "../.."),
  base = "http://127.0.0.1:8195";
(async () => {
  const temp = fs.mkdtempSync("/tmp/magentic-taskviews-");
  let browser, server;
  async function start() {
    server = spawn(
      "python3",
      [
        "-m",
        "studio.server",
        "--provider",
        "demo",
        "--port",
        "8195",
        "--data-dir",
        temp,
      ],
      { cwd: root, stdio: "ignore" },
    );
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(base + "/api/health")).ok) return;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    throw Error("startup failed");
  }
  async function api(route, body, method = "POST") {
    const r = await fetch(
      base + route,
      body
        ? {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {},
    );
    const data = await r.json();
    if (!r.ok) throw Error(JSON.stringify(data));
    return data;
  }
  try {
    await start();
    let { project } = await api("/api/state");
    const identity = project.id,
      shot = project.scenes[0];
    for (let n = 0; n < 2; n++) {
      const { job_ids } = await api(`/api/projects/${identity}/generate`, {
        scene_ids: [shot.id],
      });
      for (let i = 0; i < 200; i++) {
        const state = await api("/api/state?project=" + identity);
        if (
          state.jobs.some((j) => j.id === job_ids[0] && j.status === "complete")
        ) {
          project = state.project;
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    browser = await chromium.launch({
      headless: true,
      ...(process.env.CHROME_PATH
        ? { executablePath: process.env.CHROME_PATH }
        : {}),
      args: ["--no-sandbox"],
    });
    const context = await browser.newContext({
      locale: "zh-CN",
      viewport: { width: 1600, height: 1100 },
    });
    let page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base);
    await page.waitForFunction(() => !!window.StudioWorkspaceLayout);
    await page.evaluate(() => window.StudioWorkspaceLayout.openWorkspace("edit"));
    await page.waitForSelector(".timeline-clip");
    if (!(await page.locator("#mediaLibrary").isVisible()))
      throw Error("edit lacks media library");
    await page.click("[data-workspace=create]");
    await page
      .locator("#scriptEditor textarea")
      .fill("# 咖啡冲泡指南\n\n**准备器具**\n\n- 滤杯\n- 咖啡豆\n\n<script>alert(1)</script>");
    if (await page.locator("[data-story-field]").count()) throw Error("fixed story fields remain");
    await page.click("#scriptEditor .markdown-toggle");
    if (!(await page.locator("#scriptEditor .markdown-preview h1").textContent()).includes("咖啡")) throw Error("Markdown heading not rendered");
    if (await page.locator("#scriptEditor .markdown-preview script").count()) throw Error("script HTML executed");
    await page.click("#scriptEditor .markdown-toggle");
    await page
      .locator("[data-story-shot]")
      .first()
      .locator("[data-shot-field=chapter]")
      .fill("第一幕 · 雪林");
    await page
      .locator("[data-story-shot]")
      .first()
      .locator("[data-shot-field=purpose]")
      .fill("观众先误解狐狸的动机");
    await page.click("#storyLibraryTab");
    await page.click("#libraryResizer");
    await page.locator("#libraryResizer").focus();
    await page.keyboard.press("ArrowRight");
    const createWidth = await page
      .locator(".library")
      .evaluate((n) => n.getBoundingClientRect().width);
    await page.click("[data-workspace=edit]");
    if (await page.locator("[data-workspace=generate],[data-workspace=sound]").count())
      throw Error("duplicate task tabs remain");
    await page.click("#openCandidates");
    if (!(await page.locator("#candidatesDialog .candidate-compare").isVisible()))
      throw Error("editing lacks candidate comparison");
    if ((await page.locator("#candidatesDialog .candidate-card").count()) !== 2)
      throw Error("candidate history missing");
    await page.locator("#candidatesDialog .close-dialog").click();
    await page.locator(".media-item").last().click();
    if (!(await page.locator("#sourceWorkspace").isVisible()))
      throw Error("source preview missing");
    const adopted = (await api("/api/state?project=" + identity)).project
      .scenes[0].media_id;
    if (adopted !== project.scenes[0].media_id)
      throw Error("source preview mutated cut");
    await page.click("#sourceAdopt");
    await page.waitForFunction(
      () =>
        document.getElementById("sourceMeta").textContent === "已采用到时间线",
    );
    await page.click("#returnCut");
    const before = await page
      .locator(".scene-item")
      .evaluateAll((nodes) => nodes.map((n) => n.dataset.scene));
    await page
      .locator(".timeline-clip")
      .last()
      .dragTo(page.locator(".timeline-clip").first());
    await page.waitForFunction(
      (first) =>
        document.querySelector(".timeline-clip").dataset.scene !== first,
      before[0],
    );
    const after = await page
      .locator(".scene-item")
      .evaluateAll((nodes) => nodes.map((n) => n.dataset.scene));
    if (JSON.stringify(before) !== JSON.stringify(after))
      throw Error("cut reorder changed story");
    const selected = await page
      .locator(".timeline-clip")
      .first()
      .getAttribute("data-scene");
    await page.locator(".timeline-clip").first().click();
    await page.click("#toggleCutShot");
    if (
      (await page.locator(".timeline-clip").count()) !== 2 ||
      (await page.locator(".scene-item").count()) !== 3
    )
      throw Error("cut removal deleted story");
    await page.click("#storyLibraryTab");
    await page.locator(`.scene-item[data-scene="${selected}"]`).click();
    await page.click("#toggleCutShot");
    if ((await page.locator(".timeline-clip").count()) !== 3)
      throw Error("cut reinsert failed");
    await page.click("[data-dock-tab=inspector]");
    if (
      !(await page.locator(".inspector").isVisible()) ||
      (await page.locator("#aiPanel").isVisible())
    )
      throw Error("dock tabs overlap");
    await page.click("[data-dock-tab=chat]");
    await page.click("#headerMore > summary");
    await page.locator(".header-submenu").evaluate(node => node.open = true);
    await page.click("#openLayout");
    await page.locator("#layoutDocked").uncheck();
    await page.locator("[data-layout-visible=inspector]").check();
    await page.locator("#layoutDialog .close-dialog").last().click();
    if (
      !(await page.locator(".inspector").isVisible()) ||
      !(await page.locator("#aiPanel").isVisible())
    )
      throw Error("split docks failed");
    const headings = page.locator(".library>.panel-title");
    await headings.dragTo(page.locator("#aiPanel>.panel-title"));
    if (
      (await page.locator(".library").boundingBox()).x <
      (await page.locator("#aiPanel").boundingBox()).x
    )
      throw Error("panel docking drag failed");
    await page.click("#headerMore > summary");
    await page.locator(".header-submenu").evaluate(node => node.open = true);
    await page.click("#openLayout");
    await page.locator("#layoutDocked").check();
    await page.locator("#layoutDialog .close-dialog").last().click();
    await page.click("[data-dock-tab=inspector]");
    await page.click("#dialogueTab");
    if (!(await page.locator("#dialogueInspector").isVisible()))
      throw Error("sound inspector missing");
    await page.reload();
    await page.waitForSelector(".timeline-section");
    await page.click("[data-workspace=create]");
    if ((await page.locator(".library").boundingBox()).width !== createWidth)
      throw Error("independent layout overwritten");
    await page.waitForFunction(
      () => document.getElementById("saveState").textContent === "已保存到本机",
    );
    await page.reload();
    await page.waitForSelector("#storyWorkspace");
    if (
      (await page.locator("#scriptEditor textarea").inputValue()) !==
      "# 咖啡冲泡指南\n\n**准备器具**\n\n- 滤杯\n- 咖啡豆\n\n<script>alert(1)</script>"
    )
      throw Error("story lost on reload");
    const saved = (await api("/api/state?project=" + identity)).project;
    if (saved.scenes[0].purpose !== "观众先误解狐狸的动机")
      throw Error("shot intent lost");
    server.kill();
    await new Promise((r) => server.on("exit", r));
    await start();
    await page.close();
    page = await context.newPage();
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base);
    await page.waitForSelector("#storyWorkspace");
    if (
      (await page.evaluate(() => document.body.dataset.workmode)) !== "create"
    )
      throw Error("active mode lost after restart");
    for (const mode of ["create", "edit"]) {
      await page.click(`[data-workspace=${mode}]`);
      for (const width of [1920, 1440, 1100, 800, 390]) {
        await page.setViewportSize({ width, height: 1100 });
        await page.evaluate(
          () =>
            new Promise((r) =>
              requestAnimationFrame(() => requestAnimationFrame(r)),
            ),
        );
        if (
          await page.evaluate(
            () => document.documentElement.scrollWidth > innerWidth + 1,
          )
        )
          throw Error("overflow " + mode + " " + width);
      }
      await page.setViewportSize({ width: 1600, height: 1100 });
      if (process.env.MAGENTIC_SCREENSHOTS)
        await page.screenshot({
          path: path.join(
            process.env.MAGENTIC_SCREENSHOTS,
            `professional-${mode}.png`,
          ),
        });
    }
    if (errors.length) throw Error(errors.join("\n"));
    console.log(
      "writing/editing, candidate comparison and audio within editing, source preview isolation, separate story/cut, dock tabs/drag, independent layouts, story save, reload/restart and responsive bounds passed",
    );
  } finally {
    await browser?.close();
    if (server && server.exitCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
