const chooseDropdown = require("./dropdown-helper.cjs");
/** Real browser library workflow, persistence, version pins and chat reference. */
const { chromium } = require(process.env.MAGENTIC_PLAYWRIGHT || "playwright");
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http"),
  assert = require("node:assert/strict");
const root = path.resolve(__dirname, "../..");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const temp = fs.mkdtempSync("/tmp/magentic-assets-browser-");
  let server, browser;
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const base = `http://127.0.0.1:${port}`;
  const api = async (route, body, method = "POST") => {
    const response = await fetch(
      base + route,
      body === undefined
        ? {}
        : {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          },
    );
    const result = await response.json();
    assert(response.ok, JSON.stringify(result));
    return result;
  };
  try {
    server = spawn(
      "python3",
      [
        "-m",
        "studio.server",
        "--provider",
        "demo",
        "--data-dir",
        temp,
        "--port",
        String(port),
      ],
      { cwd: root, stdio: "ignore" },
    );
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(base + "/api/health")).ok) break;
      } catch {}
      await pause(100);
    }
    const image = path.join(temp, "portrait.png");
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=purple:s=320x240",
      "-frames:v",
      "1",
      "-threads",
      "1",
      image,
    ]);
    browser = await chromium.launch({
      headless: true,
      ...(process.env.CHROME_PATH
        ? { executablePath: process.env.CHROME_PATH }
        : {}),
      args: ["--no-sandbox"],
    });
    const page = await browser.newPage({
      locale: "zh-CN",
      viewport: { width: 1600, height: 1050 },
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base);
    await page.waitForFunction(() => !!window.StudioWorkspaceLayout);
    await page.evaluate(() => window.StudioWorkspaceLayout.openWorkspace("edit"));
    await page.waitForSelector(".timeline-clip");
    await page.click("#headerMore > summary");
    await page.click("#openAssets");
    await page.setInputFiles("#assetImageInput", image);
    await page.waitForSelector("[data-confirm-version]");
    await page.click("[data-confirm-version]");
    await page.waitForFunction(() =>
      document.querySelector("#assetDetail").textContent.includes("✓ 已确认"),
    );
    await page.click("#newAsset");
    await page.locator('#assetEditor [name="name"]').fill("小林");
    await page
      .locator('#assetEditor [name="description"]')
      .fill("短发，圆脸，稳定角色参考");
    const biography = '# 小林\n\n修理店学徒，习惯**先观察再行动**。\n';
    await page.locator('#characterBiographyEditor textarea').fill(biography);
    await page.evaluate(()=>window.StudioI18n.setLocale("en"));
    assert.equal(await page.locator('#characterBiographyEditor textarea').inputValue(), biography);
    assert.match(await page.locator('#characterBiographyEditor .markdown-toolbar').innerText(), /Character biography/);
    await page.evaluate(()=>window.StudioI18n.setLocale("zh-CN"));
    await page.locator('#assetEditor [name="references"]').check();
    await page.locator('#assetEditor [type="submit"]').click();
    await page.waitForSelector("#editAsset");
    assert.match(await page.locator("#assetDetail").innerText(), /小林/);
    assert.match(await page.locator(".character-biography").innerText(), /修理店学徒/);
    assert.equal(await page.locator(".character-biography strong").innerText(), "先观察再行动");
    await page.fill('#assetsSearch', '修理店学徒');
    assert.equal(await page.locator('#assetsGrid .asset-card').count(), 1);
    await page.fill('#assetsSearch', '');
    await page.click("#closeAssets");
    await page.click("[data-workspace=create]");
    await page.click("#shotAssetsSummary [data-open-binding]");
    await page.locator('#bindingForm [name="character"]').check();
    const imageId = await page
      .locator('#bindingForm [name="frame_version_id"] option')
      .nth(1)
      .getAttribute("value");
    await chooseDropdown(page, '#bindingForm [name="frame_version_id"]', imageId);
    await chooseDropdown(page, '#bindingForm [name="mode"]', "first_frame");
    await page.evaluate(()=>window.StudioI18n.setLocale("en"));
    assert.equal(await page.locator('#bindingForm [name="frame_version_id"]').inputValue(),imageId);
    assert.equal(await page.locator('#bindingForm [name="mode"]').inputValue(),"first_frame");
    assert(await page.locator('#bindingForm [name="character"]').isChecked());
    assert.match(await page.locator('#bindingForm [type="submit"]').innerText(),/Save shot bindings/);
    await page.evaluate(()=>window.StudioI18n.setLocale("zh-CN"));
    await page.locator('#bindingForm [type="submit"]').click();
    await page.waitForFunction(
      () => !document.querySelector("#bindingDialog").open,
    );
    await page.waitForFunction(() =>
      document
        .querySelector("#shotAssetsSummary")
        .textContent.includes("1 个角色"),
    );
    let state = await api("/api/state");
    const pid = state.project.id,
      sid = state.project.scenes[0].id;
    const originalId =
      state.project.shot_bindings[sid].characters[0].version_id;
    const character = state.project.assets.find((a) => a.kind === "character");
    await page.click("#headerMore > summary");
    await page.click("#openAssets");
    await page.click(`[data-asset="${character.id}"]`);
    await page.click("#editAsset");
    assert.equal(await page.locator('#characterBiographyEditor textarea').inputValue(), biography);
    await page.locator('#characterBiographyEditor textarea').fill('# 小林\n\n独立开设了修理店。');
    await page.locator('#assetEditor [name="name"]').fill("小林新版");
    await page.locator('#assetEditor [type="submit"]').click();
    await page.waitForFunction(() =>
      document
        .querySelector("#assetDetail")
        .textContent.includes("v2 · 小林新版"),
    );
    state = await api("/api/state");
    assert.match(state.project.assets.find(a => a.id === character.id).versions[0].metadata.biography, /独立开设/);
    assert.equal(state.project.bound_asset_versions.find(v => v.id === originalId).metadata.biography, biography);
    assert.match(await page.locator('.character-biography').last().innerText(), /修理店学徒/);
    assert.equal(
      state.project.shot_bindings[sid].characters[0].version_id,
      originalId,
    );
    await page.click("#referenceAsset");
    await page.waitForFunction(() =>
      document
        .querySelector("#chatReferences")
        ?.textContent.includes("小林新版"),
    );
    await page.click("#assetLibraryTab");
    assert(await page.locator("#assetLibrary").isVisible());
    assert(!(await page.locator("#sceneList").isVisible()));
    await page.click("#storyLibraryTab");
    assert(await page.locator("#sceneList").isVisible());
    await page.reload();
    await page.waitForSelector("#shotAssetsSummary [data-open-binding]");
    await page.click("#shotAssetsSummary [data-open-binding]");
    assert.equal(
      await page.locator('#bindingForm [name="mode"]').inputValue(),
      "first_frame",
    );
    assert.equal(
      await page.locator("[data-character-version]").inputValue(),
      originalId,
    );
    assert(await page.locator('#bindingForm [name="character"]').isChecked());
    await page.click("#closeBinding");
    await page.click("#headerMore > summary");
    await page.click("#openAssets");
    await page.click(`[data-asset="${character.id}"]`);
    await page.click("#archiveAsset");
    await page.waitForFunction(() =>
      document.querySelector("#archiveAsset").textContent.includes("恢复"),
    );
    await page.click("#assetsArchived");
    assert(await page.locator(`[data-asset="${character.id}"]`).isVisible());
    await page.click("#archiveAsset");
    await page.waitForFunction(
      () => document.querySelector("#archiveAsset").textContent === "归档",
    );
    await page.setViewportSize({ width: 390, height: 844 });
    assert(
      !(await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      )),
      "page overflows mobile viewport",
    );
    assert.equal(errors.length, 0, errors.join("\n"));
    fs.mkdirSync(path.join(root, "test-results"), { recursive: true });
    await page.setViewportSize({ width: 1600, height: 1050 });
    await page.screenshot({
      path: path.join(root, "test-results/assets-browser.png"),
    });
    console.log(
      "PASS: upload, review, character creation, pinned binding, version history, chat reference, archive/restore, reload and mobile",
    );
  } finally {
    await browser?.close();
    if (server && server.exitCode === null) {
      server.kill();
      await new Promise((r) => server.on("exit", r));
    }
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
