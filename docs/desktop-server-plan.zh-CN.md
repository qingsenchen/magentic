# ShapeMove 桌面版与 Web 版部署方案

更新日期：2026-12-03。采用 Tauri 2。本文按用户确认的范围收敛：**客户端只提供本机工作区；Web 版提供部署机器上的工作区。** 首版代码已实现，构建与运行方式见 [使用说明](desktop.zh-CN.md)。Windows/macOS 尚待 CI 构建与真机验收。

## 1. 两种启动方式，同一套程序

| 交付形式 | 打开方式 | 项目、素材、任务和模型环境的位置 |
| --- | --- | --- |
| 桌面版 | 安装后双击 ShapeMove | 用户当前电脑 |
| Web 版 | 启动 ShapeMove 服务，浏览器访问 | 部署该服务的机器 |

客户端不提供服务器连接、远程工作区选择、跨机器同步或远程 GPU 调度。Web 用户访问的就是部署机器上的工作区。

两种形式都保留已有的模型 API 和直接推理能力：桌面版使用本机配置的模型环境，Web 版使用部署机器配置的模型环境。调用第三方模型 API 不改变项目的存放位置。

## 2. 最小架构

```text
同一套前端 + Python 业务核心 + 模型引擎插件
    ├─ 桌面启动：Tauri → 启动随包 Python 服务 → 本机工作区
    └─ Web 启动：命令行 / 容器 → Python 服务 → 部署机器工作区
```

桌面版沿用当前页面与 HTTP API。Tauri 启动本机 Python sidecar，由 sidecar 提供页面、API 和媒体，窗口打开其 loopback 地址。Web 版继续由浏览器访问服务地址。

Rust 只负责窗口、后端生命周期、系统目录及文件选择等桌面功能；故事、素材、Agent、审批、任务、剪辑和推理调度继续留在 Python。不因打包重写前端或业务后端，也不要求首版迁移 HTTP 框架。

## 3. 桌面包的内容

默认安装包包含：

- Tauri 客户端。
- 打包后的轻量 Python 业务服务及前端资源。
- FFmpeg / ffprobe 和相应许可证说明。

模型权重、PyTorch、CUDA 和推理环境不装入默认包。第一版支持选择已有环境，继续使用现有引擎配置；自动安装模型可后续单独做。

优先用 PyInstaller onedir 打包服务，在各操作系统原生构建，再由 Tauri 打包分发。内置插件显式收录，独立推理 Python 需要的小型 worker 代码作为稳定资源提供。处理冻结环境对外部 Python/FFmpeg 动态库搜索路径的影响。

| 平台 | 首版产物 | 验收范围 |
| --- | --- | --- |
| Linux x86_64 | AppImage、deb | 编辑、视频音频播放、导出及已有 H3 环境 |
| Windows x64 | NSIS exe | 编辑、播放、导出；本机推理按引擎逐项验证 |
| macOS Apple Silicon | DMG | 编辑、播放、导出；本机推理按引擎和硬件能力验证 |

macOS Intel、Linux ARM64 后续按需求补包。客户端跨平台与模型跨平台分开验收；当前 H3 NVFP4 只在已有 Linux NVIDIA 环境真实验证，不承诺其在 Apple GPU 上可用。

## 4. 本次必须做的适配

| 当前实现 | 改造 |
| --- | --- |
| `fcntl` 服务锁与推理锁 | 封装跨平台锁，避免 Windows 导入失败 |
| `/proc` 识别进程、`killpg` 停止任务 | 统一进程管理接口，分别实现 POSIX 与 Windows 的身份检查、子进程树终止和恢复 |
| `sys.executable` 启动源码脚本 | 提供适合冻结包的 helper 或子命令，外部模型继续使用独立 Python |
| FFmpeg 从 PATH 查找 | 统一定位随包程序和 Web 部署时配置的程序 |
| 默认向源码附近写数据 | 桌面使用系统用户数据目录；Web 使用 `--data-dir` 或持久卷 |
| localStorage 偏好随本地端口变化 | 将桌面语言和布局保存到稳定应用存储，Web 保留浏览器保存方式 |

