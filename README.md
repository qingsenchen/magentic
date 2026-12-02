# Story Studio · 叙幕

在浏览器里管理视频生成，用分镜时间线剪出成片。

**0.1.0 / 本机单人 MVP**。项目代码使用 MIT 许可证。项目不包含模型权重；所接入模型及生成素材的使用条件由各自许可证决定。

## 已实现

- 多项目管理，SQLite 自动保存，刷新后继续编辑。
- 分镜提示词、种子、采样步数；单镜生成、批量排队、任务历史、日志和失败重试。
- 演示后端、可配置的命令后端；可接入 MiniMax H3 / ComfyUI 等现有生成脚本。
- 导入本地视频，转换为浏览器可播放的 MP4，显示缩略图。
- 时间线拖拽排序、前移/后移、复制、删除；按帧设置片段入点/出点和静音。
- 顺序预览，导出 H.264 + AAC 的 MP4 整片；导出时统一为 864×480 / 24fps。
- 生成队列持久化；关闭浏览器后任务继续执行。Linux 上工作台重启后会尝试接管仍运行的任务进程。

这是分镜级剪辑器。多轨编辑、转场、字幕、角色一致性控制、账号与多人协作尚未实现。当前只监听 `127.0.0.1`，不直接作为公网服务使用。

## 快速开始

需要 **Linux、Python 3.10+、FFmpeg（含 ffprobe / libx264）**。后端只使用 Python 标准库，前端无打包步骤和外部 CDN。

```bash
# Ubuntu / Debian
sudo apt install python3 ffmpeg

# 在仓库目录启动，默认演示模式
./run.sh
```

打开 <http://127.0.0.1:8189>。演示模式生成可辨识的几何测试视频，**不调用 AI 模型**，适合先体验项目、队列、裁切和导出。

也可以安装命令入口：

```bash
python3 -m pip install .
story-studio --provider demo --data-dir ~/.local/share/story-studio
```

## 接入实际生成后端

命令适配器直接调用可执行脚本，使用参数数组传入提示词，不经过 shell 拼接。

```bash
./run.sh --provider command --generator-script /path/to/generate-video.sh
```

生成脚本协议：

```text
generate-video.sh --prompt "描述" --seed 42 --steps 20 -o /absolute/output.mp4
```

脚本需要等待任务完成、写出 5 秒视频并返回 0；失败时返回非零状态，把错误写入 stderr。需要音轨时由脚本生成；无音轨的素材在整片导出时会补静音。平台保留脚本的 stdout/stderr 日志，不依赖特定模型或 ComfyUI 安装目录。详细协议见 [后端适配](docs/providers.md)。

参数也可以通过环境变量设置：

```bash
export STORY_PROVIDER=command
export STORY_GENERATOR_SCRIPT=/path/to/generate-video.sh
export STORY_DATA_DIR=/path/to/persistent-data
./run.sh
```

可选 `--demo-video /path/to/example.mp4` 会在**新数据目录第一次启动**时将本地示例复制到初始项目中，不随仓库分发该视频。`--port` 默认 8189。

## 基本操作

1. 新建项目，添加分镜；也可粘贴文本，以空行分出多个镜头。
2. 填写提示词，生成单镜或所有待完成镜头。排队任务可从任务记录中移除。
3. 导入其他视频作为镜头；选择镜头后设置入点、出点和静音。
4. 拖拽时间线排序，用“顺序预览”检查，所有镜头完成后导出整片。
5. 从任务记录下载成片或历史生成版本。修改生成提示词或固定种子后需要重新生成，再导出。

新生成的视频默认为 5 秒；导入素材默认先使用前 5 秒，可以把出点改为原片时长以内的任意位置。裁切按 24fps 对齐，不破坏原片。单镜“下载”下载原片；整片导出应用裁切、顺序和静音设置。

## 数据与运行

默认项目数据库、素材、任务快照和日志都在仓库的 `data/` 中，已加入 `.gitignore`。备份时停止工作台并复制整个数据目录；暂不提供跨目录迁移命令，数据库中的素材路径为绝对路径。

关闭浏览器不会停止生成；Ctrl+C 退出工作台也不强行终止正在执行的生成子进程。重启时使用相同数据目录。任务启动和进程号保存之间存在很短的故障窗口，强制断电后请先核对生成后端队列再重试，避免重复计算。

本地写接口校验同源请求，媒体支持 Range 播放；上传限制为 1GB、视频时长最多 1 小时。上传和导出会使用 CPU 转码。没有账号隔离、资源配额、任务执行沙箱或分布式 worker；公网版本需要独立设计这些能力。

## 开发与测试

```bash
python3 -m unittest discover -s tests -v
node --check studio/static/app.js
```

测试使用临时数据库和 FFmpeg 测试媒体，不下载权重、不调用 GPU。代码结构与接口说明见 [架构](docs/architecture.md)，开发方向见 [路线图](docs/roadmap.md)。

欢迎通过 issue 描述复现步骤，通过 PR 提交小而完整的改动。见 [贡献指南](CONTRIBUTING.md)。
