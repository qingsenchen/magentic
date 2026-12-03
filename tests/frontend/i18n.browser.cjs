/** Real browser locale switches, draft preservation, persistence and overflow. */
const { chromium } = require(process.env.MAGENTIC_PLAYWRIGHT || "playwright");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http"),
  assert = require("node:assert/strict");
const root = path.resolve(__dirname, "../..");
(async () => {
  const dir = fs.mkdtempSync("/tmp/magentic-i18n-"),
    probe = http.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const base = `http://127.0.0.1:${port}`,
    server = spawn(
      "python3",
      [
        "-m",
        "studio.server",
        "--provider",
        "demo",
        "--port",
        String(port),
        "--data-dir",
        dir,
      ],
      { cwd: root, stdio: "ignore" },
    );
  let browser;
  try {
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(base + "/api/health")).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    browser = await chromium.launch({
      headless: true,
      args: ["--no-sandbox"],
      ...(process.env.CHROME_PATH
        ? { executablePath: process.env.CHROME_PATH }
        : {}),
    });
    const page = await browser.newPage({
        locale: "en-US",
        viewport: { width: 1600, height: 1050 },
      }),
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base);
    await page.waitForFunction(() => !!window.StudioWorkspaceLayout);
    await page.evaluate(() => window.StudioWorkspaceLayout.openWorkspace("edit"));
    await page.waitForSelector(".scene-item", { state: "attached" });
    assert.equal(await page.locator("html").getAttribute("lang"), "zh-CN");
    assert.equal(await page.locator("#chatRole").count(), 0);
    assert.equal(await page.locator(".top-actions > button").count(), 2);
    assert.equal(await page.locator("#headerMore").getAttribute("open"), null);
    await page.focus("#headerMore > summary");
    await page.keyboard.press("Enter");
    await page.locator(".header-submenu > summary").click();
    assert.equal(await page.locator("#openLayout").isVisible(), true);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#headerMore").getAttribute("open"), null);
    assert.equal(await page.locator("#headerMore > summary").evaluate(node => node === document.activeElement), true);
    await page.click("#headerMore > summary");
    await page.click("#projectSelect");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#headerMore").getAttribute("open"), null);
    const original = await page.locator("#projectName").inputValue();
    await page.fill("#chatInput", "未发送的故事想法 <保持原文>");
    await page.click("#headerMore > summary");
    await page.selectOption("#languageSelect", "en");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("html").getAttribute("lang"), "en");
    assert.equal(
      await page.locator('[data-workspace="create"]').innerText(),
      "Create",
    );
    assert.equal(await page.locator("#projectName").inputValue(), original);
    assert.equal(
      await page.locator("#chatInput").inputValue(),
      "未发送的故事想法 <保持原文>",
    );
    for (const mode of ["create", "generate", "edit", "sound"]) {
      await page.click(`[data-workspace="${mode}"]`);
      assert.equal(
        await page.locator(".workspace-description").innerText(),
        {
          create: "Writing · Shot planning",
          generate: "Generate takes · Compare selections",
          edit: "Browse assets · Edit film",
          sound: "Dialogue · Original audio · Volume and timing",
        }[mode],
      );
    }
    await page.click("#headerMore > summary");
    await page.locator(".header-submenu").evaluate(node => node.open = true);
    await page.click("#headerModels");
    assert.equal(await page.locator("#headerMore").getAttribute("open"), null);
    await page.click("#addProvider");
    await page.fill("#providerName", "不翻译的供应商");
    await page.fill("#providerKey", "test-unsaved-key");
    await page.locator(".model-alias").first().fill("unsaved-alias");
    await page.click("#addModelRow");
    await page.evaluate(() => window.StudioI18n.setLocale("zh-CN"));
    assert.equal(
      await page.locator("#providerName").inputValue(),
      "不翻译的供应商",
    );
    assert.equal(
      await page.locator("#providerKey").inputValue(),
      "test-unsaved-key",
    );
    assert.equal(
      await page.locator(".model-alias").first().inputValue(),
      "unsaved-alias",
    );
    assert.equal(await page.locator(".provider-model-row").count(), 2);
    await page.evaluate(() => window.StudioI18n.setLocale("en"));
    assert.match(
      await page.locator("#agentRoleBindings").innerText(),
      /Director/,
    );
    await page.evaluate(() => document.getElementById("modelsDialog").close());
    await page.click("#headerMore > summary");
    await page.click("#openAssets");
    await page.click("#newAsset");
    await page.fill("#assetEditor input[name=name]", "角色草稿");
    await page.selectOption("#assetEditor select[name=kind]", "look");
    await page.evaluate(() => window.StudioI18n.setLocale("zh-CN"));
    assert.equal(
      await page.locator("#assetEditor input[name=name]").inputValue(),
      "角色草稿",
    );
    assert.equal(
      await page.locator("#assetEditor select[name=kind]").inputValue(),
      "look",
    );
    assert.equal(await page.locator("#lookCharacterField").isVisible(), true);
    await page.evaluate(() => document.getElementById("assetsDialog").close());
    await page.click("#headerMore > summary");
    await page.selectOption("#languageSelect", "en");
    await page.keyboard.press("Escape");
    await page.click("[data-workspace=create]");
    await page.screenshot({
      path: path.join(root, ".local/i18n-create-en.png"),
    });
    await page.reload();
    await page.waitForSelector(".scene-item", { state: "attached" });
    assert.equal(await page.locator("html").getAttribute("lang"), "en");
    assert.equal(await page.locator("#languageSelect").inputValue(), "en");
    for (const width of [1920, 1440, 1100, 800, 390]) {
      await page.setViewportSize({ width, height: 1050 });
      await page.waitForTimeout(80);
      await page.click("#headerMore > summary");
      const menu = await page.locator(".header-menu").boundingBox();
      assert.ok(menu.x >= 0 && menu.x + menu.width <= width + 1, `menu bounds at ${width}`);
      await page.keyboard.press("Escape");
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
        `overflow at ${width}`,
      );
    }
    await page.screenshot({
      path: path.join(root, ".local/i18n-mobile-en.png"),
      fullPage: true,
    });
    const detected = await browser.newPage({ locale: "en-US" });
    await detected.goto(base);
    assert.equal(await detected.locator("html").getAttribute("lang"), "zh-CN");
    assert.deepEqual(errors, []);
    console.log("i18n browser checks passed");
  } finally {
    await browser?.close();
    if (server.exitCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
