# Omni Studio

Video generation, timeline editing and layered image editing with local tools and model APIs. Available as a Web app and a Tauri desktop app.

Start from the project hub and create a video or image project. The [image editor](docs/image-editor.md) uses a Photoshop-style canvas, tools and layers, with compatible Images API generation, image editing and masked inpainting. The repository, command and data-directory identifiers remain `magentic` for compatibility.

[English](README.md) · [简体中文](README.zh-CN.md)

![Editing workspace: footage, timeline, and assistant — December 2026](docs/screenshots/edit-en.png)

The gallery uses previously generated local H3 fox footage in a staged project. Story plans and assistant responses are scripted, and audio is a test tone. See [capture details](docs/screenshots/README.md).

magentic combines story planning, shot generation, take comparison, editing, and dialogue tracks. You can edit directly or ask the assistant to operate project tools. Generation, export, and deletion requested through the assistant require confirmation.

Chat needs no working-mode selection. A director routes tasks to writing, storyboarding, art, editing, and sound specialists, combining Japanese animation, Chinese animation, Hollywood, or Hong Kong drama guidance when relevant. Handoffs appear in the conversation. Type `@` to address a specialist directly, for example `@writer` or `@编剧 @港剧`. Mentions apply to the current message.

Every launch starts at the project hub. Video projects open the existing production and editing tools; image projects open the layered canvas. Editor layouts and project data are saved independently.

![Conversation entry](docs/screenshots/conversation.png)

[Choose an agent with @](docs/screenshots/agent-mentions.png)

The project is in early development. The editor works at shot level, with one video track, source audio, dialogue, soundtrack clips, and subtitles.

## Independent finishing tools

Import existing footage, edit the cut, add subtitles, dialogue and sound, then export MP4. A text model or story plan is not required.

- **Subtitles**: import SRT/WebVTT, edit timing and text, download captions, preview, and burn into video.
- **Music and sound effects**: upload and reuse audio, trim, position, set volume, fades, or mute.
- **Output settings**: landscape, portrait, square or custom dimensions, frame rate, padding or cropping.
- **Portable projects**: ZIP backup/import with takes, audio, character biographies and pinned reference versions. Import creates a new project.

Open tools from **More actions**, or click the S1/A3 timeline lanes for subtitles and sound. See [usage and current limits](docs/finishing.md).

![Subtitle editing](docs/screenshots/subtitles.png)

![Music and sound effects](docs/screenshots/soundtrack.png)

![Output settings](docs/screenshots/output-settings.png)

## Quick start

Requires Python 3.10+ and FFmpeg with `ffprobe` and `libx264`.

```bash
# Ubuntu / Debian
sudo apt install python3 python3-venv ffmpeg

git clone https://github.com/qingsenchen/magentic.git
cd magentic
python3 -m venv .venv
source .venv/bin/activate
python -m pip install .
magentic --provider demo
```

