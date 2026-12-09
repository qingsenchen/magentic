# Agent 模型配置

「设置 → 供应商管理」只保存名称、供应商类型、Base URL、API Key 和启用状态。新增与编辑使用弹窗，复制不包含密钥。修改连接不会覆盖文本模型配置。

「设置 → 模型分工 → 文本模型配置」单独管理文本模型别名、实际 ID、输出 token 与推理标记；主对话与专业角色绑定单独保存。文本请求使用现有的 OpenAI Chat Completions 适配。图像与视频模型必须具有对应供应商的明确适配，不能通过填写一个模型名来声明支持。卡片与任务提交共用 [适配注册表](model-adapters.md)。模型页不再填写密钥，模型通过供应商 ID 解析连接。

已有文本配置自动迁移到独立表，别名与角色选择保留。已有 H3 视频连接首次启动时登记为 Moark Video 供应商，排队任务继续使用提交时的连接快照。

新建对话供应商默认选择 [DeepSeek](https://api.deepseek.com)，预填官方兼容地址 `https://api.deepseek.com/v1`，以及 `deepseek-flash`、`deepseek-v4-pro`。填写自己的密钥，勾选「设为主对话模型」并保存；也可在「主对话模型」中单独选择。型号与账户权限通过「获取模型列表」确认。模型需支持工具调用；项目不内置密钥。已有供应商和角色绑定保留；显式保存 API 主对话模型时取消本机文本绑定，以使用新选择的 API。见 [图标来源与排序说明](provider-icons.md)。

参考 auto-coder 中供应商预设、模型别名、实际模型名和 `api_key_path` 分离的设计，独立实现 `studio/model_config.py`。不依赖 auto-coder 包，不读取其已有配置或密钥。

数据结构分为供应商（协议、Base URL、启用状态、密钥引用）、模型（别名、实际名称、推理标记、输出 token 上限）和 Agent 绑定（默认模型、导演 / 编剧 / 分镜师 / 美术 / 剪辑师 / 声音设计师）。推理标记和 token 上限作为后续 Agent 调用配置保存；连接测试使用通用 Chat Completions 请求，不包含厂商专用推理参数。

| 方法 | 接口 | 作用 |
| --- | --- | --- |
| GET | `/api/model-providers` | 获取脱敏配置、预设及角色绑定 |
| POST | `/api/model-providers` | 新建供应商 |
| PUT | `/api/model-providers/<id>` | 更新，携带上次读取的 `updated` 值 |
| DELETE | `/api/model-providers/<id>` | 删除，JSON body `{}` |
| POST | `/api/model-providers/<id>/models` | 获取远程模型列表 |
| POST | `/api/model-providers/<id>/test` | 测试 `{model_alias}` |
| PUT | `/api/provider-models/<id>` | 独立保存文本模型列表及 `updated` |
| PUT | `/api/agent-models` | 保存 `{default,roles}` |

供应商请求结构：`{name,preset,base_url,enabled,models,api_key?,clear_api_key?,updated?}`。模型为 `{kind,alias,model_name,is_reasoning,max_output_tokens}（kind 为 text 或 image）`，选择引用为 `{provider_id,model_alias}` 或 null。新建后的 API 响应和之后的 GET 都不返回密钥。

使用默认 TLS 验证；接口请求不跟随重定向，防止 Authorization 被转发到其他地址。不将上游错误响应原文回显给页面，避免服务响应中泄露密钥。测试是显式的小额真实调用；本项目自动化验证使用本地模拟兼容服务。

右侧 Agent 执行层现已通过 models 插件解析角色绑定并调用模型，通过 sessions 插件保存历史、工具事件和执行状态。模型必须支持 `tools` / `tool_calls` 的 Chat Completions 协议。参见 [Harness 架构](harness.md)。


对话统一从导演（配置键 `planner`）进入，忽略请求中的旧 `role` 选择。LLM 通过 `handoff_agent` 选择专业智能体与风格顾问，交接后重新解析该专业的模型绑定。未设置专业模型时使用默认模型；已选本机文本模型时所有智能体共用它。风格顾问为结构化提示词，不额外加载风格权重。详见 [创作智能体](creative-team.md)。
