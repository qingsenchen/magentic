# 桌面与 Web 架构

桌面版与 Web 版共用前端、Python API、项目存储和模型插件。运行区别如下：

| | 桌面 | Web |
| --- | --- | --- |
| 入口 | Tauri 窗口 | 浏览器 |
| 后端 | 窗口启动的 Python 可执行文件 | 命令行或容器中的 Python 服务 |
| 工作区 | 当前电脑的用户数据目录 | 部署机器的 `--data-dir` |
| 生命周期 | 退出应用时停止任务 | 由服务进程管理，关闭浏览器不影响任务 |

```text
Tauri → 随包 Python 服务 → 本机工作区
浏览器 → Python 服务 → 部署机器工作区
```

## 代码分工

- `desktop/src-tauri/src/main.rs`：窗口、服务启动、私有会话和退出确认。
- `studio/entrypoint.py`：冻结包入口及内部 helper 子命令。
- `studio/desktop.py`：桌面会话校验与偏好文件。
- `studio/platform_support.py`：文件锁、进程身份检查和子进程终止。
- `studio/runtime_paths.py`：资源与 FFmpeg 路径。
- `packaging/backend.spec`：PyInstaller 服务打包。
- `deploy/`：独立 Web 部署配置。

业务逻辑保留在 Python。Rust 不实现故事、素材、任务或模型推理。

## 本机服务

Tauri 启动后端，监听 `127.0.0.1` 的随机端口。后端通过私有 stdout 管道返回端口、协议版本和会话；宿主向 WebView 安装 HttpOnly Cookie 后打开工作区。页面不获得 shell 或文件系统 IPC 权限。

宿主保持后端 stdin 打开。管道关闭表示宿主退出，后端停止受管理子进程并关闭服务。应用退出前检查任务状态，有任务时提示确认。同一工作区由文件锁保护，不能同时由两个服务打开。

语言、布局和当前项目保存到应用数据目录中的 `desktop-preferences.json`，避免随机端口改变浏览器存储来源后丢失偏好。Web 版使用浏览器 localStorage。

## 打包

各平台原生构建：PyInstaller onedir 打包 Python 服务，再交给 Tauri 生成安装包。包中包含前端、内置插件、独立 worker 所需源码，以及配置提供的 FFmpeg / ffprobe。权重、PyTorch、CUDA 和模型环境单独安装。

外部模型进程使用清理后的动态库环境，避免继承 PyInstaller 的库搜索路径。FFmpeg 的实际版本与配置记录在构建清单中，分发需遵守对应许可证。

Tauri 使用系统 WebView。Linux 播放 H.264/AAC 需要 GStreamer 解码插件；FFmpeg 导出与 WebView 播放需要分别测试。Windows/macOS 的包构建成功也不能替代播放、文件导入和退出测试。

构建命令、平台验证状态和部署示例见 [使用说明](desktop.zh-CN.md)。

## 参考

- [Tauri sidecar](https://v2.tauri.app/develop/sidecar/)、[平台依赖](https://v2.tauri.app/start/prerequisites/)、[WebView](https://v2.tauri.app/reference/webview-versions/)
- [Tauri 权限](https://v2.tauri.app/security/capabilities/)、[AppImage](https://v2.tauri.app/distribute/appimage/)
- [PyInstaller](https://pyinstaller.org/en/stable/operating-mode.html)、[外部进程环境](https://pyinstaller.org/en/stable/common-issues-and-pitfalls.html)
- [FFmpeg 许可](https://ffmpeg.org/legal.html)