Open [localhost:8189](http://127.0.0.1:8189). Demo mode creates five-second test clips without model weights or a GPU. Configure a text model to use the assistant, and a speech backend for dialogue generation.

For LAN access, add `--host 0.0.0.0`. All visitors share the same workspace. The service has no built-in authentication or user isolation; restrict access at the network or reverse proxy.

The desktop app starts its own local service and stores projects on the current computer. The Web app stores them on the server. Build and deployment instructions: [Desktop and Web](docs/desktop.md).

## Workspaces

| Workspace | Tools |
| --- | --- |
| Create | Story structure, scenes, shot descriptions, and camera notes |
| Edit | Media library, take comparison, clip splitting and duplication, timeline seeking, dialogue, subtitles, soundtrack, and MP4 export |

The toolbar keeps export available; finishing tools open independently from More actions. Open **More actions** for the asset library, models, layout, and language. The assistant toggle is in the workspace bar.

The interface defaults to Simplified Chinese; language changes are saved. A vertical icon rail switches resource categories. Blue, teal, and amber distinguish video, source audio, and dialogue tracks.

Drag panel dividers to resize the layout. Panels can be reordered or combined into tabs. Each workspace saves its layout. Shots and audio clips can be dragged into chat as references.

A shot can have multiple takes. The first successful take is selected automatically; later takes remain in the library until selected. Story order and cut order are separate, so removing a shot from the cut keeps its story entry and footage.

## A look inside

### Shape the story before generating shots

Write stories, scripts, tutorials, or production notes in Markdown. Use your own structure, preview the document, and plan shots as needed.

![Markdown writing and shot planning](docs/screenshots/create.png)

### Keep more than one take

Preview candidates side by side, synchronize playback, and choose the version to use. Later attempts stay available in the library.

![Two video candidates compared side by side](docs/screenshots/generate-en.png)

### Edit clips on the timeline

Seek with the playhead, zoom the timeline, and use the context menu to split, copy, cut, or paste clips.

![Timeline clip context menu](docs/screenshots/timeline-menu.png)

### Organize characters and reference versions

Browse images, footage, voices, and creative assets in one library. Shots pin specific reference versions; organizing references does not guarantee model identity consistency.

![Asset library with character references and usage details](docs/screenshots/assets.png)

Characters are versioned assets with freeform Markdown biographies, reference images, looks, and a default voice. Filter the library by Character to manage them together, or reference a character in chat to work with its notes.

### Give the assistant a specific clip to work on

Drag shots, source audio, dialogue, or assets into chat as references. Expand the conversation to discuss the story and planned changes.

![Focused assistant workspace with a shot reference](docs/screenshots/assistant.png)

### Work on dialogue separately

Video, source audio, dialogue, and soundtrack clips have separate lanes. Edit dialogue text, reference voices, timing, trims, and volume in the audio inspector within Edit.

![Dialogue inspector and audio tracks in the editor](docs/screenshots/sound.png)

### Optional batch proposals

Writing, footage, shots, editing, and sound can be used independently. When a batch proposal is useful, the assistant can prepare one for review; shot properties expand on demand.

![Editable production plan and human confirmation](docs/screenshots/production-plan.png)

[View the production confirmation controls](docs/screenshots/production-confirm.png).

### Browse agents and extensions

Inspect specialists, style advisers, and loaded plugins in Extensions. The Skills page lists skill files and their current availability.

![Extensions and loaded plugins](docs/screenshots/extensions.png)

![Specialists and style advisers](docs/screenshots/agents.png)

### Shot details and configuration

| Shot properties | Reference bindings |
| --- | --- |
| ![Shot descriptions and trim controls](docs/screenshots/shot-editor.png) | ![Pinned character, location, and frame references](docs/screenshots/shot-references.png) |
| Edit descriptions, in/out points, and sampling settings | Choose the reference versions used by a shot |

![Settings and provider directory](docs/screenshots/settings.png)

![Provider editor and model aliases](docs/screenshots/models.png)

Track each model request, input/output tokens, cache hits, and generated audio/video duration from **More → Usage**. API and local inference records are stored in the workspace and can be filtered by project, time, source, and status. Missing provider counters remain unknown. See [usage metrics](docs/usage.md).

![Per-request usage and model summaries](docs/screenshots/usage.png)

The gallery also shows the default Chinese interface. [All screenshots and capture instructions](docs/screenshots/README.md).


## Model library

Open **Models** to browse local and API models under My models, Discover, Running, and Downloads. Local H3 NVFP4 and Moark H3 can coexist. Select a project model in the inspector; submitted jobs keep their original model snapshot.

Import existing weight directories, inspect components and environment checks, set workspace defaults, or download the supported H3 components from ModelScope with pause/resume and SHA-256 verification. Inference environments come from the operator manifest. Workers start per task and release resources afterward.

![Model workspace: local and API models](docs/screenshots/model-library.png)

[Model library guide](docs/model-library.md)

## Models

Text, image, video, and speech backends are configured separately. Model environments and weights are installed outside the application.

| Type | Available backends |
| --- | --- |
| Text | OpenAI-compatible Chat Completions APIs with tool calls; local GGUF through llama.cpp |
| Image | Local Diffusers text-to-image |
| Video | Moark MiniMax-H3 API; local MiniMax H3 NVFP4, Wan T2V/I2V, or an executable adapter |
| Speech | Local IndexTTS 2.5 or an executable adapter |

Video generation supports the [Moark MiniMax-H3 API](docs/moark-h3.md), configured in model settings, with 5/6-second video and generated audio. Remote image and speech API adapters are not built in yet. Local H3 has been tested on Linux with NVIDIA hardware; the other local engines currently have synthetic integration tests. See [backend support](docs/backend-modes.md).

### Text

Open **Settings → Providers** from the bottom-left rail. Search providers or models in the directory, then add or edit a provider in its dialog. Configure its Base URL, API key and text/image models, or duplicate its configuration without copying credentials. **Settings → Model routing** selects the default model and specialist overrides. A selected local text model is shared by all specialists. New providers start with the DeepSeek preset; other presets and custom compatible endpoints are available. Connection tests send a short request to the provider.

### Local inference

Register Python environments and weights in a [model manifest](examples/local-models.json):

```bash
magentic --provider local --local-models /absolute/path/to/local-models.json
```

Select models under **Model settings → Direct local inference**. Workers load a model for each request, share a resource lock, and exit when done. The runtime provides dependency checks, logs, and cancellation.

H3 uses the comfy model library for checkpoint loading and offload, without a ComfyUI server or node workflow. See [H3 setup](docs/h3-local.md), [local runtime](docs/local-runtime.md), and [IndexTTS setup](docs/dialogue.md).

### Command adapters

```bash
magentic --provider command --generator-script /absolute/path/to/generate-video.sh
```

The adapter receives `--prompt`, `--seed`, `--steps`, and `-o`. It must wait for generation, write a five-second video, and exit with code 0. See the [example](examples/command-adapter.sh) and [adapter contract](docs/providers.md).

## Project data

The Web service uses `data/` by default. Set `--data-dir` or `STORY_DATA_DIR` to change it. The directory contains SQLite data, media, voices, logs, conversations, and provider credentials. Stop the service before backing up the entire directory. Media paths are absolute; moving the directory requires updating them.

Provider keys are stored as plaintext files in `credentials/` with private permissions. Saved keys are not returned by the API. Browser layout and language preferences are stored separately; desktop preferences live in the application data directory.

## Development

The backend is Python with SQLite and FFmpeg. The frontend uses plain HTML, CSS, and JavaScript. Agent sessions, models, prompts, and tools are Python plugins. Tauri manages the desktop window and backend lifecycle.

```bash
python -m pip install -e .
./scripts/check.sh
```

Checks require Node.js and FFmpeg. Tests use temporary workspaces, mock models, and test media. See [CONTRIBUTING.md](CONTRIBUTING.md) for browser checks and extension conventions.

## Documentation

| Guide | Contents |
| --- | --- |
| [Desktop and Web](docs/desktop.md) | Builds, data directories, containers, and reverse proxy |
| [Workspaces](docs/workspaces.md) | Layouts, docking, story and cut order |
| [Assets](docs/assets.md) | Characters, reference images, version pins, and frame review |
| [Takes](docs/candidates.md) | Generation history and selection |
| [Models](docs/agent-models.md) | Providers and role bindings |
| [Usage](docs/usage.md) | Per-request tokens, cache hits, media duration, and reporting API |
| [Creative agents](docs/creative-team.md) | Automatic delegation, style advisors, and extensions |
| [Production](docs/production.md) | Story plans, approvals, generation, and export |
| [Plugins](docs/harness.md) | Services, tools, and plugin lifecycle |
| [Architecture](docs/architecture.md) | Storage, HTTP API, and runtime |
| [Internationalization](docs/i18n.md) | UI languages and translation development |
| [Roadmap](docs/roadmap.md) | Planned work |

Most technical guides are in Chinese.

## Limitations

- Fixed video and audio lanes; transitions and keyframes are not implemented.
- Export is H.264/AAC MP4 with configurable dimensions and frame rate. Video imports are limited to 1 GB and one hour per file.
- Dialogue uses absolute sequence timing and does not move automatically when video is reordered.
- Reference assets help organize generation; character or face consistency is not guaranteed.
- Jobs run serially. There are no accounts, collaboration, or distributed workers.

## License

[MIT](LICENSE). Models, third-party dependencies, and media retain their respective licenses.
