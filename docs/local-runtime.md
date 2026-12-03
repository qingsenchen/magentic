# 本机直接推理

ShapeMove 自己启动独立 Python 进程、导入推理库并读取本机权重。这个模式不需要启动 ComfyUI、Ollama 或 IndexTTS HTTP 服务。推理仍使用 llama.cpp、Diffusers、PyTorch、IndexTTS 等外部开源库；它们与第三方在线服务是不同的依赖。

这是第一版运行时与适配器。尚未提供模型商店、自动下载、环境安装、常驻模型缓存或通用权重转换。自动化测试使用合成推理库验证真实进程、Agent 工具和媒体归档链路，各引擎的真实硬件验证情况分别记录；H3 配置与验证见 [H3 直接推理](h3-local.md)，其他引擎仍只有合成测试覆盖。

## 已接入的引擎

| ID | 输入 / 输出 | 权重格式与限制 |
| --- | --- | --- |
| `llama_cpp` | 对话、结构化工具调用 | 本地 GGUF；模型训练与 chat format 必须支持工具调用，不能假设所有 GGUF 都适合 Agent |
| `diffusers_image` | 提示词 → PNG 定帧 | 含 `model_index.json` 的完整 Diffusers 文生图目录；不支持参考图或单文件检查点 |
| `minimax_h3` | 提示词、可选已确认首帧 → 5 秒带生成音频的 MP4 | H3 FL2VA NVFP4 + Qwen3-VL NVFP4 AWQ + 视频 / 音频 VAE，使用 comfy 底层模型库，不执行工作流 |
| `wan_video` | 提示词 → 5 秒静音 MP4 | Wan 2.1 文生视频的完整 Diffusers 目录，`_class_name=WanPipeline` |
| `wan_i2v` | 已确认首帧 + 提示词 → 5 秒静音 MP4 | Wan 2.1 图生视频目录，`_class_name=WanImageToVideoPipeline`；不接受缺失首帧的任务 |
| `indextts25` | 台词 + 参考音色 → WAV | IndexTTS 2.5 源码 / Python 环境与完整 checkpoints，包含 `config.yaml` |

Wan 视频按 81 帧、16fps 生成，再由 FFmpeg 转为编辑器使用的 5 秒、24fps H.264。H3 按自身的 124 帧网格联合生成音视频，保留前 120 帧并裁为五秒。定帧进入统一素材库，初始未确认，用户检查并确认后才能绑定为视频首帧。视频仍进入候选版本；对白复用已有音轨和波形流程。

**已有 H3 NVFP4 权重请使用 `minimax_h3` 引擎。** 它复用管理员安装的 comfy 底层模型、量化与 offload 库，不启动 ComfyUI 服务、不读取节点工作流。Wan 引擎仍不能加载 H3。H3 的量化由权重元数据决定，不接受 `dtype` 作为量化开关；其他引擎的 `dtype` 支持 float16、bfloat16、float32。

## 注册本地模型

1. 按推理库官方说明准备独立 Python 环境和完整本地权重。建议使用 Python 3.10–3.12 等该库支持的版本；应用服务的 Python 不必与推理环境一致。
2. 复制 [配置示例](../examples/local-models.json)，只保留需要的条目，将所有占位路径改为真实绝对路径。
3. 通过启动参数注册清单，打开「模型配置 → 本机直接推理」，先检查环境，再选择对应类型的默认模型。

```bash
mkdir -p .local
cp examples/local-models.json .local/local-models.json
# 编辑 .local/local-models.json 中的权重与 Python 路径
./run.sh --provider demo --local-models "$PWD/.local/local-models.json"
```

已有命令后端可以与直接推理同时注册：

```bash
./run.sh --host 0.0.0.0 --provider command \
  --generator-script /absolute/path/to/generate-video.sh \
  --local-models "$PWD/.local/local-models.json"
```

也可使用 `STORY_LOCAL_MODELS=/absolute/path/to/models.json`。启动时读取清单，修改清单后需重启服务。使用原数据目录会保留模型选择；删除被选中的注册条目后，需要在界面重新选择，系统不会自动退回远程服务。

最小文本模型配置：

```json
{
  "version": 1,
  "models": [{
    "id": "my-agent",
    "name": "本机 Agent",
    "engine": "llama_cpp",
    "python": "/opt/shapemove/text-env/bin/python",
    "model_path": "/data/models/agent.gguf",
    "timeout": 600,
    "options": {"context_size": 8192, "gpu_layers": 0, "max_tokens": 2048}
  }]
}
```

`python` 保留虚拟环境路径，不解析到其基础解释器。GGUF 的 `gpu_layers=0` 使用 CPU；GPU 加速需要适配本机 CUDA 的 llama-cpp-python 构建，并调整层数。该配置不承诺任何模型都能放入当前显存。

