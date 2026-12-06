/** Responsive agent workspace smoke test; no real model requests. */
const { chromium } = require(process.env.MAGENTIC_PLAYWRIGHT || "playwright");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
(async () => {
  const temp = fs.mkdtempSync("/tmp/magentic-layout-");
  const server = spawn(
    "python3",
    [
      "-m",
      "studio.server",
      "--provider",
      "demo",
      "--port",
      "8196",
      "--data-dir",
      temp,
    ],
    { cwd: root, stdio: "ignore" },
  );
  let browser;
  try {
    for (let i = 0; i < 80; i++) {
      try {
        if ((await fetch("http://127.0.0.1:8196/api/health")).ok) break;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    browser = await chromium.launch({
      ...(process.env.CHROME_PATH
        ? { executablePath: process.env.CHROME_PATH }
        : {}),
      headless: true,
      args: ["--no-sandbox"],
    });
    const page = await browser.newPage({
      locale: "zh-CN",
      viewport: { width: 1440, height: 1000 },
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto("http://127.0.0.1:8196");
    await page.waitForFunction(() => !!window.StudioWorkspaceLayout);
    await page.evaluate(() => window.StudioWorkspaceLayout.openWorkspace("edit"));
    await page.waitForSelector(".scene-item", { state: "attached" });
    await page.click("#storyLibraryTab");
    const panel = page.locator("#aiPanel");
    const initial = await panel.boundingBox();
    if (initial.width < 450)
      throw Error("default panel too narrow: " + initial.width);
    const handle = page.locator("#chatResizer");
    const rect = await handle.boundingBox();
    await page.mouse.move(rect.x + 4, rect.y + 200);
    await page.mouse.down();
    await page.mouse.move(rect.x - 110, rect.y + 200, { steps: 12 });
    await page.mouse.up();
    const resized = await panel.boundingBox();
    if (resized.width < initial.width + 100)
      throw Error("pointer resize failed");
    await page.reload();
    await page.waitForSelector(".scene-item", { state: "attached" });
    if (Math.abs((await panel.boundingBox()).width - resized.width) > 2)
      throw Error("width not persisted");
    await handle.focus();
    await page.keyboard.press("ArrowRight");
    if ((await panel.boundingBox()).width >= resized.width)
      throw Error("keyboard resize failed");
    await page
      .locator("#chatInput")
      .fill("请给我一个有伏笔、有反转的温暖故事。\n".repeat(12));
    const input = await page.locator("#chatInput").boundingBox();
    if (input.height < 180 || input.height > 201)
      throw Error("input autosize failed");
    await page.click("#chatInspector");
    if (!(await page.locator(".inspector").isVisible()))
      throw Error("inspector toggle failed");
    await page.click('[data-dock-tab="chat"]');
    if (await page.locator(".inspector").isVisible())
      throw Error("inspector did not hide");
    await page.click("#focusChat");
    if ((await panel.boundingBox()).width < 1300)
      throw Error("focus mode not expanded");
    if (await page.locator(".editor").isVisible())
      throw Error("editor visible in focus");
    await page.reload();
    await page.waitForSelector("#chatInput");
    if (
      !(await page.locator(".workspace").getAttribute("class")).includes(
        "chat-focused",
      )
    )
      throw Error("focus not persisted");
    await page.keyboard.press("Escape");
    if (!(await page.locator(".editor").isVisible()))
      throw Error("escape did not restore editor");
    // Present a realistic readable transcript without invoking a model.
    await page.evaluate(() => {
      document.getElementById("chatMessages").innerHTML =
        '<section class="chat-turn"><div class="chat-user"><span>一只狐狸每天偷走面包，帮我拍成一个温暖的小故事。</span></div><div class="chat-model-label">策划与制作 · 示例排版</div><div class="chat-assistant"><span class="chat-author">magentic</span><div class="chat-prose">' +
        window.StudioChatFormat.render(
          "## 让真相在最后一镜出现\n\n我会把故事拆成四镜，先让观众误解狐狸的动机，再用一个细节揭开真相。\n\n- **开场**：狐狸叼走面包，面包师追到门口。\n- **伏笔**：它小心把面包掰成很小的碎屑。\n- **转折**：镜头拉远，树下是一只受伤的小鸟。\n- **回收**：面包师放下第二块面包，悄悄离开。\n\n每一镜都安排了明确的视觉重点，方案确认后再开始生成。",
        ) +
        '</div></div><details class="chat-tool success"><summary><span>✓ 准备制作方案</span><span>待你确认</span></summary><pre>具体方案与镜头参数</pre></details></section>';
    });
    const artifactDir = process.env.MAGENTIC_SCREENSHOTS || temp;
    fs.mkdirSync(artifactDir, { recursive: true });
    await page.screenshot({
      path: path.join(artifactDir, "chat-workspace.png"),
      fullPage: true,
    });
    await page.click("#focusChat");
    await page.screenshot({
      path: path.join(artifactDir, "chat-focus.png"),
      fullPage: true,
    });
    await page.click("#focusChat");
    for (const width of [1920, 1440, 1280, 1024, 800, 760, 700, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      if (
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth + 1,
        )
      )
        throw Error(
          "horizontal overflow at " +
            width +
            " " +
            JSON.stringify(
              await page.evaluate(() => ({
                classes: document.querySelector(".workspace").className,
                grid: getComputedStyle(document.querySelector(".workspace"))
                  .gridTemplateColumns,
                width: getComputedStyle(document.querySelector(".workspace"))
                  .width,
                child: [...document.querySelector(".workspace").children].map(
                  (n) => [
                    n.className,
                    getComputedStyle(n).gridColumn,
                    getComputedStyle(n).display,
                    n.getBoundingClientRect().width,
                  ],
                ),
              })),
            ) +
            " " +
            JSON.stringify(
              await page.evaluate(() =>
                [...document.querySelectorAll("body *")]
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
              ),
            ),
        );
      if (!(await panel.isVisible())) throw Error("missing chat at " + width);
      if (width > 760) {
        const editor = await page.locator(".editor").boundingBox(),
          chat = await panel.boundingBox();
        if (editor.x + editor.width > chat.x + 2)
          throw Error("editor overlaps chat at " + width);
      }
    }
    await page.click("#focusChat");
    if ((await panel.boundingBox()).height < 990)
      throw Error("mobile focus not full screen");
    await page.screenshot({
      path: path.join(artifactDir, "chat-mobile.png"),
      fullPage: true,
    });
    await page.click("#focusChat");
    await page.click("#closeChat");
    if (!(await panel.isHidden())) throw Error("close failed");
    await page.click("#toggleChat");
    if (!(await panel.isVisible())) throw Error("reopen failed");
    if (errors.length) throw Error(errors.join("\n"));
    console.log(
      "panel width, resize persistence/keyboard, focus/escape, inspector, autosize and 8 responsive sizes passed",
    );
  } finally {
    if (browser) await browser.close();
    server.kill();
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
