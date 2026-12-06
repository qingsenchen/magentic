const chooseDropdown = require("./dropdown-helper.cjs");
/** Workspace docking and persistence across browser pages and server restarts. */
const { chromium } = require(process.env.MAGENTIC_PLAYWRIGHT || "playwright");
const { spawn } = require("node:child_process");
const fs = require("node:fs"),
  path = require("node:path");
const root = path.resolve(__dirname, "../..");
(async () => {
  const temp = fs.mkdtempSync("/tmp/magentic-workspace-");
  let server, browser;
  async function start() {
    server = spawn(
      "python3",
      [
        "-m",
        "studio.server",
        "--provider",
        "demo",
        "--port",
        "8197",
        "--data-dir",
        temp,
      ],
      { cwd: root, stdio: "ignore" },
    );
    for (let i = 0; i < 80; i++) {
      try {
        if ((await fetch("http://127.0.0.1:8197/api/health")).ok) return;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    throw Error("server startup failed");
  }
  try {
    await start();
    browser = await chromium.launch({
      ...(process.env.CHROME_PATH
        ? { executablePath: process.env.CHROME_PATH }
        : {}),
      headless: true,
      args: ["--no-sandbox"],
    });
    const context = await browser.newContext({
      locale: "zh-CN",
      viewport: { width: 1800, height: 1100 },
    });
    let page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("http://127.0.0.1:8197");
    await page.waitForFunction(() => !!window.StudioWorkspaceLayout);
    await page.evaluate(() => window.StudioWorkspaceLayout.openWorkspace("edit"));
    await page.waitForSelector(".scene-item", { state: "attached" });
    await page.click("#storyLibraryTab");
    async function resize(selector, dx, dy) {
      const box = await page.locator(selector).boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(
        box.x + box.width / 2 + dx,
        box.y + box.height / 2 + dy,
        { steps: 10 },
      );
      await page.mouse.up();
    }
    await resize("#libraryResizer", 70, 0);
    await resize("#chatResizer", -40, 0);
    await resize("#timelineResizer", 0, -65);
    const widths = await page.evaluate(() => ({
      library: document.querySelector(".library").getBoundingClientRect().width,
      chat: document.getElementById("aiPanel").getBoundingClientRect().width,
      timeline: document
        .querySelector(".timeline-section")
        .getBoundingClientRect().height,
    }));
    if (widths.library < 250 || widths.chat < 490 || widths.timeline < 390)
      throw Error("splitters failed " + JSON.stringify(widths));
    await page.click("#headerMore > summary");
    await page.locator(".header-submenu").evaluate(node => node.open = true);
    await page.click("#openLayout");
    await page.locator("#layoutDocked").uncheck();
    await page.locator("[data-layout-visible=inspector]").check();
    await page.locator('[data-layout-move=chat][data-direction="-1"]').click();
    await page.locator('[data-layout-move=chat][data-direction="-1"]').click();
    await chooseDropdown(page, "#layoutTimelinePosition", "top");
    await page.locator("#layoutDialog .close-dialog").last().click();
    await resize("#inspectorResizer", -40, 0);
    const saved = await page.evaluate(() =>
      localStorage.getItem("magentic-workspaces-v2"),
    );
    await page.reload();
    await page.waitForSelector(".scene-item", { state: "attached" });
    const positions = await page.evaluate(() => ({
      chat: document.getElementById("aiPanel").getBoundingClientRect().x,
      editor: document.querySelector(".editor").getBoundingClientRect().x,
      inspector: !document.querySelector(".inspector").hidden,
      top: document
        .querySelector(".workspace")
        .classList.contains("timeline-top"),
    }));
    if (
      !(
        positions.chat < positions.editor &&
        positions.inspector &&
        positions.top
      )
    )
      throw Error("dock restore failed");
    if (
      saved !==
      (await page.evaluate(() =>
        localStorage.getItem("magentic-workspaces-v2"),
      ))
    )
      throw Error("restore mutated preferences");
    await page.click("#headerMore > summary");
    await page.locator(".header-submenu").evaluate(node => node.open = true);
    await page.click("#openLayout");
    await page.locator("#layout-preview").uncheck();
    await page.locator("#layoutDialog .close-dialog").last().click();
    if (await page.locator(".preview-section").isVisible())
      throw Error("preview hide failed");
    server.kill();
    await new Promise((r) => server.on("exit", r));
    await start();
    await page.close();
    page = await context.newPage();
    await page.goto("http://127.0.0.1:8197");
    await page.waitForSelector("#aiPanel");
    if (await page.locator(".preview-section").isVisible())
      throw Error("restart lost preferences");
    await page.click("#headerMore > summary");
    await page.locator(".header-submenu").evaluate(node => node.open = true);
    await page.click("#openLayout");
    await page.locator("#layout-preview").check();
    await page.locator("#layoutDialog .close-dialog").last().click();
    for (const width of [1920, 1440, 1100, 800, 390]) {
      await page.setViewportSize({ width, height: 1100 });
      await page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          ),
      );
      if (
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth + 1,
        )
      )
        throw Error(
          "overflow at " +
            width +
            " " +
            JSON.stringify(
              await page.evaluate(() => ({
                grid: getComputedStyle(document.querySelector(".workspace"))
                  .gridTemplateColumns,
                overflow: [...document.querySelectorAll("body *")]
                  .filter(
                    (n) =>
                      n.getBoundingClientRect().right > innerWidth + 2 &&
                      getComputedStyle(n).position !== "absolute",
                  )
                  .slice(0, 12)
                  .map((n) => [
                    n.id || n.className,
                    n.getBoundingClientRect().right,
                  ]),
              })),
            ),
        );
    }
    await page.setViewportSize({ width: 1800, height: 1100 });
    await page.click("#headerMore > summary");
    await page.locator(".header-submenu").evaluate(node => node.open = true);
    await page.click("#openLayout");
    await page.click("#resetLayout");
    await page.locator("#layoutDialog .close-dialog").last().click();
    if ((await page.locator("#aiPanel").boundingBox()).width !== 460)
      throw Error("reset failed");
    if (await page.locator(".inspector").isVisible())
      throw Error("reset visibility failed");
    if (errors.length) throw Error(errors.join("\n"));
    if (process.env.MAGENTIC_SCREENSHOTS)
      await page.screenshot({
        path: path.join(
          process.env.MAGENTIC_SCREENSHOTS,
          "workspace-layout.png",
        ),
        fullPage: true,
      });
    console.log(
      "all splitters, panel order/visibility, timeline position, reload, server restart/new page, responsive bounds and reset passed",
    );
  } finally {
    if (browser) await browser.close();
    server?.kill();
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
