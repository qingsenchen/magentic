# 模型管理 / Model library

从左侧「模型」打开独立工作区的统一目录，也可以从片段设置的「视频模型」旁进入。我的模型、发现模型、运行中、下载分别管理登记、来源、运行进程与文件传输。支持本地清单中的模型、MiniMax H3 的 Moark API，以及 Moark 的 z-image-turbo、qwen-image-edit、qwen-image-layered 图像卡片。图像项目默认显示图片模型，其他项目默认显示全部模型。

Open the **Models** workspace from the side rail or the video-model control in the inspector. My models, Discover, Running, and Downloads separate registrations, supported sources, processes, and transfers. The catalog includes local registrations, Moark's MiniMax H3 API, and three Moark image models: z-image-turbo, qwen-image-edit, and qwen-image-layered. Image projects initially show image models; other projects show all models.

API 卡片按已配置供应商与适配注册表生成；未适配的供应商模型不会因为名称相同或上游 `/models` 返回它而出现。发现页仅列出已实现的适配。Moark H3、z-image-turbo、Qwen-Image-Edit、qwen-image-layered 和 OpenAI gpt-image-1 分别使用明确的请求契约。供应商连接在「设置 → 供应商管理」保存，卡片的「配置供应商」跳转到该供应商。模型详情仅保存时长、比例等模型参数，不再保存单独密钥。参见 [模型适配](model-adapters.md)。

API cards bind registered connections to implemented provider/model adapters. Discovery shows implemented contracts only; vendor listings and matching model names do not imply support. Credentials are edited in Settings; model details contain generation options only.

## 使用模型 / Selection

- 「使用」选择当前项目的视频模型，刷新或重启后保留。
- 「设为工作区默认」同时用于当前项目，并供未指定模型的项目使用。
- 生成时可直接在片段设置切换模型。任务提交后保存模型来源、环境配置、权重路径和推理参数快照；切换模型不会改变已有任务。
- API 与本机配置可以并存，不自动回退或转为付费请求。API 参数在模型详情的内嵌配置页中设置；生成分辨率与成片输出设置相互独立。
- 历史候选和任务显示其模型来源。旧任务若没有模型记录，不补造历史信息。

Use selects a project default; Set workspace default also applies to projects without an explicit choice. Jobs freeze routing and inference settings at submission. Later choices do not rewrite jobs. Local/API configurations coexist, and failures never automatically switch to a paid endpoint. Configure API generation duration/aspect ratio from model details. Output dimensions are independent. New takes and jobs display their model origin; historical information is not invented.

模型列表、导入表单、下载和 API 设置均在工作区内展开，不使用管理弹窗。返回按钮恢复先前的创作或剪辑布局，刷新保留模型页。

Model lists, import forms, downloads, and API settings are inline workspace views, with no management modal. Return restores the previous layout; reload retains the model page.

API 密钥保存在供应商凭据文件中，不进入模型列表、浏览器存储或项目备份。一个 Moark 连接可同时供其视频与图片适配器使用；多个连接各自生成卡片。已有 H3 配置迁移为供应商连接，历史排队任务保留原始配置。

Credentials belong to provider connections and remain absent from catalogs, browser storage and portable projects. A Moark connection can serve video and image adapters. Multiple accounts produce separate cards. Existing H3 configuration is registered as a connection without rewriting queued jobs.

## 导入与运行环境 / Import and inference environments

在发现页选择「导入已有权重」，填写工作区机器上的绝对目录，并选择管理员清单中的推理环境。桌面端使用本机目录，Web 使用服务器目录。

Choose Import existing weights, enter an absolute directory on the workspace host, and select an operator-registered inference environment. Desktop paths belong to the current computer; Web paths belong to the server.

第一版不在浏览器中安装 Python、执行脚本或修改推理库路径。环境的 Python 和依赖代码仍由 `--local-models` 清单提供。可另存多份权重与 offload 参数配置，编辑不会修改管理员原清单。没有已登记环境时，导入与下载按钮保持不可用；先配置推理环境再导入。

The browser does not install Python or accept executable/repository paths. These come from `--local-models`. Save separate weight and engine-option profiles without changing the operator manifest. Import and download are unavailable until an inference environment has been registered.

