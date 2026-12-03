<div align="center">

# ShapeMove · 叙幕

**开源的 Agent 视频创作工作台。**

从故事构思、多次生成、候选选片到剪辑成片，在浏览器中完成。

[English](README.md) · **简体中文**

[快速开始](#快速开始) · [四个工作区一个项目](#四个工作区一个项目) · [接入模型](#接入模型) · [文档](#文档)

</div>

![ShapeMove 剪辑工作区：素材库、预览、视频与音频轨道，以及 AI 对话](docs/screenshots/edit.png)

> 截图来自实际应用中的独立演示项目：视频为 FFmpeg 生成的几何测试画面，音频为测试音，对话来自本地模拟模型。截图用于展示界面与流程，不代表 AI 视频或语音的生成质量。界面支持简体中文和 English，可在顶栏切换，语言偏好自动保存在当前浏览器。下方截图展示中文界面。

## ShapeMove 是什么？

ShapeMove 将故事策划、视频生成、候选选片和基础剪辑放在同一个本机工作台中。用户可以从一个简单想法开始，让 Agent 协助组织故事、补充镜头语言、准备可审阅的制作方案，再通过工具完成编辑，并在确认后生成和导出。

创作流程区分三个对象：

**故事镜头 → 多个候选素材 → 最终剪辑。**

一个镜头可以反复生成多个版本。对比预览不会改变剪辑；首个成功结果自动采用，后续结果进入候选库，由用户选择采用。剪辑顺序独立保存，可以重排或移出镜头，同时保留原故事及其素材。

**当前状态：** v0.1.0，本机单人 MVP，持续开发中。当前提供分镜级剪辑，以及固定的视频、原声和对白轨道。

## 四个工作区，一个项目

| 工作区 | 主要操作 |
| --- | --- |
| **创作** | 编辑故事概述、开场、伏笔、反转与回收；按场景或章节组织镜头，说明叙事作用与镜头语言。 |
| **生成** | 为镜头生成多个候选，任选两版 A/B 对比，查看提示词、种子等参数，再选择采用版本。 |
| **剪辑** | 搜索素材、预览候选，组织独立剪辑顺序，裁切、静音、顺序预览并导出。 |
| **声音** | 添加对白或旁白，选择参考音色，查看波形，调整起点、裁切、音量与静音。 |

每个工作区分别记住面板尺寸、顺序、显隐、资源标签及 AI / 属性标签。拖动分隔线调整大小，拖动面板标题交换位置，也可使用「布局」设置。AI 与属性可以合并为标签组或拆开显示。同一浏览器、同一访问地址下，刷新或重启服务后恢复布局。

<details>
<summary><strong>创作工作区：故事结构与镜头意图</strong></summary>

![故事结构、镜头计划卡片与 AI 创作对话](docs/screenshots/create.png)

</details>

<details>
<summary><strong>生成工作区：内嵌 A/B 对比与候选选片</strong></summary>

![生成工作区内对比同一镜头的两个候选版本](docs/screenshots/generate.png)

</details>

<details>
<summary><strong>声音工作区：对白波形与音频属性</strong></summary>

![原声、对白轨道与音频检查器](docs/screenshots/sound.png)

</details>

## 主要能力

- **Agent 协助制作**：可编辑的故事与分镜方案、可查看的工具结果、持久化对话，以及 Agent 发起生成、导出和删除前的操作确认。
- **明确交互对象**：将分镜、原声或对白拖入 AI 对话框，让模型准确定位要修改的元素。
- **候选版本管理**：保留多次生成结果，查看参数、对比播放、选回旧版或下载单个结果。A/B 支持共同起播和定位，暂不保证逐帧同步。
- **故事与剪辑分离**：时间线重排不改变故事顺序；移出剪辑保留故事镜头和候选。当前每个故事镜头最多在剪辑中出现一次。
- **素材与剪辑**：导入本地视频，按 24fps 对齐裁切，调整顺序与静音，顺序预览，导出 864 × 480 / 24fps、H.264 + AAC 的 MP4。
- **独立对白音轨**：V1 画面、A1 原声、A2 对白；接入 IndexTTS 2.5，支持参考音色上传、波形显示、起点、裁切、音量和静音。
- **本机持久化**：SQLite 保存项目、素材信息、任务快照、日志和对话；生成队列串行执行，关闭浏览器后任务继续。
- **插件式 Agent 架构**：会话、模型、工具、提示词和执行循环通过 Python 插件组合；前端无需构建，也不依赖运行时 CDN。

## 统一素材管理

角色、造型、场景、道具、风格、参考图、视频候选、对白和音色进入同一个素材库，支持项目与公共范围。镜头固定引用具体版本，更新角色不会改变旧镜头。上传并确认镜头定帧后，可交给支持首帧的适配器生成视频。本机 Diffusers 适配器可以生成定帧，检查确认后再使用；不保证人脸一致性。参见 [素材库说明](docs/assets.md)。

## 快速开始

提供两种运行形式：**Tauri 桌面版本机工作区**，以及**Web 版部署机器工作区**。共用业务核心、模型配置和素材流程；桌面窗口自动管理本机服务。构建、数据目录及部署说明见 [桌面与 Web 使用说明](docs/desktop.zh-CN.md)。

从源码运行需要 **Python 3.10+、FFmpeg**（含 `ffprobe` 和 `libx264`）及 `pip install .` 安装的轻量依赖 `psutil`。模型推理环境单独部署。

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

打开 [http://127.0.0.1:8189](http://127.0.0.1:8189)。演示视频后端生成五秒几何测试画面，无需 GPU 或权重；它不提供文本模型或真实语音。使用 Agent 与对白生成时，分别配置对应后端。

也可以安装命令入口：

```bash
python3 -m pip install .
shapemove --provider demo --data-dir ~/.local/share/shapemove
```

在可信局域网内访问，可使用 `./run.sh --provider demo --host 0.0.0.0`，然后从其他设备打开 `http://<服务器局域网IP>:8189`。设备共享项目和模型配置。当前没有登录和用户隔离，不适合直接作为公网服务部署。

## 接入模型

ShapeMove 按两种模型使用方式设计：纯 API 调用与本机部署模型，共用素材和剪辑流程，也允许按能力组合使用。当前已接入文本 API，以及 GGUF 文本、Diffusers 图片、H3 / Wan 视频和 IndexTTS 的本机直接推理适配器；图片、视频和语音的内置远程 API 适配尚待实现。参见 [两种工作方式与支持情况](docs/backend-modes.md)。

文本、图片、视频和语音分别配置。添加文本模型供应商不会自动安装或切换视频模型。

### 本机直接推理

由 ShapeMove 管理独立进程，直接导入推理库，不需要启动 ComfyUI、Ollama 或 IndexTTS 网页服务。按 [模型清单示例](examples/local-models.json) 注册本地 Python 环境与完整权重：

```bash
./run.sh --provider demo --local-models /absolute/path/to/local-models.json
```

打开「模型配置 → 本机直接推理」，按类型检查依赖、选择模型、查看日志或停止运行。模型按请求加载，受管理进程共用资源锁，完成后退出。图片生成结果进入素材库，确认后才能用作首帧。

已有 H3 NVFP4 检查点可使用 `minimax_h3` 引擎直接加载，通过 comfy 底层模型库运行，**不启动 ComfyUI 服务、不使用节点工作流**。模型与环境仍需单独准备；其他适配器目前只有合成测试覆盖。详见 [H3 接入](docs/h3-local.md) 和 [运行时配置与限制](docs/local-runtime.md)。

### Agent / 文本模型

点击顶栏「模型配置」，添加供应商，填写 Base URL、所需的 API Key 和实际模型名，再设置默认 Agent 模型。策划、分镜和剪辑角色可分别绑定不同模型。

新建供应商默认使用 [Moark](https://moark.com)，Base URL 为 `https://api.moark.com/v1`，填写自己的 API Key 和模型 ID 即可继续配置；已有配置保留。模型需要支持 OpenAI 兼容的 Chat Completions 工具调用。另提供 DeepSeek、硅基流动、火山方舟、OpenRouter 和本地 / 自定义兼容接口预设。获取模型列表为可选操作；测试连接会发出一次短文本请求，可能产生供应商费用。

可以尝试：“给故事增加一个结尾镜头，先不要生成”“把第二镜裁为 1～4 秒并静音”。完整制作可从「想法成片」开始，先审阅故事与分镜方案，再确认执行。详见 [模型配置](docs/agent-models.md) 和 [制作工作流](docs/production.md)。

### 视频生成

通过一个阻塞执行的脚本，连接已部署的生成器，例如 MiniMax H3 / ComfyUI 工作流：

```bash
./run.sh --provider command \
  --generator-script /absolute/path/to/generate-video.sh
```

平台按以下协议调用脚本：

```text
generate-video.sh --prompt "描述画面与声音…" --seed 42 --steps 20 -o /absolute/output.mp4
```

脚本需要等待生成完成、写出五秒视频，并返回退出码 0。模型加载、offload 和推理设置由适配脚本负责；ShapeMove 负责队列、结果校验、候选库和日志。项目不附带权重，也不自动下载权重。参见 [适配示例](examples/command-adapter.sh) 与 [后端协议](docs/providers.md)。

### 对白 / 语音

默认真实语音适配为 **IndexTTS 2.5**。需要另行安装推理环境与权重，配置 Python、仓库和模型目录，或提供语音适配脚本，再上传 1～60 秒参考人声。[语音接入文档](docs/dialogue.md) 提供具体命令和脚本协议。

未配置时界面会明确显示尚未部署，不会自动用测试音替代。视频与语音共用串行队列。对白使用成片绝对时间，重排视频后不会自动跟随移动，导出前需要检查位置和时长。

## 数据与运行

数据默认保存在 `data/`，可用 `--data-dir` 或 `STORY_DATA_DIR` 修改，包含数据库、素材、音色、任务日志、对话和供应商凭据。界面布局单独保存在浏览器 localStorage；localhost 与局域网 IP 分别保存布局。

备份时停止服务并复制整个数据目录。数据库中的素材路径是绝对路径，迁移目录时需另行处理。API Key 以本机明文文件保存在 `credentials/`，目录与文件设有私有权限；API 不回显已保存的密钥。数据备份需要按敏感资料管理。

Linux 下使用相同数据目录重启时，会尝试接管仍在执行的生成子进程。未结束的 Agent 对话标记为中断，不自动重放。异常退出后，请先检查生成后端队列再重试。视频导入上限为单文件 1GB、时长一小时。

## 架构与扩展

```text
浏览器工作区 → HTTP API → SQLite 项目与串行任务
                  │
                  ├─ Agent Harness → 模型供应商与插件工具
                  ├─ 本机运行时 → 独立推理库进程
                  ├─ 视频适配脚本 → 已部署的生成后端
                  ├─ 语音进程 → IndexTTS / 语音适配脚本
                  └─ FFmpeg → 素材转换与整片导出
```

Harness 是参考 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的独立 Python 实现，使用服务注入、事件和可释放的插件注册，不兼容 Cordis 或 dsh 插件包。

```bash
# 显式指定插件组合，示例中包含风格指南插件
./run.sh --agent-profile examples/agent-profile.json
```

插件是由管理员配置的可信服务端 Python 模块。开发说明见 [Harness 架构](docs/harness.md) 和 [贡献指南](CONTRIBUTING.md)。

## 开发与测试

```bash
# Python 集成测试、JS 语法、Node 契约与补丁检查
./scripts/check.sh
```

开发检查需要在 Python、FFmpeg 之外安装 Node.js。测试使用临时数据、模拟文本模型和合成素材，不下载权重、不调用 GPU。可选浏览器回归需要 Playwright 与 Chromium：

```bash
npm install --prefix /tmp/shapemove-browser playwright
SHAPEMOVE_PLAYWRIGHT=/tmp/shapemove-browser/node_modules/playwright \
  CHROME_PATH=/path/to/chromium \
  node tests/frontend/workspaces.browser.cjs
```

使用相同环境变量执行 `node scripts/capture-screenshots.cjs` 可通过独立演示项目重新截图。参见 [截图说明](docs/screenshots/README.md)。

## 界面语言

在顶栏选择「简体中文 / English」，无需刷新即可切换。首次打开跟随浏览器语言（中文使用简体中文，其他语言使用英文），手动选择后优先使用已保存的偏好。项目内容、提示词、对白、素材名称和 AI 回复保留原文；界面语言与语音合成语言独立设置。切换时保留未保存的表单与聊天草稿。原始推理日志、未收录的插件或外部服务错误保留原文。

新增文案或语言请参阅 [国际化开发说明](docs/i18n.md)。

## 文档

| 文档 | 内容 |
| --- | --- |
| [桌面与 Web](docs/desktop.zh-CN.md) | Tauri 构建、本机目录、容器与反向代理 |
| [统一素材](docs/assets.md) | 项目与公共资产、固定版本、镜头参考及定帧确认 |
| [专业工作区](docs/workspaces.md) | 阶段视图、停靠、故事 / 剪辑分工、布局持久化 |
| [候选版本](docs/candidates.md) | 生成历史、对比和明确采用 |
| [Agent 模型](docs/agent-models.md) | 供应商、模型别名与角色绑定 |
| [制作流程](docs/production.md) | 想法 → 审阅 → 生成 → 成片确认 → 导出 |
| [两种工作方式](docs/backend-modes.md) | 远程 API、本地推理、能力选择与当前支持情况 |
| [本机直接推理](docs/local-runtime.md) | 模型清单、独立进程、offload、停止与运行边界 |
| [视频后端](docs/providers.md) | 适配脚本及生成协议 |
| [对白音频](docs/dialogue.md) | IndexTTS 2.5 接入与音轨 |
| [插件架构](docs/harness.md) | 生命周期、服务、工具与扩展点 |
| [元素引用](docs/references.md) | 拖入 AI 的上下文与引用类型 |
| [系统架构](docs/architecture.md) | 存储、HTTP 接口与运行边界 |
| [路线图](docs/roadmap.md) | 后续规划 |

欢迎提交 Issue、改进文档，或发起范围清晰的 Pull Request。

## 当前边界

尚未提供任意多轨剪辑、转场、字幕、关键帧、同一镜头的多个独立剪辑实例，也不保证角色一致性。停靠支持面板排序与 AI / 属性标签组，尚非通用嵌套停靠系统，不支持浮动多显示器窗口。当前没有账号、多人协作、分布式 worker 或推理沙箱。

## 许可证

项目代码使用 [MIT](LICENSE)。模型权重及生成、导入素材各自遵循对应许可证与使用条件。
