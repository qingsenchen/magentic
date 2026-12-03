<div align="center">

# ShapeMove · 叙幕

**An open-source workspace for agent-assisted video creation.**

Develop a story, generate multiple takes, choose the right footage, and assemble the cut in your browser.

**English** · [简体中文](README.zh-CN.md)

[Quick start](#quick-start) · [Workspaces](#four-workspaces-one-project) · [Connect your models](#connect-your-models) · [Documentation](#documentation)

</div>

![ShapeMove editing workspace: media library, preview, video and audio tracks, and AI conversation](docs/screenshots/edit.png)

> Actual application screenshots using an isolated demo project. Videos are FFmpeg-generated geometric test clips, audio is a test tone, and the conversation comes from a local mock model. These are interface examples, not AI generation quality samples. The interface supports English and Simplified Chinese. Choose a language in the top bar; it is remembered in your browser. The screenshots below show the Chinese interface.

## What is ShapeMove?

ShapeMove brings story planning, video generation, take selection, and basic editing into one local workspace. Its agent can help develop a simple idea into a reviewable production plan, operate project tools, and prepare generation and export actions for your confirmation.

The workflow keeps three things distinct:

**Story shots → candidate takes → the final cut.**

A shot can have many generated takes. Comparing them does not change your edit. The first successful take is adopted automatically; later takes stay in the candidate library until you choose one. The cut has its own order, so you can rearrange or exclude shots while keeping the story and its footage.

**Status:** v0.1.0, local single-user MVP. ShapeMove is a shot-level editor with fixed video/source-audio/dialogue tracks. It is still under active development.

## Four workspaces, one project

| Workspace | What you do |
| --- | --- |
| **Create / 创作** | Write the premise, hook, foreshadowing, twist, and payoff. Organize shots by scene or chapter and define each shot's purpose and camera language. |
| **Generate / 生成** | Generate more takes for a shot, compare any two in A/B players, inspect their prompts and seeds, and adopt a version. |
| **Edit / 剪辑** | Browse and search footage, preview source takes, arrange the cut, trim clips, mute source audio, and export. |
| **Sound / 声音** | Add dialogue or narration, choose reference voices, inspect waveforms, and adjust timing, trims, volume, and mute. |

Each workspace remembers its panel sizes, order, visibility, library tab, and AI/property tab. Drag dividers to resize, drag panel headings to exchange positions, or use the layout settings. AI and properties can share a tab group or appear as separate panels. Layouts persist in the same browser and origin across reloads and server restarts.

<details>
<summary><strong>Create workspace — story structure and shot intent</strong></summary>

![Story structure, narrative shot cards, and an AI discussion](docs/screenshots/create.png)

</details>

<details>
<summary><strong>Generate workspace — inline A/B comparison and take selection</strong></summary>

![Two candidate takes compared inside the generation workspace](docs/screenshots/generate.png)

</details>

<details>
<summary><strong>Sound workspace — dialogue waveforms and audio properties</strong></summary>

![Source audio and dialogue tracks with the audio inspector](docs/screenshots/sound.png)

</details>

## Capabilities

- **Agent-assisted production:** editable story and shot plans, visible tool results, persistent conversations, and confirmation cards for agent-requested generation, export, and deletion.
- **Explicit editing context:** drag shots, source-audio clips, or dialogue references into chat to identify what the agent should change.
- **Take management:** retain generated versions, compare their metadata and playback, adopt an earlier take, and download individual results. A/B players support a common start and seek; playback is not frame-locked.
- **Story/cut separation:** timeline reordering does not reorder the story. Removing a shot from the cut keeps its story entry and candidates. Each shot can currently appear in the cut once.
- **Media and editing:** import local video, trim on a 24 fps grid, reorder clips, preview the cut, and export H.264 + AAC MP4 at 864 × 480 / 24 fps.
- **Independent dialogue:** V1 picture, A1 source audio, and A2 dialogue; IndexTTS 2.5 integration, reference-voice upload, waveform display, timing, trim, volume, and mute controls.
- **Local persistence:** SQLite projects, media, job snapshots, logs, conversations, and a serial generation queue. Closing the browser does not stop queued work.
- **Extensible agent harness:** replaceable Python plugins for sessions, models, tools, prompts, and the execution loop; no frontend build step or runtime CDN.

## Unified assets

Manage characters, looks, locations, props, styles, reference images, video takes, dialogue, and voices in one library. Assets can belong to a project or a shared library. Shots pin explicit versions; editing a character keeps earlier shots unchanged. Upload and confirm a shot frame before using a capable first-frame adapter. The local Diffusers adapter can generate frames for review; face identity is not enforced automatically. See [asset library](docs/assets.md).

## Quick start

Two launch forms share the same business core: a **Tauri desktop app with a local workspace**, and a **Web service with a workspace on its host machine**. The desktop window manages its own local service. See [desktop builds and Web deployment](docs/desktop.md).

Source installations require **Python 3.10+, FFmpeg** (including `ffprobe` and `libx264`), and the lightweight `psutil` dependency installed by `pip install .`. Model inference environments remain separate.

```bash
# Ubuntu / Debian
sudo apt install python3 python3-venv ffmpeg

git clone https://github.com/qingsenchen/shapemove.git
cd shapemove
python3 -m venv .venv
source .venv/bin/activate
python -m pip install .
./run.sh --provider demo
```

Open [http://127.0.0.1:8189](http://127.0.0.1:8189). The demo video backend produces five-second geometric test clips without a GPU or model weights. It does not provide a text model or real speech; configure those separately to use the agent and dialogue generation.

The same installation also provides a CLI:

```bash
python3 -m pip install .
shapemove --provider demo --data-dir ~/.local/share/shapemove
```

For trusted LAN access, start with `./run.sh --provider demo --host 0.0.0.0`, then open `http://<server-lan-ip>:8189` from another device. LAN clients share the same projects and model settings. There is no authentication or user isolation; the current server is not intended for public internet hosting.

## Connect your models

ShapeMove is designed for two model execution modes: remote APIs and locally deployed models, with shared assets and editing workflows. Text APIs and managed direct-inference adapters for GGUF, Diffusers images, H3 / Wan video, and IndexTTS are available; built-in remote image, video, and speech adapters are planned. See [backend modes and current support](docs/backend-modes.md).

Text, images, video, and speech use separate configurations. Adding a text-model provider does not install or switch the video model.

### Direct local inference

ShapeMove can own inference subprocesses and import model libraries directly, without starting ComfyUI, Ollama, or an IndexTTS web server. Register local Python environments and complete weights in [a model manifest](examples/local-models.json):

```bash
./run.sh --provider demo --local-models /absolute/path/to/local-models.json
```

Open **模型配置 → 本机直接推理** to check dependencies, select models by type, inspect logs, or stop a run. Models load per request; managed workers share a resource lock and exit after inference. Generated images enter the asset library unconfirmed.

The `minimax_h3` engine loads existing H3 NVFP4 checkpoints using the operator-installed comfy model library, **without a ComfyUI server or node workflow**. Model installation is separate; other adapters currently have synthetic test coverage only. See [H3 setup](docs/h3-local.md) and [runtime configuration and limits](docs/local-runtime.md).

### Agent / text model

Open **模型配置** in the top bar, add a provider, enter its Base URL, API key if required, and model name, then select a default agent model. You can override it for the planning, storyboard, and editing roles.

New providers default to [Moark](https://moark.com) with Base URL `https://api.moark.com/v1`; enter your own API key and model ID. Existing configurations are preserved. The model must support OpenAI-compatible Chat Completions tool calls. Other presets include DeepSeek, SiliconFlow, Volcengine Ark, OpenRouter, and local/custom compatible endpoints. Model discovery is optional; connection testing makes a short real request and may incur provider charges.

Try: “Add an ending shot, but don't generate it yet,” or “Trim the second shot to 1–4 seconds and mute it.” For a full video, use **想法成片** to review the proposed story and shots before starting production. See [model configuration](docs/agent-models.md) and [production workflow](docs/production.md).

### Video generation

Connect a blocking executable adapter to your deployed generator, such as a MiniMax H3 / ComfyUI workflow:

```bash
./run.sh --provider command \
  --generator-script /absolute/path/to/generate-video.sh
```

ShapeMove invokes it with this argument contract:

```text
generate-video.sh --prompt "A cinematic scene…" --seed 42 --steps 20 -o /absolute/output.mp4
```

The adapter must wait for completion, write a five-second video, and return exit code 0. It owns model loading, offload, and inference settings. ShapeMove owns the queue, output validation, candidate library, and logs. Model weights are not bundled or downloaded automatically. See the [adapter example](examples/command-adapter.sh) and [backend contract](docs/providers.md).

### Dialogue / speech

The default real-speech integration is **IndexTTS 2.5**. Install its inference environment and weights, configure the speech Python/repository/model paths or a speech adapter, and upload a 1–60 second reference voice. See [speech setup](docs/dialogue.md) for the commands and adapter contract.

The app reports when speech is unconfigured; it does not silently substitute test audio. Video and speech jobs share one serial queue. Reordering the cut does not automatically move dialogue, which uses absolute sequence timing; review it before export.

## Storage and operation

Project data lives in `data/` by default. Change it with `--data-dir` or `STORY_DATA_DIR`. It contains the database, media, voices, job logs, conversations, and provider credentials. Browser layout preferences are stored separately in localStorage; localhost and a LAN IP have different layouts.

To back up, stop the service and copy the entire data directory. Media paths in the database are absolute, so relocation needs care. Provider keys are local plaintext files in `credentials/`, with private directory/file permissions; API responses do not return saved keys. Treat backups as sensitive data.

On Linux, restarting with the same data directory attempts to reconnect to running generation subprocesses. Interrupted agent conversations are marked interrupted and are not replayed automatically. After a crash, check the generator's queue before retrying work. Video imports are limited to 1 GB and one hour per file.

## Architecture and extensions

```text
Browser workspaces → HTTP API → SQLite projects + serial jobs
                         │
                         ├─ Agent harness → model provider + plugin tools
                         ├─ Local runtime → isolated model-library workers
                         ├─ Video adapter → deployed generator
                         ├─ Speech worker → IndexTTS / speech adapter
                         └─ FFmpeg → media conversion + final export
```

The harness is an independent Python implementation inspired by [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). It uses service injection, events, and disposable plugin registrations; it is not compatible with Cordis or dsh plugin packages.

```bash
# Use an explicit plugin composition, including the sample style-guide plugin
./run.sh --agent-profile examples/agent-profile.json
```

Plugins are trusted server-side Python modules configured by the operator. See [harness development](docs/harness.md) and [contribution guidelines](CONTRIBUTING.md).

## Development

```bash
# Python integration tests, JS syntax, Node contracts, and patch checks
./scripts/check.sh
```

Development checks require Node.js in addition to Python and FFmpeg. Tests use temporary data, mock text models, and synthetic media; they do not download weights or call a GPU. Optional browser checks require Playwright and Chromium:

```bash
npm install --prefix /tmp/shapemove-browser playwright
SHAPEMOVE_PLAYWRIGHT=/tmp/shapemove-browser/node_modules/playwright \
  CHROME_PATH=/path/to/chromium \
  node tests/frontend/workspaces.browser.cjs
```

To regenerate the screenshots with an isolated demo project, use the same environment variables with `node scripts/capture-screenshots.cjs`. See [screenshot notes](docs/screenshots/README.md).

## Interface languages

Use the language selector in the top bar to switch between English and Simplified Chinese without reloading. The first visit follows your browser language (Chinese → Simplified Chinese; other languages → English); an explicit choice takes precedence on later visits. Project text, prompts, dialogue, asset names, and AI replies keep their original language. UI language and speech synthesis language are separate settings. Unsaved forms and chat drafts remain in memory during switching. Raw inference logs and unknown plugin/service errors are shown verbatim.

See [Internationalization](docs/i18n.md) to add UI copy or another language.

## Documentation

| Guide | Contents |
| --- | --- |
| [Desktop and Web](docs/desktop.md) | Native builds, local data, containers, and reverse proxy |
| [Assets](docs/assets.md) | Shared/project assets, version pins, shot references, and frame review |
| [Workspaces](docs/workspaces.md) | Task views, docking, separate story/cut order, and layout persistence |
| [Candidate takes](docs/candidates.md) | Generation history, comparison, and explicit adoption |
| [Agent models](docs/agent-models.md) | Providers, model aliases, and role bindings |
| [Production](docs/production.md) | Idea → review → generation → final confirmation → export |
| [Backend modes](docs/backend-modes.md) | Remote APIs, local inference, capability routing, and current support |
| [Direct local inference](docs/local-runtime.md) | Model manifests, isolated workers, offload, cancellation, and limits |
| [Video backends](docs/providers.md) | Command adapter and generation contract |
| [Dialogue](docs/dialogue.md) | IndexTTS 2.5 setup and audio tracks |
| [Harness](docs/harness.md) | Plugin lifecycle, services, tools, and extension points |
| [Element references](docs/references.md) | Drag-to-chat context and reference types |
| [Architecture](docs/architecture.md) | Storage, HTTP endpoints, and runtime boundaries |
| [Roadmap](docs/roadmap.md) | Planned work |

Detailed guides are currently in Chinese. Issues, documentation improvements, and focused pull requests are welcome.

## Current limits

No arbitrary multitrack editing, transitions, captions, keyframes, repeated independent instances of the same shot, or guaranteed character consistency. Docking supports panel ordering and an AI/properties tab group, not a general nested docking system or floating multi-monitor windows. There are no accounts, collaboration, a distributed worker, or inference sandboxing.

## License

[MIT](LICENSE) for the project code. Model weights and generated/imported media have their own licenses and usage conditions.
