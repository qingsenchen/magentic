# magentic Harness 插件架构

参考官方 [DeepSeek Harness 架构](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/architecture.md) 的 Everything-is-a-Plugin 设计。借鉴点是服务注入、按顺序装配、插件作用域内的注册与释放、Agent / 工具 / 会话事件的分层。这里是 Python 侧独立实现，未引入 Cordis，也不直接加载官方 TypeScript 插件。当前 API 是 0.1 版，尚无跨进程插件协议。

```mermaid
flowchart TB
    UI[右侧对话 / 项目界面] --> API[HTTP API]
    API --> Facade[Agent Facade]
    Profile[JSON Profile] --> Kernel[插件微内核]
    Kernel --> Session[SQLite 会话插件]
    Kernel --> Model[模型供应商适配插件]
    Kernel --> Prompt[提示词与角色插件]
    Kernel --> Tools[视频工作区工具插件]
    Kernel --> Loop[Agent 循环插件]
    Facade --> Loop
    Loop --> Model
    Loop --> Tools
    Loop --> Session
    Tools --> Workspace[项目校验与持久化 / 视频任务队列]
    Session --> UI
```

## 模块边界

| 模块 | 提供能力 |
| --- | --- |
| `studio/harness/kernel.py` | 服务、工具、提示词、事件、生命周期和组合；不包含模型与视频逻辑 |
| `studio/plugins/sessions.py` | `sessions` 服务；SQLite 对话、工具事件、状态；会话恢复 |
| `studio/plugins/models.py` | `models` 服务；角色选模与兼容 API 请求 |
| `studio/plugins/prompts.py` | 提示词段与 `roles` 服务 |
| `studio/plugins/video.py` | `workspace` 服务、故事与剪辑编辑、生成及导出工具 |
| `studio/plugins/loop.py` | `agent_loop` 服务；多步调用、工具结果回传、请求和工具次数上限 |
| `studio/plugins/style_guide.py` | 可选示例；添加提示词与风格指南工具，无需改循环 |
| `studio/agent.py` | 启动及 HTTP 调用门面，解析服务而非绑定实现 |

Profile 是顺序明确的完整组合。内置默认配置按 sessions → models → video → prompts → loop 装配。`REQUIRES` 校验缺失服务，重复服务或工具注册使启动失败，失败插件注册自动回滚；依赖服务的插件仍存在时不能卸载提供者。`close()` 按反序释放注册和资源。运行期插件组合冻结，避免对话中途工具集合发生变化；当前不支持热插拔和浏览器安装插件。

## 插件接口

```python
NAME = 'my-plugin'
DESCRIPTION = '插件说明'
REQUIRES = ('workspace',)

def setup(ctx):
    workspace = ctx.require('workspace')
    ctx.provide('my-service', object())
    ctx.prompt('my-instructions', '简短的领域指令')
    ctx.tool({
        'type': 'function',
        'function': {
            'name': 'read_summary',
            'description': '读取当前项目摘要。',
            'parameters': {'type': 'object', 'properties': {},
                           'required': [], 'additionalProperties': False},
        },
    }, lambda context: {'name': workspace(context['project_id'])['project']['name']})
    ctx.on('agent/pre-step', lambda event: None)
    ctx.defer(lambda: None)  # 关闭自己持有的连接、文件等
```

`ctx.host` 提供本机应用宿主；内置会话与视频插件使用其数据库、校验器与队列。普通插件优先通过服务接口访问能力。插件是在服务器上执行的可信 Python 代码，具有进程权限，不是沙箱。

JSON Profile 的 `plugins` 数组每项为 `{module, config?, enabled?}`。Python import 路径需要已安装或在 PYTHONPATH 中。完整示例见 `examples/agent-profile.json`。安装新插件后修改 profile 并重启，当前不支持从聊天安装。

## 事件与工具

- `agent/pre-step`：一次模型请求前的 live hook。
- `tools/pre-execute` / `tools/post-execute`：已通过参数验证的工具执行前后 hook；按注册顺序运行，抛错可以阻断执行。
- `session/event`：持久化对话事实，包括状态、助手回复、tool_start、tool_result；由会话插件订阅保存，浏览器轮询读取。

工具必须注册参数 schema 和 handler。内核支持 object、array、string、integer、number、boolean、required、additionalProperties 和 enum 子集，拒绝额外字段和非有限数字。`context` 由宿主注入当前 `project_id` / `run_id`，模型不能通过参数切换项目。业务写入复用界面 `update_project` 的版本和活跃任务检查，生成 / 导出的版本检查与快照在同一事务内完成。不能调用任意 shell 或访问任意本机文件，上传仍通过浏览器文件选择器。

内置工具：读取 / 重命名项目，新增 / 修改 / 复制 / 删除分镜，分镜重排，提交生成，整片导出，查看任务，取消排队，预览分镜。外部插件可增加工具；当前前端对未知工具用名称和通用结果卡片显示。

每轮最多 8 次模型请求、24 个工具调用。请求超时 120 秒，不对变更工具自动重试。历史按完整工具消息组保留，避免孤立的 tool 消息。每个项目同一时间一个活跃对话；重启标记中断，已完成操作保留。当前采用完整回复与事件轮询，无 token 流式显示、自动回滚、恢复执行或用户停止按钮。插件调用出错可能已经产生部分副作用，用户应按执行记录继续操作。

## HTTP 与验证

- `POST /api/projects/<id>/chat`：`{message, role, revision, selected_scene}`，返回 run_id，后台处理。
- `GET /api/projects/<id>/chat`：最近 30 轮及事件、状态，供重连与刷新恢复。
- `GET /api/agent/plugins`：实际加载的插件、服务及工具清单。

测试覆盖插件安装回滚、依赖卸载、参数验证，以及完整模拟模型工具调用、持久化、跨项目拒绝与视频队列。运行 `python3 -m unittest discover -s tests -v`。


对白通过 `studio.plugins.dialogue` 独立插件接入，工具和数据约定见 [对白接入](dialogue.md)。默认组合包含会话、模型、视频、候选版本、对白、制作流程、提示词和循环八个插件。`studio.plugins.candidates` 提供候选查询与采用工具，见 [候选版本](candidates.md)。

视频插件提供 `references` 服务，其他领域插件可注册引用类型并通过 `ctx.defer` 清理。Agent循环在提交前统一解析当前项目的元素ID，引用快照与聊天一同持久化；见 [元素引用](references.md)。

制作流程插件提供可编辑方案、故事与镜头设计指导、操作确认和持久化制作编排，见 [制作工作流](production.md)。

## 素材插件

默认组合增加 `studio.plugins.assets`，在视频插件之后装载。统一管理角色、造型与固定素材版本，提供素材查询、建立及镜头绑定工具，注册 `asset` 拖入引用。完整数据和接口见 [统一素材](assets.md)。


## 创作团队插件

`studio.plugins.creative_team` 注册 `creative_team` 服务和 `handoff_agent` 工具，默认在 prompts 之后、loop 之前加载。执行器在同一个有界会话中切换专业提示词和模型绑定，不递归启动线程。交接不绕过 production 确认策略。角色与风格扩展见 [创作智能体](creative-team.md)。
