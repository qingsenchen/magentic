# Omni Studio

视频生成、剪辑与图层式图像编辑工具，提供 Web 与 Tauri 桌面版。

启动后按任务类型创建视频或图像项目。[图像编辑器](docs/image-editor.md) 参考 Photoshop 的画布、工具栏和图层布局，支持基础修图与兼容 Images API 的整图编辑、局部重绘和文生图。仓库、命令和数据目录标识暂保留 `magentic`，兼容已有安装。

[English](README.md) · [简体中文](README.zh-CN.md)

![剪辑工作区 · 2026 年 12 月](docs/screenshots/edit.png)

截图使用本机 H3 已生成的狐狸视频，配合演示项目展示操作流程；故事方案与助手回复为模拟内容，音频为测试音。详见 [截图说明](docs/screenshots/README.md)。

magentic 将故事策划、分镜生成、候选对比、剪辑和对白音轨放在同一个工作区。可以直接编辑，也可以通过助手调用项目工具。助手发起的生成、导出和删除操作需要确认。

对话无需选择工作模式：导演按需求调度编剧、分镜师、美术、剪辑师与声音设计师，并组合日漫、国漫、好莱坞、港剧风格顾问。交接过程显示在对话记录中。 输入 `@` 可直接指定智能体，例如 `@编剧` 或 `@分镜师 @日漫`，仅对当前消息生效。

每次启动进入项目首页。视频项目沿用创作、剪辑与对话工具，图像项目进入画布编辑器；已有项目和各自的编辑布局继续保留。

![从对话开始](docs/screenshots/conversation.png)

[查看 @ 智能体选择界面](docs/screenshots/agent-mentions.png)

项目处于早期开发阶段，当前提供分镜级剪辑，以及视频、原声、对白、配乐和字幕轨道。

## 独立完成后期制作

可以直接导入已有视频，完成剪辑、字幕、对白和配乐，再导出 MP4；无需配置 LLM 或创建故事方案。

- **字幕**：SRT / WebVTT 导入、时间与文本编辑、导出字幕文件、预览和烧录。
- **配乐与音效**：上传音频、重复使用、裁切、时间定位、音量、淡入淡出及静音。
- **导出设置**：横屏、竖屏、方形、自定义尺寸、帧率、补边或裁剪。
- **项目迁移**：ZIP 备份与导入，携带视频候选、音轨、角色小传和引用版本；导入创建新项目。

从右上角「更多」按需打开，字幕和配乐也可点击时间线 S1 / A3 轨道编辑。[使用说明与当前限制](docs/finishing.md)。

![字幕编辑](docs/screenshots/subtitles.png)

![配乐与音效编辑](docs/screenshots/soundtrack.png)

![导出规格设置](docs/screenshots/output-settings.png)

## 快速开始

需要 Python 3.10+ 和 FFmpeg，包含 `ffprobe` 与 `libx264`。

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

