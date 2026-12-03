# MiniMax H3 本机直接推理

`minimax_h3` 引擎直接加载已有 H3 FL2VA NVFP4 权重，由 ShapeMove worker 完成文本编码、联合音视频采样、视频 / 音频 VAE 解码和 MP4 编码。既不启动 ComfyUI HTTP 服务，也不读取节点图、执行工作流或使用自定义节点。

仍依赖管理员安装的 **comfy 底层推理库**，用于 H3 模型结构、NVFP4 / AWQ 算子、采样和 AimDO 动态显存管理。源码位于 ComfyUI 仓库的 `comfy/`；引擎不导入 `nodes`、`comfy_extras`、`execution`、`server` 或 `main`。这是去除服务和工作流依赖的实现，尚非完全移除 comfy 代码依赖的独立 H3 重写。

## 权重和环境

复用已有文件，不需要重新下载或将 NVFP4 展开成全精度：

```text
model_path/
├── diffusion_models/MiniMax_H3_FL2VA_pruned_nvfp4.safetensors
├── text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors
└── vae/
    ├── minimax_h3_video_vae_fp16.safetensors
    └── minimax_h3_audio_vae_fp32.safetensors
```

来源：[Abiray H3 NVFP4](https://modelscope.cn/models/Abiray/Minimax-H3-nvfp4-INT4-INT8-Convrot)、[Comfy-Org H3 组件](https://modelscope.cn/models/Comfy-Org/MiniMax-H3)。其他变体、单独模型名、Ref2VA 检查点或图像模型尚未适配；不要直接替换为不兼容权重。

需要支持当前 H3 实现的 Python 环境、PyTorch / CUDA、comfy-kitchen、comfy-aimdo 和底层库依赖。当前本机环境为 Linux、RTX 5060 Ti 16GB、32GB 内存，Python 3.12、PyTorch 2.14.1+cu130；底层代码为 ComfyUI 0.46.0，提交 `de95f0946742173d5564df0bca354b5221bdffc2`。不同版本的内部 API 可能变化，需要重新验证。

## 启动

复制 [H3 专用清单](../examples/local-models-h3.json)，修改 `python`、`repo_path` 和 `model_path`。`repo_path` 是包含 `comfy/` 的源码目录，`python` 可以复用原推理虚拟环境。路径只在管理员文件中设置，不由网页或 Agent 传入。

```bash
./run.sh --host 0.0.0.0 --provider local \
  --local-models /absolute/path/to/local-models-h3.json
```

「模型配置 → 本机直接推理 → 视频」选择 H3，然后按现有分镜生成流程执行。`--provider local` 在未选择模型时明确报错，不回退到旧 ComfyUI 命令或演示视频。模型选择会保留在原数据目录。

本机部署的启动入口为 `.local/start.sh`，清单为 `.local/local-models.json`。这两个文件属于本机配置，不提交到开源仓库。编译 CUDA 内核需要 Python 头文件时，可在启动脚本中配置本机 `CPATH`；不在公共代码中写死机器路径。

## 生成参数与资源

- 分镜提示词、seed、steps 沿用任务快照；默认 20 步。
- 默认 864×480，宽高必须为 32 的倍数。生成 124 帧的 H3 合法时序潜变量，保留前 120 帧，输出 5 秒 / 24fps H.264 + AAC。
- FL2VA 可接受文本和可选首帧。首帧必须在素材库中确认并显式绑定；会同时进入 Qwen 视觉编码和视频 VAE keyframe 条件。其余身份资产仍主要作为创作上下文，不代表独立多图身份条件已实现。
- 默认 `offload=true`，预留显存 `reserve_vram_gb=3.5`、异步传输流 `async_offload=2`。初始化必须成功启用 AimDO 动态显存管理，否则报错，不退回可能耗尽显存的加载方式。
- `fast_disk=false` 为默认。已验证 NVMe 本机可开启 `true`；对慢盘、网络盘应先测试。保留磁盘映射权重，不修改或截断原权重文件。
- 生成音频作为候选视频的原声进入 A1，与 IndexTTS 的 A2 对白独立，剪辑时可静音。H3 不替代对白音色克隆，也不保证台词逐字准确。
- 使用现有本机资源锁、超时、日志、停止和重启恢复。任务结束进程退出。其他外部 GPU 进程不受锁控制。

## 开源依赖边界

ShapeMove 没有复制 comfy 源码或打包权重。comfy 底层代码按其 GPL-3.0 许可证使用，量化库和权重另有各自许可证。MIT 的 ShapeMove 仓库许可证不替代这些依赖的许可；发布包含底层库的组合包时应遵守上游许可证及源码提供要求。

## 验证

自动化检查覆盖 H3 清单、组件缺失、尺寸和 offload 参数、动态初始化失败，以及纯本机后端未选择模型时的报错。通用进程取消、恢复、资源锁和素材归档由运行时测试覆盖。2026-12-03 已在上述本机环境完成真实 GPU 验收：

- 20 步文生视频：原有 NVFP4 权重直接加载，生成雪地狐狸五秒视频，已抽帧检查画面。
- 4 步首帧图生视频：通过工作台实际入队，已确认首帧同时进入文本视觉编码与 VAE 条件；约 112 秒完成并归档为新候选。4 步只用于流程测试，不作为画质推荐。
- 两份成品均由 ffprobe 验证为 864×480、24fps、120 帧、5.000 秒 H.264 视频和 5.000 秒双声道 AAC 音频。
- 首帧候选的素材元数据包含 H3 模型和 `first_frame` 实际输入记录；完成后推理进程已退出。
- 验证期间 8188 没有监听服务；ShapeMove 使用 `--provider local`，未配置旧生成脚本。未重下载或修改已有权重。

这些结果验证当前机器和检查点组合，不保证其他 GPU、任意分辨率或其他权重变体兼容，也不代表已保证角色一致性或音频语义质量。
