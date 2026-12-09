const chooseDropdown = require("./dropdown-helper.cjs");
/** Managed local inference UI with explicit synthetic library fixtures, no GPU. */
const { chromium } = require(process.env.MAGENTIC_PLAYWRIGHT || "playwright");
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http"),
  assert = require("node:assert/strict");
const root = path.resolve(__dirname, "../..");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const temp = fs.mkdtempSync("/tmp/magentic-local-ui-");
  let server, browser;
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const base = `http://127.0.0.1:${port}`;
  try {
    const python =
      process.env.PYTHON ||
      execFileSync("python3", ["-c", "import sys;print(sys.executable)"], {
        encoding: "utf8",
      }).trim();
    const fixture = path.join(temp, "libraries");
    fs.mkdirSync(fixture);
    fs.writeFileSync(
      path.join(fixture, "llama_cpp.py"),
      `import time
class Llama:
 def __init__(self,**kwargs): pass
 def close(self): pass
 def create_chat_completion(self,messages,**kwargs):
  if any('SLOW_TEST' in str(m.get('content')) for m in messages): time.sleep(60)
  return {'choices':[{'finish_reason':'stop','message':{'role':'assistant','content':'本机直接推理测试成功（合成测试回复）。'}}]}
`,
    );
    const wrapper = path.join(temp, "python-fixture");
    fs.writeFileSync(
      wrapper,
      `#!${python}\nimport os,sys\nos.environ['PYTHONPATH']=${JSON.stringify(fixture)}\nos.execv(${JSON.stringify(python)},[${JSON.stringify(python)}]+sys.argv[1:])\n`,
      { mode: 0o755 },
    );
    const gguf = path.join(temp, "synthetic.gguf");
    fs.writeFileSync(gguf, "synthetic, not a real model");
    const manifest = path.join(temp, "models.json");
    fs.writeFileSync(
      manifest,
      JSON.stringify({
        version: 1,
        models: [
          {
            id: "fixture-text",
            name: "测试文本（合成）",
            engine: "llama_cpp",
            python: wrapper,
            model_path: gguf,
            timeout: 30,
          },
          {
            id: "missing-video",
            name: "未安装视频",
            engine: "wan_video",
            python,
            model_path: "/not-installed",
          },
        ],
      }),
    );
    server = spawn(
      python,
      [
        "-m",
        "studio.server",
        "--provider",
        "demo",
        "--data-dir",
        path.join(temp, "data"),
        "--port",
        String(port),
        "--local-models",
        manifest,
      ],
      { cwd: root, stdio: "ignore" },
    );
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(base + "/api/health")).ok) break;
      } catch {}
      await pause(100);
    }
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
    await page.locator(".header-submenu").evaluate(node => node.open = true);
    await page.click("#headerModels");
    await page.evaluate(() => document.getElementById("openLocalModels").click());
    await page.waitForSelector('[data-check-model="fixture-text"]');
    assert(
      await page.locator('[data-check-model="missing-video"]').isDisabled(),
    );
    await page.click('[data-check-model="fixture-text"]');
    await page.waitForFunction(() =>
      document
        .querySelector("#localModelList")
        .textContent.includes("依赖入口检查通过"),
    );
    await chooseDropdown(page, '[data-local-kind="text"]', "fixture-text");
    await page.waitForFunction(() =>
      document
        .querySelector("#chatModelInfo")
        .textContent.includes("本机直接推理"),
    );
    await page.click("#closeLocalModels");
    await page.click("#settingsBack");
    await page.fill("#chatInput", "你好");
    assert(!(await page.locator("#chatSend").isDisabled()));
    await page.click("#chatSend");
    await page.waitForFunction(() =>
      document
        .querySelector("#chatMessages")
        .textContent.includes("本机直接推理测试成功"),
    );
    await page.waitForFunction(
      () => !document.querySelector("#chatSend").disabled,
    );
    await page.fill("#chatInput", "SLOW_TEST");
    await page.click("#chatSend");
    await page.click("#headerMore > summary");
    await page.locator(".header-submenu").evaluate(node => node.open = true);
    await page.click("#headerModels");
    await page.evaluate(() => document.getElementById("openLocalModels").click());
    await page.waitForSelector("[data-stop-local]");
    await page.click("[data-stop-local]");
    await page.waitForFunction(() =>
      document.querySelector("#localModelRuns").textContent.includes("已停止"),
    );
    await page.click("#closeLocalModels");
    await page.click("#settingsBack");
    await page.waitForFunction(() =>
      document
        .querySelector("#chatMessages")
        .textContent.includes("本地推理已停止"),
    );
    await page.reload();
    await page.waitForFunction(() =>
      document
        .querySelector("#chatModelInfo")
        .textContent.includes("本机直接推理"),
    );
    await page.click("#headerMore > summary");
    await page.locator(".header-submenu").evaluate(node => node.open = true);
    await page.click("#headerModels");
    await page.evaluate(() => document.getElementById("openLocalModels").click());
    assert.equal(
      await page.locator('[data-local-kind="text"]').inputValue(),
      "fixture-text",
    );
    await page.setViewportSize({ width: 390, height: 844 });
    assert(
      !(await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      )),
      "mobile page overflow",
    );
    assert.equal(errors.length, 0, errors.join("\n"));
    fs.mkdirSync(path.join(root, "test-results"), { recursive: true });
    await page.setViewportSize({ width: 1600, height: 1050 });
    await page.screenshot({
      path: path.join(root, "test-results/local-models.png"),
    });
    console.log(
      "PASS: local model UI, environment check, selection, direct chat, stop, reload, unavailable model and responsive bounds",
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
