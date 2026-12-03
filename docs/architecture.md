# 架构与 API

```mermaid
flowchart LR
    UI[浏览器工作台] --> HTTP[Python HTTP API]
    HTTP --> DB[(SQLite 项目与队列)]
    DB --> Worker[串行 worker]
    Worker --> Provider[demo / command 适配器]
    Provider --> Model[本机生成后端]
    Worker --> FFmpeg[FFmpeg 裁切与整片导出]
    Model --> Media[本机素材目录]
    FFmpeg --> Media
    Media --> UI
```

- `studio/server.py`：HTTP 路由、输入校验、乐观版本控制、持久化队列、任务接管、媒体 Range 读取。
- `studio/local_runtime.py` / `local_worker.py`：管理员清单、默认绑定、私有 JSON IPC、进程组、资源锁、停止及重启恢复。
- `studio/local_engines/`：GGUF、Diffusers 图片、H3 / Wan 视频与 IndexTTS 的固定注册适配器；只在 worker 内导入大型推理依赖。详见 [本机推理](local-runtime.md)。
- `studio/providers.py`：生成后端命令适配。
- `studio/usage.py`：逐请求用量台账、token 与缓存计数归一化、媒体时长和统计查询，见 [调用统计](usage.md)。
- `studio/demo.py`：演示模式媒体。
- `studio/audio.py` / `studio/speech_worker.py`：对白校验、参考音色、波形、IndexTTS 2.5 独立推理进程。
- `studio/render.py`：归一化分辨率与帧率、裁切、音轨静音或补齐、拼接，以及对白延迟 / 增益 / 混音。
- `studio/static/`：原生 HTML / CSS / JavaScript 工作台，无构建步骤。

SQLite 中每个项目保存故事镜头、Markdown 文稿、独立剪辑顺序及 revision，见 [工作区架构](workspaces.md)；写入需要匹配版本，避免网页覆盖刚生成的结果。生成中镜头锁定生成参数，其他镜头仍可编辑；候选采用通过单独事务更新引用，生成完成不会覆盖已采用版本。导出在提交时保存媒体与裁切快照，之后编辑时间线不会改变已提交导出的内容。

## 模型运行方式

模型后端分为远程 API 与本机部署模型，文本、图片、视频、语音按能力独立选后端，共用统一素材、候选和剪辑数据。上图展示当前本地媒体生成链路；内置远程媒体适配器尚未实现。具体设计及当前支持矩阵见 [两种工作方式](backend-modes.md)。

## 接口

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/local-models` | 注册模型、绑定和运行记录 |
| POST | `/api/local-models/bind` | 选择 `{kind,model_id}`，null 恢复已有后端 |
| POST | `/api/local-models/check` | 检查指定 model_id 的依赖入口 |
| GET | `/api/local-models/runs/<id>/log` | 本机进程日志 |
| POST | `/api/local-models/runs/<id>/stop` | 停止受管理进程组 |
| POST | `/api/projects/<id>/images/generate` | 本机图片入队 `{revision,prompt,seed,steps,scene_id?}` |
| GET | `/api/health` | 存活与后端类型 |
| GET | `/api/usage` | 调用汇总、供应商与模型分组、筛选分页明细 |
| GET | `/api/state?project=<id>` | 项目、镜头、队列 |
| POST | `/api/projects` | 新建项目，JSON `{name}` |
| PUT | `/api/projects/<id>` | 保存 `{name,revision,scenes,story,timeline_order}` |
| POST | `/api/projects/<id>/generate` | 入队 `{scene_ids:[...]}` |
| POST | `/api/projects/<id>/scenes/<scene>/adopt` | 采用候选 `{media_id,revision}` |
| POST | `/api/projects/<id>/export` | 快照并导出 `{}` |
| POST | `/api/projects/<id>/upload` | 原始视频流，见下文 |
| POST | `/api/jobs/<id>/cancel` | 只移除 queued 任务 |
| GET | `/api/jobs/<id>/log` | 读取日志末尾 |
| GET | `/media/<id>` | 原始视频，支持 Range |
| GET | `/media/<id>/thumb` | 缩略图 |

写接口通常使用 `application/json`。上传例外：`application/octet-stream`、`X-Project-Revision`、`X-File-Name`（文件名用 encodeURIComponent 编码）。上传结束时再次校验 revision，冲突返回 409，已转换文件会清理。

## 运行限制

单进程线程 HTTP 服务适合本机单人环境，不具备生产公网部署所需的鉴权与隔离。队列同一时刻只执行一个任务，包括导出；生成脚本可使用自己的持久化任务管理。未来拆分 API 和 worker 时应引入任务租约、心跳与可恢复的后端任务 ID，替换当前 Linux PID 接管。


Agent 侧通过 `studio/harness` 组合 `studio/plugins` 中的九个内置插件，HTTP 只依赖 `agent_loop` 和 `sessions` 服务；详见 [Harness 架构](harness.md)。项目写入校验已提取为 `update_project`，界面 API 和 Agent 视频工具复用这一入口。候选列表与采用由独立的 `candidates` 模块提供，界面和 Agent 共用采用事务，见 [候选版本](candidates.md)。