H3 NVFP4 检查四个组件。文件存在和推理环境检查分别展示；「已就绪」表示入口、组件齐全，不代表已验证生成质量或当前设备有足够显存。配置项沿用引擎校验，包括 H3 必须启用 offload、尺寸对齐、预留显存及异步传输流范围。

H3 checks four components. File readiness and dependency checks are separate; neither guarantees successful inference or sufficient VRAM. Engine validation applies to alignment, offload, reserved VRAM, and transfer streams.

「解除登记」只移除应用登记及对应默认选择，保留目录与历史媒体。管理员清单条目需要从清单中移除。存在排队、运行或未取消的下载任务时拒绝解除登记。本版不提供删除大体积权重文件的按钮。

Unregister removes the application's registration and related defaults, retaining files and media. Operator-manifest entries are removed from their manifest. Active jobs/downloads block unregistering. This version does not delete weight files.

## 下载 / Downloads

H3 NVFP4 的发现条目提供固定的 ModelScope 组件清单：主模型来自 Abiray，文本编码器及两个 VAE 来自 Comfy-Org。约 31.7 GiB。下载前查看上游模型条款，选择已登记的 H3 推理环境。下载不会自动安装 CUDA、PyTorch 或 comfy 底层库，也不会自动开始生成。

The H3 NVFP4 entry has a fixed ModelScope manifest: diffusion weights from Abiray, text encoder and both VAEs from Comfy-Org, about 31.7 GiB total. Review upstream terms and select a registered H3 environment. Downloads do not install inference dependencies or start generation.

按文件显示字节进度、速度及校验状态；暂停后保留 `.part` 文件，继续时使用 HTTP Range。若源不支持续传，重新下载当前文件。完整大小与 SHA-256 校验通过才将临时文件替换为最终文件。服务重启把进行中的下载标为暂停，由用户选择继续。下载目标固定为工作区 `models/` 下的管理目录，不接收任意下载 URL。

Per-file byte progress, transfer rate, and verification are visible. Partial files survive pauses; resume uses HTTP Range, restarting the current file if unsupported. Size and SHA-256 must match before atomic finalization. Restart pauses incomplete downloads for explicit resumption. Destinations are managed workspace directories; arbitrary URLs are not accepted.

「取消下载」保留已下载文件，不删除外部目录。当前单个下载任务依次传输组件；下载完成仍需检查推理环境。网络、磁盘空间和校验失败都会保留可查看的状态。无需重新下载本机已有完整权重，可直接导入。

Cancel retains downloaded files. One download job transfers components sequentially. Dependency checks are still needed afterward. Existing complete weights can be imported without downloading again.

## 运行中 / Running

运行中页面列出应用拥有的推理或环境检查进程，可查看日志或「停止并释放」。当前 worker 随任务启动，任务结束退出；没有虚假的常驻状态或显存估计。停止生成进程会取消对应任务，已有素材保留。API 任务在任务记录管理，不显示成本机加载。

Running lists application-owned inference/check processes with logs and Stop and release. Current workers start per task and exit afterward. No resident-model state or VRAM estimate is fabricated. Stopping inference cancels its job and retains prior media. Remote jobs remain in the task list.

## 扩展 / Extension points

- `studio/model_adapters.py`: implemented vendor/model contracts.
- `studio/api_models.py`: provider binding, model options and frozen connection snapshots.
- `studio/model_library.py`: catalog, installations, defaults, routing and public projections.
- `studio/model_downloads.py`: fixed-source metadata, resume, hash verification and download state.
- `studio/local_runtime.py`: registered engine workers and environment checks.
- `studio/video_api.py`: remote credentials and asynchronous generation.
- `studio/static/model-library.js` / `.css`: model browser and editor.

Agent 工具 `list_generation_models` 与 `select_generation_model` 共享相同服务；`generate_scenes` 可使用可选 `model_id` 作为单次请求覆盖。文件下载、凭据和路径配置不暴露为 LLM 工具。项目包不迁移模型环境、权重与默认路由，在目标工作区另行选择。

Agent tools share the same services. `generate_scenes` accepts an optional per-request model ID. Downloading, credentials, and filesystem configuration are not exposed as LLM tools. Portable project bundles exclude environments, weights and routing defaults; choose models on the destination workspace.