Diffusers 图片 / Wan 视频的 `offload=true` 调用 Diffusers 的 `enable_model_cpu_offload()`，需要 Accelerate 和可用 CUDA；这是模型组件 offload，无法保证最大单个组件一定适合显存。CPU 模式需设 `offload=false, device=cpu, dtype=float32`，速度与兼容性由模型决定。Wan 图生视频模型较大，16GB 显卡与 32GB 内存不保证能够运行。

IndexTTS 使用 `repo_path` 将其源码加入导入路径，并在源码目录中运行，直接导入 `indextts.infer_v2_5.IndexTTS2`。需要按该版本官方说明准备其全部额外依赖与缓存；仅有 `config.yaml` 不代表权重齐全。

## 使用与生命周期

- 文本、图片、视频、语音分别选择，可以混合使用 API、本机服务与本机直接推理。已选本机文本模型优先于 API 角色绑定，取消选择后恢复原 API 配置。
- 任务和 AI 对话未完成时禁止切换模型，避免用户对当前执行方式产生误判。排队媒体任务保存当时的完整模型配置与素材版本；后续修改清单不改变该任务。
- 本机文本对话走已有 Agent 工具协议与确认流程。媒体任务共用持久化队列；素材库「生成定帧」提供本地图片入口，暂未新增 Agent 图片生成工具。
- 每次推理启动一个独立进程，完成后退出并释放该进程的模型内存。Agent 的多轮工具调用目前会多次加载模型，速度优先级低于首版隔离与资源释放，尚无常驻缓存。
- 所有直接推理进程通过同一个 Linux 文件锁串行使用资源，等待锁也计入超时。这个锁不控制外部 ComfyUI、命令脚本或其他 GPU 应用，应避免与它们并发运行大型模型。
- 模型管理中可查看日志及「停止并释放」。停止会终止该受管理进程组，媒体任务标记取消；文本对话标记失败并说明已停止。不会尝试调用远程 API 补救。
- 服务重启后尝试通过固定 worker 和私有请求路径识别原进程，避免重复生成；已完成的输出继续校验并归档。启动尝试已登记但进程不存在时标记失败。Agent 对话不自动重放，遗留文本进程可在模型管理中停止。

## 离线与检查

推理 worker 设置 `HF_HUB_OFFLINE=1`、`TRANSFORMERS_OFFLINE=1`，Diffusers 加载使用 `local_files_only=True`。不发起 ShapeMove 内置的模型 API 请求，也不自动下载缺失权重。这不是操作系统网络沙箱：第三方库、模型自带行为和 IndexTTS 的其他下载器仍需管理员审查；严格离线部署应预先准备全部缓存并在系统层禁网。

「已配置」只检查 Python、路径和基本模型格式。「检查环境」在指定解释器中检查依赖模块入口，不加载完整权重、不验证 CUDA、算子兼容或模型输出。首次真实生成才能验证完整环境。失败后查看本机模型运行日志与对应任务日志，不要把依赖检查通过当作部署成功。

文件位置：

- `data/local-runtime/*.request.json`：私有推理请求，权限 0600，可能包含提示词与内部绝对路径。
- `*.result.json`、`*.log`：执行结果与日志；目录权限 0700，备份时按项目私有数据处理。日志尚无自动清理策略。
- SQLite `local_bindings`、`local_runs`：默认模型与运行状态。
- 素材公开元数据记录模型 ID、名称、引擎和推理选项，不暴露清单中的 Python / 权重路径；诊断日志可能含内部路径。

本机单人工作台没有鉴权，LAN 用户共享配置和日志。浏览器只能选择管理员已注册的模型，不能提交 Python 路径、导入模块或任意执行命令。推理依赖是可信代码，独立进程用于生命周期管理，不提供代码沙箱。

## 扩展引擎

1. 在 `studio/local_engines/` 新建模块，实现 `run(profile, request) -> JSON 可序列化结果`。
2. 在 `ENGINES` 固定注册表声明类型、模块、依赖、权重格式与真实能力，并补充对应配置校验。
3. 复用 `local_runtime` 的私有 IPC、进程、文件锁、停止与恢复；不要在 HTTP 服务中导入大型推理依赖。
4. 媒体写入指定 `output`，正常返回后交给现有队列校验 / 归档。能力声明必须与实际使用的参考输入一致。
5. 用合成库测试失败、取消和重启，再单独记录真实模型验证环境。新引擎不要求修改故事、素材或时间线数据格式。

检查入口：`./scripts/check.sh` 与 `tests/frontend/local-models.browser.cjs`。自动化测试不下载模型、不使用真实 GPU；真实硬件验收另行记录。