打开 [localhost:8189](http://127.0.0.1:8189)。演示模式生成五秒测试视频，无需模型权重或 GPU。使用助手需要配置文本模型，生成对白需要配置语音后端。

局域网访问时添加 `--host 0.0.0.0`。所有访问者共用一个工作区；服务未内置登录和用户隔离，需要通过网络或反向代理限制访问。

桌面版自动启动本机服务，项目保存在当前电脑；Web 版的项目保存在部署机器。构建与部署方式见 [桌面与 Web](docs/desktop.zh-CN.md)。

## 工作区

| 工作区 | 功能 |
| --- | --- |
| 创作 | Markdown 文稿、场景、分镜描述和镜头语言 |
| 剪辑 | 素材库、候选对比、片段拆分与复制、时间线定位、对白、字幕、配乐和 MP4 导出 |

顶栏提供创作、剪辑、面板切换和导出。素材库、模型配置、布局和语言集中在「更多操作」中；批量制作确认直接显示在对话里。

默认界面语言为简体中文，可在菜单中切换并保存。素材分类使用竖向图标栏，时间线以蓝色、青绿和琥珀色区分画面、原声与对白。

拖动分隔线调整面板大小，面板可重排或合并为标签组。每个工作区分别保存布局。分镜和音频片段可拖入对话，作为操作对象。

一个镜头可以生成多个候选。首个成功结果自动采用，后续结果留在候选库，由用户选择。故事顺序与剪辑顺序分开保存，移出剪辑会保留故事镜头和素材。

## 界面预览

### 先写故事，再安排镜头

在创作区用 Markdown 自由编写故事、剧本、教程或制作说明，支持格式按钮、预览和自动保存。按需要安排镜头用途、景别和运镜。

![Markdown 文稿与镜头计划](docs/screenshots/create.png)

### 为同一镜头保留多种可能

候选并排预览、同步播放，比较后主动采用；后续尝试保留在候选库。

![同一镜头的两个视频候选并排对比](docs/screenshots/generate.png)

### 直接操作时间线

拖动播放头定位画面，缩放时间线，右键进行片段拆分、复制、剪切和粘贴。

![时间线片段操作菜单](docs/screenshots/timeline-menu.png)

### 管理角色、场景与参考版本

统一浏览图片、视频、音色和创作资产，查看角色参考与使用位置。镜头绑定具体版本，参考管理不等于模型已实现角色一致性。

![统一素材库与角色参考详情](docs/screenshots/assets.png)

角色作为素材管理，可保存自由格式的 Markdown 小传、参考图、造型和默认音色。在素材库按「角色」筛选集中维护，也可拖入对话引用其设定。小传随版本保存，修改不会覆盖旧镜头引用。

### 把具体片段交给助手

将分镜、原声、对白或素材拖入对话，明确操作对象；展开对话后可集中讨论故事与修改计划。

![携带分镜引用的专注对话工作区](docs/screenshots/assistant.png)

### 单独处理对白与原声

在剪辑区的音频检查器中编辑台词、参考音色、起点、裁切和音量，原声、对白与配乐分别显示在时间线上。

![剪辑区的对白检查器与音轨](docs/screenshots/sound.png)

### 按需使用批量方案

文稿、素材、镜头、剪辑与声音可独立使用。需要批量处理时，助手可以提交方案供审阅，镜头属性按需展开。

![可编辑的故事制作方案与确认界面](docs/screenshots/production-plan.png)

[查看方案应用与开始制作的确认操作](docs/screenshots/production-confirm.png)。

### 查看智能体与扩展

在扩展页浏览专业智能体、风格顾问和已加载插件。Skills 页面列出技能文件及其当前可用状态。

![扩展与插件目录](docs/screenshots/extensions.png)

![智能体与风格顾问](docs/screenshots/agents.png)

### 细节与配置

| 分镜参数 | 镜头参考绑定 |
| --- | --- |
| ![分镜描述与裁切参数](docs/screenshots/shot-editor.png) | ![角色、场景与定帧的版本绑定](docs/screenshots/shot-references.png) |
| 修改描述、入出点和采样参数 | 明确每镜使用的角色与参考版本 |

![设置与供应商目录](docs/screenshots/settings.png)

![供应商编辑与模型别名配置](docs/screenshots/models.png)

在「更多操作 → 调用统计」查看每次模型请求、输入输出 token、缓存命中和音视频生成时长。API 与本机推理分别记录，支持按项目、时间、来源和状态筛选，记录随工作区保存。供应商未返回的用量显示为「未提供」。详见 [调用统计说明](docs/usage.md)。

![逐请求调用记录与模型用量汇总](docs/screenshots/usage.png)

[查看全部截图与复现方式](docs/screenshots/README.md)


## 模型管理

左侧「模型」统一查看本机模型与 API 模型，按「我的模型 / 发现模型 / 运行中 / 下载」管理。H3 本机 NVFP4 与 Moark API 可以并存；在片段设置选择当前项目使用哪一个，切换不会修改已提交任务。

支持已有权重目录导入、组件检查、环境检查、工作区默认模型，以及 H3 的 ModelScope 分组件下载、暂停续传与 SHA-256 校验。推理环境由管理员清单提供；当前 worker 随任务启动并在结束后释放，不需要常驻服务。

![模型工作区：本机与 API](docs/screenshots/model-library.png)

[模型管理说明](docs/model-library.md)

## 接入模型

文本、图片、视频和语音分别配置。推理环境与模型权重独立安装。

| 类型 | 可用后端 |
| --- | --- |
| 文本 | 支持工具调用的 OpenAI 兼容 Chat Completions API；通过 llama.cpp 运行的本机 GGUF |
| 图片 | 本机 Diffusers 文生图 |
| 视频 | 模力方舟 MiniMax-H3 API；本机 MiniMax H3 NVFP4、Wan T2V/I2V，或可执行适配脚本 |
| 语音 | 本机 IndexTTS 2.5，或可执行适配脚本 |

视频已接入[模力方舟 MiniMax-H3 API](docs/moark-h3.md)，可在模型配置中启用，生成 5/6 秒画面与原声。图片和语音的远程 API 适配器尚未内置。本机 H3 已在 Linux NVIDIA 环境验证，其他本机引擎目前由合成集成测试覆盖。详见 [后端支持情况](docs/backend-modes.md)。

### 文本模型

点击左下角「设置 → 供应商管理」，在目录中搜索供应商或模型，新增或编辑时打开供应商弹窗。配置 Base URL、API Key、文本与图片模型，也可以复制配置；复制不包含密钥。「设置 → 模型分工」选择主对话模型和各专业智能体的模型。本机文本模型启用后供全体智能体共用。新供应商默认使用 DeepSeek 预设，也可选择其他供应商或自定义兼容地址。连接测试会向供应商发送一次短请求。

### 本机推理

在 [模型清单](examples/local-models.json) 中注册 Python 环境和权重路径：

```bash
magentic --provider local --local-models /absolute/path/to/local-models.json
```

在「模型配置 → 本机直接推理」中选择模型。每次请求启动独立进程加载模型，共用资源锁，执行完毕后退出。运行时提供依赖检查、日志和停止操作。

H3 使用 comfy 底层库加载权重和执行 offload，无需 ComfyUI 服务或节点工作流。配置方式见 [H3](docs/h3-local.md)、[本机运行时](docs/local-runtime.md) 和 [IndexTTS](docs/dialogue.md)。

### 命令适配器

```bash
magentic --provider command --generator-script /absolute/path/to/generate-video.sh
```

脚本接收 `--prompt`、`--seed`、`--steps` 和 `-o`，需要等待生成完成，写出五秒视频，并以状态码 0 退出。详见 [示例](examples/command-adapter.sh) 和 [接口约定](docs/providers.md)。

## 项目数据

Web 服务默认使用 `data/`，可通过 `--data-dir` 或 `STORY_DATA_DIR` 修改。目录内保存 SQLite 数据、素材、音色、日志、对话和供应商凭据。备份前停止服务，再复制整个目录。素材路径为绝对路径，移动目录时需要更新。

API Key 以明文文件保存在 `credentials/`，使用私有文件权限；API 不返回已保存的密钥。浏览器的布局和语言偏好单独保存，桌面偏好写入应用数据目录。

## 开发

后端使用 Python、SQLite 和 FFmpeg，前端使用原生 HTML、CSS 和 JavaScript。Agent 会话、模型、提示词和工具通过 Python 插件注册。Tauri 负责桌面窗口与后端生命周期。

```bash
python -m pip install -e .
./scripts/check.sh
```

检查需要 Node.js 和 FFmpeg。测试使用临时工作区、模拟模型和测试素材。浏览器回归与扩展约定见 [贡献指南](CONTRIBUTING.md)。

## 文档

| 文档 | 内容 |
| --- | --- |
| [桌面与 Web](docs/desktop.zh-CN.md) | 构建、数据目录、容器和反向代理 |
| [工作区](docs/workspaces.md) | 布局、停靠、故事与剪辑顺序 |
| [素材](docs/assets.md) | 角色、参考图、版本引用和定帧确认 |
| [候选](docs/candidates.md) | 生成记录和选片 |
| [模型](docs/agent-models.md) | 供应商和角色绑定 |
| [调用统计](docs/usage.md) | 逐请求 token、缓存命中、音视频时长与统计接口 |
| [创作智能体](docs/creative-team.md) | 自动分工、风格顾问和扩展方式 |
| [制作流程](docs/production.md) | 方案、确认、生成和导出 |
| [插件](docs/harness.md) | 服务、工具和生命周期 |
| [架构](docs/architecture.md) | 存储、HTTP API 和运行时 |
| [国际化](docs/i18n.md) | 界面语言和翻译开发 |
| [路线图](docs/roadmap.md) | 后续工作 |

## 已知限制

- 视频和音频使用固定轨道，尚未提供转场与关键帧。
- 导出为 H.264/AAC MP4，尺寸和帧率可配置。视频导入限制为单文件 1GB、时长一小时。
- 对白使用绝对时间，视频重排后不会自动跟随移动。
- 参考素材用于组织生成依据，不保证角色或人脸一致性。
- 任务串行执行，尚无账号、多人协作和分布式 worker。

## 许可证

[MIT](LICENSE)。模型、第三方依赖和素材遵循各自的许可证。
