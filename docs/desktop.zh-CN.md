# 桌面与 Web 使用说明

magentic 有两个启动入口，使用相同的前端和 Python 核心。

| 形式 | 工作区存放位置 | 服务生命周期 |
| --- | --- | --- |
| Tauri 2 桌面应用 | 当前电脑的用户数据目录 | 打开窗口自动启动，退出窗口停止本机任务 |
| Web 服务 | 部署机器的 `--data-dir` | 由命令行、容器或系统服务管理，关闭浏览器不停止任务 |

桌面窗口固定打开自己启动的 loopback 服务，不提供连接服务器或同步工作区的配置。API 模型和本机直接推理均沿用现有配置；本机推理始终发生在工作区所在机器。模型权重、CUDA、PyTorch 和推理环境由用户另行安装。

## 从源码运行 Web

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install .
# 安装系统 FFmpeg 后启动
python -m studio.server --provider demo --host 127.0.0.1 --port 8189 --data-dir ./data
```

Windows 使用 `.venv\Scripts\Activate.ps1`，直接运行上述 Python 命令。现有 Linux H3 部署继续通过 `--provider local --local-models /绝对路径/local-models.json` 使用独立推理环境，见 [本机推理](local-runtime.md)。demo 是合成测试视频，不代表模型输出。

## 构建桌面版

每个平台必须在对应系统上构建；不从 Linux 交叉打包 Windows/macOS。

共同依赖：Python 3.10+（发布 CI 使用 3.12）、Node.js 22、最新 stable Rust、FFmpeg / ffprobe。Windows 另需 MSVC C++ 工具链和 WebView2；macOS 需 Xcode Command Line Tools；Linux Ubuntu/Debian 需：

```bash
sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev patchelf ffmpeg gstreamer1.0-libav gstreamer1.0-plugins-good
```

在仓库根目录执行（建议使用独立虚拟环境）：

```bash
python -m pip install . pyinstaller
npm ci --prefix desktop
# 本机开发可使用 PATH 中的 FFmpeg
python scripts/build-desktop-backend.py
cd desktop
npm run dev
```

调试时也可设置 `MAGENTIC_DESKTOP_PYTHON` 为虚拟环境 Python 的绝对路径，直接运行源码后端；仅 debug 构建识别它。发布包始终使用随包可执行文件。

### macOS 本机启动

先运行 Web 版，再按需构建桌面版：

```bash
brew install python@3.13 ffmpeg@6
python3.13 -m venv .venv-desktop
.venv-desktop/bin/python -m pip install -e . pyinstaller
export MAGENTIC_FFMPEG_DIR="$(brew --prefix ffmpeg@6)/bin"
.venv-desktop/bin/python -m studio.server --provider demo --port 8189
```

打开 http://127.0.0.1:8189。在另一个终端、仓库根目录构建原生应用：

```bash
export MAGENTIC_FFMPEG_DIR="$(brew --prefix ffmpeg@6)/bin"
.venv-desktop/bin/python scripts/build-desktop-backend.py --require-ffmpeg
npm ci --prefix desktop
npm run build --prefix desktop -- --bundles app,dmg
open "desktop/src-tauri/target/release/bundle/macos/Omni Studio.app"
```

`.app` 内置 Python、FFmpeg 与其动态库，从 Finder 打开时无需激活虚拟环境或配置终端 PATH。也可使用其他支持 libx264/AAC 的 FFmpeg 版本。打包脚本会预先检查 FFmpeg/ffprobe 能否运行，避免将缺失 Homebrew 动态库的程序打入安装包。桌面版和上述 Web 版使用各自的数据目录。

`npm run build` 在 macOS 上为打包工具设置系统支持的 UTF-8 locale，兼容继承了 `C.UTF-8` 的终端。非交互构建自动使用 Tauri CI 模式，跳过需要 Finder 自动化权限的安装盘图标排版。

分发构建需提供已审查许可的 FFmpeg / ffprobe 目录：

```bash
export MAGENTIC_FFMPEG_DIR=/absolute/path/to/ffmpeg-bin
python scripts/build-desktop-backend.py --require-ffmpeg
cd desktop
npm run build -- --bundles deb             # Linux
# npm run build -- --bundles appimage       # Linux，需要 GStreamer 媒体插件
# npm run build -- --bundles nsis           # Windows
# npm run build -- --bundles dmg            # macOS Apple Silicon
```

PowerShell 使用 `$env:MAGENTIC_FFMPEG_DIR = 'C:\path\to\bin'`。产物位于 `desktop/src-tauri/target/release/bundle/`。工作流 `.github/workflows/desktop.yml` 提供 Linux x86_64、Windows x64、macOS ARM64 原生构建及冻结后端测试，可手动触发或推送 `desktop-v*` 标签触发。当前未配置代码签名、公证和自动更新，产物属于测试版。

`resources/backend/build-manifest.json` 记录实际 Python、依赖和 FFmpeg 配置。FFmpeg 的 libx264 构建通常包含 GPL 组件；分发者需按实际构建审查许可、完整依赖和对应源码要求，`THIRD-PARTY.txt` 仅提供索引。项目 MIT 许可不覆盖模型或第三方媒体程序。

## 桌面数据与退出

macOS 使用与顶部工具栏合并的标题栏，保留系统原生关闭、最小化和全屏按钮。工具栏空白处可拖动窗口、双击缩放，项目选择和菜单仍可正常操作。Web 版不预留窗口按钮空间。拖动权限仅授予主窗口本次启动的私有 loopback 地址。

Windows 和 Linux 使用无系统标题栏窗口，在同一工具栏右侧提供最小化、最大化／还原和关闭按钮。按钮调用系统窗口操作，关闭仍经过任务确认和后台清理；工具栏空白处支持拖动与双击缩放，窗口边缘缩放交由 Tauri 处理。按钮标签随界面语言切换。所需窗口权限仅授予本次启动的私有 loopback 地址，不开放 shell 或文件权限。本次 Windows/Linux 标题栏改动仅完成编码，尚未构建或进行平台验证。

默认使用 Tauri `app_local_data_dir`：

- Linux：`${XDG_DATA_HOME:-~/.local/share}/io.magentic.desktop`
- Windows：`%LOCALAPPDATA%\io.magentic.desktop`
- macOS：`~/Library/Application Support/io.magentic.desktop`

需要复用已有安装时，启动前设置 `MAGENTIC_DESKTOP_DATA_DIR` 为绝对路径。同一数据目录不能同时由 Web 和桌面进程打开。客户端不自动迁移 Web 数据；现有数据库素材路径是绝对路径，不应直接复制到其他机器。

项目、素材、任务及模型配置保存在此目录；`desktop-backend.log` 是启动诊断日志。语言、布局和当前项目单独保存在 `desktop-preferences.json`，即使启动端口变化也会恢复。该偏好文件不收集模型密钥或输入草稿。模型清单可放在该目录的 `local-models.json`，也可通过 `STORY_LOCAL_MODELS` 指定。

桌面后端仅监听 127.0.0.1 的随机端口，以私有 HttpOnly Cookie 校验访问。退出时若有生成或 AI 任务，会提示确认；确认后停止受管理的子进程，已完成素材保留。宿主进程意外退出也会通过私有管道 EOF 触发后端清理。Web 服务收到 SIGTERM 会停止任务并有序退出；强制杀死或系统掉电仍需下次启动恢复检查。

关闭窗口与系统退出命令使用同一个退出流程；任务确认对话框附在主窗口上。确认退出后窗口立即隐藏，子进程清理在后台完成，避免阻塞窗口事件循环。

## 容器与服务器

```bash
docker compose -f deploy/compose.yaml up -d --build
# 默认仅本机访问 http://127.0.0.1:8189
# 可信局域网：MAGENTIC_BIND=0.0.0.0 docker compose -f deploy/compose.yaml up -d
```

命名卷 `magentic-data` 保存工作区；备份时停止容器并保存整个卷。CPU 镜像包含 FFmpeg 和应用，不包含 GPU 模型栈，适合 API 模型、demo 与剪辑。已有 H3/IndexTTS 环境优先使用宿主机源码部署。

反向代理必须将页面、API、上传和媒体转发到同一 origin。配置 `STORY_PUBLIC_ORIGIN=https://video.example.com`，并在代理层设置 HTTPS、认证和上传限制。例如在现有 Caddy 配置中：

