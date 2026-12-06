const chooseDropdown = require("./dropdown-helper.cjs");
/** Real demo generation -> compare without edits -> adopt -> reload. */
const { chromium } = require(process.env.MAGENTIC_PLAYWRIGHT || "playwright");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "../..");
const base = "http://127.0.0.1:8198";
(async () => {
  const temp = fs.mkdtempSync("/tmp/magentic-candidates-");
  const server = spawn(
    "python3",
    [
      "-m",
      "studio.server",
      "--provider",
      "demo",
      "--port",
      "8198",
      "--data-dir",
      temp,
    ],
    { cwd: root, stdio: "ignore" },
  );
  let browser;
  async function api(route, body) {
    const response = await fetch(
      base + route,
      body
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {},
    );
    const data = await response.json();
    if (!response.ok) throw Error(JSON.stringify(data));
    return data;
  }
  try {
    for (let i = 0; i < 80; i++) {
      try {
        if ((await fetch(base + "/api/health")).ok) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    let { project } = await api("/api/state");
    const id = project.id,
      scene = project.scenes[0];
    async function generate() {
      const { job_ids } = await api(`/api/projects/${id}/generate`, {
        scene_ids: [scene.id],
      });
      for (let i = 0; i < 200; i++) {
        const state = await api("/api/state?project=" + id);
        const job = state.jobs.find((j) => j.id === job_ids[0]);
        if (job.status === "failed") throw Error(job.error);
        if (job.status === "complete") return state.project;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw Error("generation timeout");
    }
    project = await generate();
    const first = project.scenes[0].media_id;
    project = await generate();
    const second = project.scenes[0].candidates[1].id;
    if (project.scenes[0].media_id !== first)
      throw Error("generation changed selection");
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
    await page.waitForSelector(".scene-item", { state: "attached" });
    await page.click("#openCandidates");
    if ((await page.locator(".candidate-card").count()) !== 2)
      throw Error("missing history");
    await chooseDropdown(page, "#candidateA", second);
    await chooseDropdown(page, "#candidateB", first);
    await page.waitForFunction(() =>
      [
        document.getElementById("candidatePlayerA"),
        document.getElementById("candidatePlayerB"),
      ].every((p) => p.readyState >= 1),
    );
    await page.click("#playCandidates");
    await page.waitForFunction(
      () => !document.getElementById("candidatePlayerA").paused,
    );
    await page.click("#pauseCandidates");
    if (
      (await api("/api/state?project=" + id)).project.scenes[0].media_id !==
      first
    )
      throw Error("comparison mutated cut");
    await page.locator(`[data-adopt="${second}"]`).click();
    await page.waitForFunction(() =>
      document
        .getElementById("candidateNotice")
        .textContent.startsWith("已采用"),
    );
    if (
      (await api("/api/state?project=" + id)).project.scenes[0].media_id !==
      second
    )
      throw Error("adoption failed");
    await page.locator("#candidatesDialog .close-dialog").click();
    await page.reload();
    await page.waitForSelector(".scene-item", { state: "attached" });
    if (!(await page.locator("#player").getAttribute("src")).endsWith(second))
      throw Error("adoption not restored");
    await page.click("#openCandidates");
    for (const width of [1600, 1100, 800, 390]) {
      await page.setViewportSize({ width, height: 1050 });
      await page.evaluate(
        () =>
          new Promise((r) =>
            requestAnimationFrame(() => requestAnimationFrame(r)),
          ),
      );
      const box = await page.locator("#candidatesDialog").boundingBox();
      if (box.x < 0 || box.x + box.width > width + 1)
        throw Error("dialog overflow " + width);
      if (
        await page
          .locator("#candidatesDialog")
          .evaluate((n) => n.scrollWidth > n.clientWidth + 1)
      )
        throw Error("content overflow " + width);
    }
    if (errors.length) throw Error(errors.join("\n"));
    if (process.env.MAGENTIC_SCREENSHOTS) {
      await page.setViewportSize({ width: 1600, height: 1050 });
      await page.screenshot({
        path: path.join(
          process.env.MAGENTIC_SCREENSHOTS,
          "shot-candidates.png",
        ),
      });
    }
    console.log(
      "history, real two-take generation, A/B playback, preview isolation, adoption, reload and mobile bounds passed",
    );
  } finally {
    if (browser) await browser.close();
    server.kill();
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
