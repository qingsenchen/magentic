/** Reproducible README screenshots. Only temporary demo data and a local mock LLM. */
const { chromium } = require(process.env.SHAPEMOVE_PLAYWRIGHT || "playwright");
const { spawn, execFileSync } = require("node:child_process");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const output = path.join(root, "docs/screenshots");
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "shapemove-screenshots-"));
  let server, browser;
  // Bind an ephemeral port; the app and mock never touch the running workspace.
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  const mock = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const request = JSON.parse(raw);
      const hasTools = request.messages.some((m) => m.role === "tool");
      const message = hasTools
        ? {
            role: "assistant",
            content:
              "## 让细节在最后一镜揭示真相\n\n故事与镜头计划已经在创作区，可以继续修改。\n\n- **开场**：狐狸叼走面包，先留下一个疑问。\n- **伏笔**：它把面包掰成细小碎屑。\n- **反转**：镜头拉远，揭示树下受伤的小鸟。\n\n下一步可以进入生成工作区，对比同一镜头的多个候选，再选择采用版本。\n\n这是本地演示对话；预览素材为几何测试画面。",
          }
        : {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "read-project",
                type: "function",
                function: { name: "get_project", arguments: "{}" },
              },
            ],
          };
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          choices: [
            { finish_reason: hasTools ? "stop" : "tool_calls", message },
          ],
        }),
      );
    });
  });
  await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
  async function api(route, body, method = "POST", headers = {}) {
    const response = await fetch(
      base + route,
      body === undefined
        ? {}
        : {
            method,
            headers:
              body instanceof Buffer
                ? headers
                : { "Content-Type": "application/json", ...headers },
            body: body instanceof Buffer ? body : JSON.stringify(body),
          },
    );
    const value = await response.json();
    if (!response.ok) throw Error(JSON.stringify(value));
    return value;
  }
  async function waitJobs(projectId, ids) {
    for (let i = 0; i < 300; i++) {
      const state = await api("/api/state?project=" + projectId);
      const jobs = state.jobs.filter((j) => ids.includes(j.id));
      if (jobs.some((j) => j.status === "failed"))
        throw Error(JSON.stringify(jobs));
      if (
        jobs.length === ids.length &&
        jobs.every((j) => j.status === "complete")
      )
        return state.project;
      await pause(100);
    }
    throw Error("Demo jobs timed out");
  }
  try {
    fs.mkdirSync(output, { recursive: true });
    server = spawn(
      process.env.PYTHON || "python3",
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
      {
        cwd: root,
        env: {
          ...process.env,
          STORY_TTS_PROVIDER: "demo",
          STORY_TTS_SCRIPT: "",
        },
        stdio: "ignore",
      },
    );
    let ready = false;
    for (let i = 0; i < 100; i++) {
      try {
        await api("/api/health");
        ready = true;
        break;
      } catch {}
      await pause(100);
    }
    if (!ready) throw Error("Screenshot server did not start");
    let { project } = await api("/api/state");
    project.name = "面包的秘密";
    project.story = {
      summary: "一只狐狸每天叼走面包。跟随它走进雪林，发现一份被误解的善意。",
      hook: "狐狸为什么每天都要来拿面包？",
      setup: "它没有吃面包，而是小心掰成细小碎屑。",
      twist: "树下藏着一只受伤的小鸟，狐狸一直在照顾它。",
      payoff: "镜头拉远揭示小鸟，面包师轻轻放下第二块面包。",
    };
    const shots = [
      [
        "门口的疑问",
        "第一幕 · 面包店",
        "红狐狸叼起门口的面包，穿过清晨薄雾。暖色光线，写实电影风格。",
        "中景，低机位侧向跟拍。",
        "建立悬念，让观众先误解狐狸的动机。",
      ],
      [
        "藏在碎屑里的线索",
        "第二幕 · 雪林",
        "同一只红狐狸在雪林中把面包掰成细小碎屑，动作轻柔。",
        "手部细节特写，缓慢推进。",
        "埋下伏笔：面包是给更小的生命准备的。",
      ],
      [
        "看见善意",
        "第三幕 · 树下",
        "狐狸把碎屑轻放在受伤的小鸟身旁，面包师停在远处。",
        "从碎屑特写缓慢拉远，揭示小鸟。",
        "反转动机，回收伏笔，以温暖的远景收尾。",
      ],
    ];
    project.scenes.forEach((s, i) =>
      Object.assign(s, {
        title: shots[i][0],
        chapter: shots[i][1],
        prompt: shots[i][2],
        camera: shots[i][3],
        purpose: shots[i][4],
        seed: String(10 + i),
      }),
    );
    project = (await api("/api/projects/" + project.id, project, "PUT"))
      .project;
    let queued = await api(`/api/projects/${project.id}/generate`, {
      scene_ids: project.scenes.map((s) => s.id),
    });
    project = await waitJobs(project.id, queued.job_ids);
    project.scenes[0].seed = "23";
    project = (await api("/api/projects/" + project.id, project, "PUT"))
      .project;
    queued = await api(`/api/projects/${project.id}/generate`, {
      scene_ids: [project.scenes[0].id],
    });
    project = await waitJobs(project.id, queued.job_ids);
    const voiceFile = path.join(temp, "reference.wav");
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=300:duration=2",
      voiceFile,
    ]);
    const voice = await api(
      "/api/voices/upload",
      fs.readFileSync(voiceFile),
      "POST",
      {
        "Content-Type": "application/octet-stream",
        "X-File-Name": encodeURIComponent("演示参考音（测试音）.wav"),
      },
    );
    project.audio_clips = [
      {
        id: "demo-narration",
        title: "旁白 · 善意的线索",
        text: "有些善意，需要走近才能看见。",
        voice_id: voice.id,
        language: "ZH",
        start: 1,
        trim_start: 0,
        trim_end: 2,
        volume: 0.75,
        muted: false,
        asset_id: null,
      },
    ];
    project = (await api("/api/projects/" + project.id, project, "PUT"))
      .project;
    queued = await api(`/api/projects/${project.id}/audio/generate`, {
      revision: project.revision,
      clip_ids: ["demo-narration"],
    });
    project = await waitJobs(project.id, queued.job_ids);
    const config = await api("/api/model-providers", {
      name: "本地演示模型",
      preset: "custom",
      base_url: `http://127.0.0.1:${mock.address().port}/v1`,
      models: [{ alias: "demo-agent", model_name: "mock" }],
    });
    await api(
      "/api/agent-models",
      {
        default: {
          provider_id: config.providers[0].id,
          model_alias: "demo-agent",
        },
        roles: {},
      },
      "PUT",
    );
    await api(`/api/projects/${project.id}/chat`, {
      message: "帮我检查这个温暖的小故事，说明伏笔与反转如何安排。",
      role: "planner",
      revision: project.revision,
      selected_scene: project.scenes[0].id,
    });
    for (let i = 0; i < 100; i++) {
      const history = await api(`/api/projects/${project.id}/chat`);
      if (history.runs[0]?.status === "complete") break;
      if (history.runs[0]?.status === "failed")
        throw Error(history.runs[0].error);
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
      viewport: { width: 1680, height: 1050 },
      deviceScaleFactor: 1,
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base);
    await page.waitForSelector(".timeline-clip");
    await page.waitForSelector(".chat-assistant");
    for (const mode of ["create", "generate", "edit", "sound"]) {
      await page.click(`[data-workspace=${mode}]`);
      await page.evaluate(async () => {
        await document.fonts.ready;
        const videos = [...document.querySelectorAll("video")].filter(
          (v) => v.getBoundingClientRect().height > 0 && v.getAttribute("src"),
        );
        await Promise.all(
          videos.map(async (v) => {
            if (v.readyState < 3) {
              await new Promise((resolve) =>
                v.addEventListener("canplay", resolve, { once: true }),
              );
            }
            // Let native media controls finish their initial loading state.
            const muted = v.muted;
            v.muted = true;
            await v.play();
            await new Promise((resolve) =>
              v.requestVideoFrameCallback(resolve),
            );
            v.pause();
            await new Promise((resolve) => {
              v.addEventListener("seeked", resolve, { once: true });
              v.currentTime = Math.min(1, v.duration / 2);
            });
            v.muted = muted;
          }),
        );
      });
      await page.mouse.move(10, 1030);
      await pause(800);
      if (
        await page.evaluate(
          () => document.documentElement.scrollWidth > innerWidth,
        )
      )
        throw Error("Screenshot layout overflows: " + mode);
      await page.screenshot({ path: path.join(output, `${mode}.png`) });
      console.log("Captured " + mode + ".png");
    }
    if (errors.length) throw Error(errors.join("\n"));
  } finally {
    await browser?.close();
    if (server && server.exitCode === null) {
      server.kill();
      await new Promise((resolve) => server.on("exit", resolve));
    }
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