```caddy
video.example.com {
    basic_auth {
        editor <由 caddy hash-password 生成的密码哈希>
    }
    reverse_proxy 127.0.0.1:8189
}
```

当前服务为共享单人工作区，无用户隔离；代理认证用于限制访问，不会变成多租户系统。`--public-origin` 只配置来源校验，不提供认证。

## 测试与平台支持

Linux x86_64 已检查原生窗口、冻结后端、测试视频播放和导出。Windows 与 AppImage 已配置构建，尚未完成平台验证；容器配置尚未经过实际构建。当前未配置分发签名与公证。

macOS 15.1 / Apple Silicon 已验证冻结后端，以及 WKWebView 中的 H.264 播放、跳转、字幕 Blob 下载、MP4/ZIP 下载和视频导入。尚未验证 Intel Mac 或较旧系统。

![Linux 桌面窗口](screenshots/desktop-linux.png)

```bash
./scripts/check.sh
MAGENTIC_BACKEND="$PWD/desktop/src-tauri/resources/backend/magentic-backend" \
  python -m unittest discover -s tests -p test_desktop.py -v
cd desktop && npm run check
```

冻结后端测试覆盖认证、来源校验、偏好保存、重启、父进程退出、真实 FFmpeg 视频生成及 MP4 导出。系统 WebView 的 H.264/AAC、媒体拖动、导入和下载仍需逐平台验收；Linux 必须安装相应 GStreamer 解码插件，FFmpeg 能导出不代表 WebView 能播放。Windows/macOS CI 配置不等于真机播放验收。H3 NVFP4 继续以已有 Linux NVIDIA 环境为支持基线。

原生 WebView 回归可使用 debug 构建（运行时会显示窗口，并向“下载”目录保存字幕、视频和项目 ZIP）：

```bash
cargo build --manifest-path desktop/src-tauri/Cargo.toml
MAGENTIC_DESKTOP_DATA_DIR="$(mktemp -d)/workspace" \
MAGENTIC_DESKTOP_SMOKE_RESULT=/tmp/magentic-webview-result.txt \
  desktop/src-tauri/target/debug/magentic-desktop
cat /tmp/magentic-webview-result.txt
```

该检查覆盖真实 H.264 播放、跳转、字幕 Blob 下载、MP4/ZIP 下载和视频导入，完成后自动退出。发布构建不启用此测试入口。