不在本次强制引入多工作区管理、项目同步格式、对象存储、PostgreSQL 或分布式队列。

### 启动和退出

同一数据目录通过服务锁避免重复启动，Python 仅监听 loopback，确认就绪后显示页面；本地访问使用受控会话，避免其他网页操作本机服务。页面只取得必要的 Tauri 权限。退出时存在任务则提供明确提示，有序停止托管进程并保留完成结果。首版不做关闭后继续后台生成。

本地服务端口可以由系统分配，但语言和布局不能依赖该端口持久化。检查服务版本与实例身份，避免窗口误连到已有的其他进程。

### 视频播放

Tauri 使用系统 WebView。Windows、macOS、Linux 分别验收 H.264/AAC、音频、Range 拖动、文件导入、下载和元素拖拽。Linux AppImage 需要考虑 GStreamer 媒体依赖；Chrome 中能播放不能替代系统 WebView 验收。

## 5. Web 版保持独立部署

保留当前命令行部署方式，并提供 Dockerfile / Compose 示例：

```text
浏览器 → ShapeMove 服务 → 部署机器上的 SQLite、素材、模型和 FFmpeg
```

- 持久化数据目录，现有项目和任务结构继续使用。
- 初期保持一个服务实例和一个受控任务执行器，不直接增加多个 Web worker。
- CPU 镜像支持 API 模型和剪辑；已有 GPU 推理环境优先按宿主机方式复用，GPU 镜像后续按依赖单独构建。
- 私有机器或受控局域网可沿用目前访问形式。公网部署说明提供 HTTPS 反代和访问认证配置；来源校验集中适配反代后的外部 URL，上传入口一并处理。
- 首版不增加账号组织体系、多租户和多人实时协作；用户访问同一个部署机器工作区。

## 6. 实施顺序

1. **先做 Linux 桌面验证**：Tauri 窗口、Python sidecar、视频播放、导入导出和已有 H3 任务。确认包装路线成立。
2. **补跨平台适配并打 Windows/macOS 包**：锁、进程、路径、冻结脚本、媒体依赖，逐个平台验收。
3. **整理 Web 部署与发布**：保留原启动入口，增加容器示例、持久卷、反代说明、三端 CI 产物和签名流程。

先交付可安装的测试版，再补正式代码签名、公证与自动更新。自动更新不是第一版阻塞项。工作量以第一步 POC 结果重新估算，不再按远程客户端和多用户服务器架构排期。

验收标准：桌面用户无需手动启动 Python 服务即可进入本机工作区；Web 用户直接使用部署机器工作区；两种启动方式共用业务代码；安装、播放、导出、取消与重启有平台记录；保留已有中英文和布局持久化。

## 7. 官方调研依据

- [Tauri sidecar](https://v2.tauri.app/develop/sidecar/)：附带并启动外部业务进程。
- [Tauri 平台依赖](https://v2.tauri.app/start/prerequisites/)与 [WebView 差异](https://v2.tauri.app/reference/webview-versions/)：三个系统分别构建和测试。
- [Linux AppImage 媒体依赖](https://v2.tauri.app/distribute/appimage/)：glibc 基线、GStreamer 与 `bundleMediaFramework`。
- [Tauri 权限模型](https://v2.tauri.app/security/capabilities/)与 [localhost 风险说明](https://v2.tauri.app/plugin/localhost/)：约束本机服务与桌面权限。
- [PyInstaller 打包](https://pyinstaller.org/en/stable/operating-mode.html)与 [外部进程问题](https://pyinstaller.org/en/stable/common-issues-and-pitfalls.html)：原生构建、资源和环境适配。
- [macOS 签名公证](https://v2.tauri.app/distribute/sign/macos/)、[Windows 安装包](https://v2.tauri.app/distribute/windows-installer/)、[更新插件](https://v2.tauri.app/plugin/updater/)：正式分发阶段使用。
- [FFmpeg 许可](https://ffmpeg.org/legal.html)：当前使用 libx264，按真实构建记录许可与源码获取方式；模型栈与权重另按上游许可处理。
