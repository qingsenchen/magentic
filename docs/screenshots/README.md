# Screenshots / 截图

README gallery refreshed on 2026-12-07 from the current interface at 1680 × 1050, in an isolated temporary workspace. It includes the compact toolbar, ArtPlayer controls, timeline tools, inline plan confirmation, model settings, and extensions. Chinese views are accompanied by English editing and comparison views. The separately captured native Linux image is from an earlier release and is not used in the main READMEs.

主 README 截图于 2026 年 12 月 7 日更新，均从实际运行的最新版网页界面截取，未修改产品界面。旧版 Linux 原生窗口图单独保留，不用于主 README。中文 README 展示默认中文界面，英文 README 的首图与候选对比使用英文界面；其余截图展示同一演示项目的各个操作环节。

| File | View / 界面 |
| --- | --- |
| [agent-mentions.png](agent-mentions.png) | Specialist mentions / @ 智能体选择 |
| [conversation.png](conversation.png) | Conversation entry / 对话首页 |
| [edit.png](edit.png) | Editing overview / 素材、视频预览、时间线与助手 |
| [edit-en.png](edit-en.png) | English editing overview / 英文剪辑界面 |
| [create.png](create.png) | Markdown writing and shot planning / Markdown 文稿与镜头计划 |
| [generate.png](generate.png) | Side-by-side take comparison / 中文候选对比 |
| [generate-en.png](generate-en.png) | English take comparison / 英文候选对比 |
| [sound.png](sound.png) | Dialogue inspector and tracks / 对白检查器与音轨 |
| [assets.png](assets.png) | Asset library and character references / 素材库与角色参考 |
| [shot-references.png](shot-references.png) | Pinned reference versions / 镜头角色、场景与定帧绑定 |
| [shot-editor.png](shot-editor.png) | Shot descriptions and trim controls / 分镜参数与裁切 |
| [assistant.png](assistant.png) | Focused conversation with a shot reference / 分镜引用与专注对话 |
| [production-plan.png](production-plan.png) | Inline story proposal / 对话内故事方案 |
| [production-confirm.png](production-confirm.png) | Apply or confirm production / 应用方案与开始制作确认 |
| [settings.png](settings.png) | Settings provider directory / 设置供应商目录 |
| [models.png](models.png) | Model providers and aliases / 模型供应商与模型别名 |
| [usage.png](usage.png) | Request ledger and model usage / 调用明细与模型用量 |
| [subtitles.png](subtitles.png) | Subtitle cue editing / 字幕时间与文本编辑 |
| [soundtrack.png](soundtrack.png) | Soundtrack timing, volume and fades / 配乐与音效设置 |
| [output-settings.png](output-settings.png) | Output dimensions, frame rate and burn-in / 导出尺寸、帧率与字幕 |
| [timeline-menu.png](timeline-menu.png) | Clip editing context menu / 时间线片段操作 |
| [extensions.png](extensions.png) | Loaded plugins / 已加载插件 |
| [agents.png](agents.png) | Specialists and style advisers / 智能体与风格顾问 |
| [model-library.png](model-library.png) | Model workspace, current local H3 registration / 模型工作区与现有本机 H3 |
| [model-discover.png](model-discover.png) | Supported H3 downloads and API / H3 下载与 API 目录 |
| [desktop-linux.png](desktop-linux.png) | Earlier native Tauri capture / 旧版 Linux 客户端截图 |

## Media and demo content / 素材说明

The fox footage was previously generated locally with MiniMax H3 during deployment checks. The gallery replays two existing clips through a temporary command adapter to populate takes; it does not rerun inference. The images used as references are frames extracted from that footage. No raw video or model weights are committed.

The “Bread's Secret” story is a staged planning example. The repeated fox clips illustrate the editor and candidate controls; they do not depict the complete bread-and-bird story or demonstrate character-consistent generation. Assistant responses, production plans, and token usage use a local mock model. Voice references and dialogue audio are test tones, not IndexTTS speech. Settings and provider screenshots use a disposable workspace with placeholder credentials; saved keys are never shown.

狐狸视频来自此前本机 MiniMax H3 部署验证的真实输出，本次通过临时适配器回放两个已有片段，填充候选以展示界面，没有重新运行推理。参考图从视频抽帧取得。仓库仅保存界面截图，不提交原始视频或模型权重。

「面包的秘密」为演示用故事策划。不同镜头中重复使用狐狸片段，用于展示操作，不代表完整剧情已生成，也不用于证明角色一致性。助手回复、制作方案和 token 用量使用本地模拟模型，音色与对白为测试音，不代表 IndexTTS 语音效果。设置与供应商截图使用临时工作区和占位凭据，未包含真实密钥。

## Reproduce / 重新截图

Requires Python with the application installed, FFmpeg, Node.js, Playwright, and Chromium.

```bash
npm install --prefix /tmp/magentic-browser playwright
MAGENTIC_PLAYWRIGHT=/tmp/magentic-browser/node_modules/playwright \
  CHROME_PATH=/path/to/chromium \
  node scripts/capture-screenshots.cjs /path/to/fox-take-a.mp4 /path/to/fox-take-b.mp4
```

Supply five-second video files you have permission to use. Inputs are read only and copied into the temporary workspace. The script runs a disposable backend and mock model, populates project data through application APIs, and opens the same UI controls a user would use. It captures 22 views, checks for overflow and JavaScript errors, then stops its services and removes temporary data. `PYTHON` selects the interpreter. Omit `CHROME_PATH` to use a Playwright browser.

Without video arguments it uses FFmpeg test patterns and skips the reference-binding screenshot, which requires extracted image references. The older native desktop image was captured separately. README images are displayed directly; click an image to inspect it at full size.

The model-library and model-discover images show the current local registration and public catalog. No inference or downloads were started for those captures. They were captured separately from the staged project gallery.

模型管理两张截图单独展示当前本机 H3 登记与公开目录，未启动推理或下载，与故事演示项目图库分别截取。

Settings and provider editor screenshots can also be reproduced with `node tests/frontend/providers.browser.cjs` using the same Playwright environment. This uses placeholder credentials and does not send model requests.
