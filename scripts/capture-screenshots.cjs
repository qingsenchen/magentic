/** README gallery in an isolated workspace. Optional footage is replayed, never generated. */
const chooseDropdown = require("../tests/frontend/dropdown-helper.cjs");
const { chromium } = require(process.env.MAGENTIC_PLAYWRIGHT || "playwright");
const { spawn, execFileSync } = require("node:child_process");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const output = path.join(root, "docs/screenshots");
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const footage = process.argv.slice(2).map((file) => {
  const absolute = path.resolve(file);
  if (!fs.statSync(absolute).isFile()) throw Error("Footage not found: " + file);
  return absolute;
});

(async () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "magentic-screenshots-"));
  let server, browser;
  // Bind an ephemeral port; the app and mock never touch the running workspace.
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  let productionPlan;
  const mock = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const request = JSON.parse(raw);
      const lastUser = request.messages.findLastIndex((m) => m.role === "user");
      const toolResults = request.messages.slice(lastUser + 1).filter((m) => m.role === "tool");
      const hasTools = toolResults.length > 1;
      const planning = request.messages.some((m) => m.role === "user" && m.content.includes("提交制作方案"));
      const context = request.messages.find((m) => m.role === "system" && m.content.startsWith("当前项目与选中分镜"));
      const revision = context ? JSON.parse(context.content.slice(context.content.indexOf("：") + 1)).project.revision : 0;
      const message = !toolResults.length
        ? {
            role: "assistant", content: null,
            tool_calls: [{
              id: "delegate-writer", type: "function",
              function: { name: "handoff_agent", arguments: JSON.stringify({
                agent_id: "writer", styles: [], task: "检查文稿与镜头安排，整理可审阅的制作方案。",
              }) },
            }],
          }
        : hasTools
        ? {
            role: "assistant",
            content:
              planning ? "制作方案已准备好。请检查剧本、镜头用途与镜头语言，再决定是否开始制作。" : "## 文稿与镜头已整理\n\n故事以 Markdown 保存在创作区，可以自由编辑。\n\n- 面包店：跟随狐狸离开。\n- 雪林：记录它停步、掰碎面包的动作。\n- 树下：拉远交代小鸟与周围环境。\n\n下一步可以打开候选与对比，比较同一镜头的多个版本，再选择采用。",
          }
        : {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "read-project",
                type: "function",
                function: planning
                  ? { name: "propose_production", arguments: JSON.stringify({ ...productionPlan, revision }) }
                  : { name: "get_project", arguments: "{}" },
              },
            ],
          };
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 60 } },
          choices: [
            { finish_reason: message.tool_calls ? "tool_calls" : "stop", message },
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
    // Replay existing output through the command contract in the temporary workspace.
    // This does not label imported footage as a new model inference run.
    const adapter = path.join(temp, "replay-footage.py");
    if (footage.length) {
      fs.writeFileSync(adapter, `#!/usr/bin/env python3\nimport argparse,json,shutil\np=argparse.ArgumentParser()\np.add_argument('--prompt');p.add_argument('--seed');p.add_argument('--steps');p.add_argument('-o')\na=p.parse_args()\nfiles=json.loads(${JSON.stringify(JSON.stringify(footage))})\nshutil.copyfile(files[int(a.seed)%len(files)],a.o)\n`);
      fs.chmodSync(adapter, 0o755);
    }
    server = spawn(
      process.env.PYTHON || "python3",
      [
        "-m",
        "studio.server",
        "--provider",
        footage.length ? "command" : "demo",
        ...(footage.length ? ["--generator-script", adapter] : []),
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
    project.story = { markdown: "# 面包的秘密\n\n一只狐狸每天叼走面包。跟随它走进雪林，发现一份被误解的善意。\n\n## 清晨 · 面包店\n\n狐狸叼起门口的面包，穿过薄雾。\n\n## 雪林\n\n它在树下停步，把面包掰成碎屑，放在受伤的小鸟身旁。\n\n**画面**：以暖光与雪林冷色形成呼应。\n" };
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
    productionPlan = {
      title: project.name,
      summary: "跟随狐狸走进雪林，用三个镜头记录一份善意。",
      mode: "replace",
      story: { ...project.story },
      shots: shots.map(([title, , prompt, camera, purpose]) => ({ title, prompt, camera, purpose, dialogue: "" })),
    };
    while (project.scenes.length < shots.length) project.scenes.push({...project.scenes[0], id: `gallery-shot-${project.scenes.length+1}`, media_id:null});
    project.timeline_order=project.scenes.map(scene=>scene.id);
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
    // Reference assets use frames extracted from the same supplied footage.
    const referenceFiles = [];
    if (footage.length) {
      for (let i = 0; i < 3; i++) {
        const file = path.join(temp, `reference-${i}.png`);
        execFileSync("ffmpeg", ["-v", "error", "-ss", String(i + 0.5), "-i", footage[i % footage.length], "-frames:v", "1", "-threads", "1", file]);
        const image = await api(`/api/projects/${project.id}/asset-upload`, fs.readFileSync(file), "POST", {
          "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(["红狐狸 · 侧面参考.png", "雪林 · 环境参考.png", "红狐狸 · 动作参考.png"][i]),
        });
        await api(`/api/projects/${project.id}/asset-versions/${image.version_id}/confirm`, { revision: 1 });
        referenceFiles.push(image);
      }
      const character = await api(`/api/projects/${project.id}/assets`, {
        kind: "character", name: "阿栗 · 红狐狸", tags: ["主角", "红狐狸"],
        description: "赤褐色毛发、黑色耳尖与四肢、蓬松长尾。用固定参考版本组织镜头。",
        metadata: { reference_version_ids: [referenceFiles[0].version_id, referenceFiles[2].version_id], biography: "## 阿栗\n\n住在雪林边缘的红狐狸，对陌生人谨慎，熟悉林中每一条小路。\n\n每天清晨绕过面包店，带走留在门口的面包。它把面包掰成碎屑，喂给一只暂时无法飞行的小鸟。\n\n动作轻巧，习惯停步倾听；不使用拟人化对白。" },
      });
      const location = await api(`/api/projects/${project.id}/assets`, {
        kind: "location", name: "清晨雪林", tags: ["外景", "冬日"], description: "积雪松林，柔和冷色天光，保留自然细节。",
        metadata: { reference_version_ids: [referenceFiles[1].version_id] },
      });
      const style = await api(`/api/projects/${project.id}/assets`, {
        kind: "style", name: "冬日电影感", description: "冷色环境与暖色主体，低机位，克制运镜。", metadata: {},
      });
      project = (await api("/api/state?project=" + project.id)).project;
      await api(`/api/projects/${project.id}/scenes/${project.scenes[0].id}/bindings`, {
        revision: project.revision,
        binding: { characters: [{ version_id: character.version_id }], location_version_id: location.version_id,
          style_version_id: style.version_id, frame_version_id: referenceFiles[0].version_id, mode: "text" },
      }, "PUT");
      project = (await api("/api/state?project=" + project.id)).project;
    }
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
    const music = await api(`/api/projects/${project.id}/finishing/sound-upload`, fs.readFileSync(voiceFile), "POST", {"Content-Type":"application/octet-stream","X-File-Name":encodeURIComponent("环境声示例（测试音）.wav")});
    project = (await api(`/api/projects/${project.id}/finishing`, {revision:project.revision,finishing:{output:{width:864,height:480,fps:24,fit:"contain",burn_subtitles:true},subtitles:[{id:"caption-one",start:.3,end:2.8,text:"有些善意，需要走近才能看见。"},{id:"caption-two",start:5.2,end:8,text:"它停下脚步，把面包掰成小块。"}],sounds:[{id:"sound-one",asset_id:music.id,start:.5,trim_start:0,trim_end:2,volume:.25,fade_in:.4,fade_out:.5,muted:false}]}},"PUT")).project;
    const config = await api("/api/model-providers", {
      name: "演示供应商 · 模拟响应",
      preset: "custom",
      base_url: `http://127.0.0.1:${mock.address().port}/v1`,
      models: [{ alias: "story-planner", model_name: "mock-story-planner" }, { alias: "shot-editor", model_name: "mock-shot-editor" }],
    });
    await api(
      "/api/agent-models",
      {
        default: {
          provider_id: config.providers[0].id,
          model_alias: "story-planner",
        },
        roles: {},
      },
      "PUT",
    );
    await api(`/api/projects/${project.id}/chat`, {
      message: "帮我检查这个温暖的小故事，说明文稿与镜头如何衔接。",
      role: "planner",
      revision: project.revision,
      selected_scene: project.scenes[0].id,
    });
    for (let i = 0; i < 100; i++) {
      const history = await api(`/api/projects/${project.id}/chat`);
      if (history.runs.at(-1)?.status === "complete") break;
      if (history.runs.at(-1)?.status === "failed")
        throw Error(history.runs.at(-1).error);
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
    async function capture(name) {
      await page.evaluate(async () => {
        await document.fonts.ready;
        const videos = [...document.querySelectorAll("video")].filter((video) => video.getBoundingClientRect().height > 0 && video.getAttribute("src"));
        for (const video of videos) {
          if (video.readyState < 3) {
            await new Promise((resolve, reject) => {
              const timeout = setTimeout(() => reject(Error("Video did not load")), 10000);
              video.addEventListener("canplay", () => { clearTimeout(timeout); resolve(); }, { once: true });
            });
          }
          const muted = video.muted;
          video.muted = true;
          await video.play();
          await new Promise((resolve) => video.requestVideoFrameCallback(resolve));
          video.pause();
          const target = Math.min(1, video.duration / 2);
          if (Math.abs(video.currentTime - target) > 0.01) {
            await new Promise((resolve) => {
              video.addEventListener("seeked", resolve, { once: true });
              video.currentTime = target;
            });
          }
          video.muted = muted;
        }
        await Promise.all([...document.images].filter((image) => image.getBoundingClientRect().height > 0).map((image) => image.decode().catch(() => {})));
      });
      await page.mouse.move(10, 1030);
      await pause(500);
      if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth))
        throw Error("Screenshot layout overflows: " + name);
      await page.screenshot({ path: path.join(output, `${name}.png`) });
      console.log("Captured " + name + ".png");
    }
    await api("/api/projects", { name: "新项目" });
    await page.goto(base);
    await page.waitForFunction(() => !!window.StudioWorkspaceLayout);
    await page.waitForSelector(".chat-welcome");
    await capture("conversation");
    await page.fill("#chatInput", "@");
    await page.waitForSelector("#agentMentionMenu:not([hidden])");
    await capture("agent-mentions");
    await page.fill("#chatInput", "");
    await chooseDropdown(page,"#projectSelect", project.id);
    await page.evaluate(() => window.StudioWorkspaceLayout.openWorkspace("edit"));
    await page.waitForSelector(".timeline-clip");
    await page.waitForSelector(".chat-assistant");
    for (const mode of ["create", "edit"]) {
      await page.click(`[data-workspace=${mode}]`);
      await capture(mode);
    }
    await page.locator('#timeline .timeline-clip').first().click({button:'right'});
    await page.waitForSelector('#timelineContextMenu:not([hidden])');
    await capture('timeline-menu');
    await page.keyboard.press('Escape');
    await page.click('#openCandidates');
    await page.waitForSelector('#candidatesDialog[open]');
    await capture('generate');
    await page.locator('#candidatesDialog .close-dialog').click();
    await page.click('[data-dock-tab="inspector"]');
    await page.click('#dialogueTab');
    await capture('sound');
    await page.click('#videoTab');
    for (const [button,name] of [["openSubtitles","subtitles"],["openSoundtrack","soundtrack"],["openOutput","output-settings"]]) {
      await page.click("#headerMore > summary");
      await page.click("#"+button);
      await page.waitForSelector("#finishingDialog[open]");
      await capture(name);
      await page.locator("#finishingDialog .close-dialog").click();
    }
    await page.click('[data-dock-tab="inspector"]');
    await page.waitForSelector("#scenePrompt");
    await capture("shot-editor");
    await page.click('[data-dock-tab="chat"]');
    await page.click("#referencePreview");
    await page.fill("#chatInput", "保持这只狐狸的主体特征，给这个镜头尝试更低的机位，先说明修改方案。");
    await page.click("#focusChat");
    await page.waitForSelector(".chat-reference");
    await capture("assistant");
    await page.click("#focusChat");
    await page.fill("#chatInput", "");
    await page.click("#headerMore > summary");
    await page.click("#openAssets");
    await page.waitForSelector(".asset-card");
    if (referenceFiles.length) {
      await page.locator(".asset-card").filter({ hasText: "阿栗" }).click();
      await page.waitForSelector("#assetDetail .asset-reference-preview");
    }
    await capture("assets");
    await page.click("#closeAssets");
    await page.click('#navExtensions');
    await page.waitForSelector('.extension-item');
    await capture('extensions');
    await page.click('#extensionsTab-agents');
    await page.waitForSelector('[data-extension-id="writer"]');
    await capture('agents');
    await page.click('#extensionsBack');

    if (referenceFiles.length) {
      await page.click('[data-workspace="create"]');
      await page.click("#shotAssetsSummary [data-open-binding]");
      await page.waitForSelector(".binding-frame-preview");
      await capture("shot-references");
      await page.click("#closeBinding");
    }
    await page.click("#headerMore > summary");
    await page.locator(".header-submenu > summary").click();
    await page.click("#headerModels");
    await page.waitForSelector(".provider-summary");
    await capture("settings");
    await page.locator(".provider-summary").first().click();
    await capture("models");
    await page.click("#cancelProviderEditor");
    await page.click("#settingsBack");
    await page.click("#headerMore > summary");
    if (!await page.locator(".header-submenu").evaluate(node=>node.open)) await page.locator(".header-submenu > summary").click();
    await page.click("#openUsage");
    await page.waitForSelector("#usageRecords details");
    await capture("usage");
    await page.locator("#usageDialog .close-dialog").click();
    // Request a proposal through the actual chat/tool loop, leaving it unapproved.
    project = (await api("/api/state?project=" + project.id)).project;
    await api(`/api/projects/${project.id}/chat`, {
      message: "请提交制作方案：面包的秘密，保留剧本内容和镜头语言，等待我确认。",
      role: "planner", revision: project.revision, selected_scene: project.scenes[0].id,
    });
    for (let i = 0; i < 100; i++) {
      const history = await api(`/api/projects/${project.id}/chat`);
      if (history.runs.at(-1)?.status === "failed") throw Error(history.runs.at(-1).error);
      if (history.runs.at(-1)?.status === "complete") break;
      await pause(100);
    }
    const proposal = await api(`/api/projects/${project.id}/production`);
    if (!proposal.approvals.some((card) => card.kind === "plan" && card.status === "pending"))
      throw Error("Mock plan was not proposed: " + JSON.stringify(await api(`/api/projects/${project.id}/chat`)));
    await page.reload();
    await page.click('[data-dock-tab="chat"]');
    await page.waitForSelector('.approval-pending', {timeout:15000});
    await page.click('#focusChat');
    await page.locator('.approval-pending .approval-details > summary').click();
    await page.waitForSelector('.approval-pending .plan-script-editor textarea');
    await page.locator('.approval-pending .approval-details > summary').click();
    await page.locator('.approval-pending').scrollIntoViewIfNeeded();
    await capture('production-plan');
    await page.locator('.approval-pending .approval-details > summary').click();
    await page.locator('.approval-pending .plan-section > summary').click();
    await page.locator('.approval-pending .plan-shot > summary').first().click();
    await page.locator('.approval-pending .plan-shot-options > summary').first().click();
    await page.locator('[data-plan-start]').scrollIntoViewIfNeeded();
    await capture('production-confirm');
    await page.locator('.approval-pending .approval-details > summary').click();
    await page.click('#focusChat');
    await page.click('[data-workspace="edit"]');
    await page.evaluate(() => window.StudioI18n.setLocale("en"));
    await page.locator("#chatMessages").evaluate(node=>node.scrollTop=0);
    await capture("edit-en");
    await page.click("#openCandidates");
    await page.waitForSelector("#candidatesDialog[open]");
    await capture("generate-en");
    await page.locator("#candidatesDialog .close-dialog").click();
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
