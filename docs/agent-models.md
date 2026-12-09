# Agent 模型配置

左下角「设置 → 供应商管理」提供独立的供应商目录，可按名称、地址或模型 ID 搜索。新增和编辑使用供应商弹窗：预设、显示名称、只读 ID、Base URL、启用状态、密钥、文本与图片模型、模型筛选、获取模型列表和连接测试。底部固定放置删除、复制配置、取消与保存按钮；复制不包含密钥。弹窗内容可滚动，小屏仍可直接保存。未保存的修改在关闭或离开设置时确认，切换语言保留草稿。

「设置 → 模型分工」单独选择主对话模型和各专业智能体模型；供应商和模型分工分别保存。本机模型继续在侧栏「模型」中按卡片管理。当前供应商协议为 OpenAI Chat Completions 兼容，每个供应商保存一份 API Key。图像编辑器的 Moark Images 凭据、视频 H3 凭据继续独立维护；保存对话配置不会替换这些密钥。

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
| PUT | `/api/agent-models` | 保存 `{default,roles}` |

供应商请求结构：`{name,preset,base_url,enabled,models,api_key?,clear_api_key?,updated?}`。模型为 `{kind,alias,model_name,is_reasoning,max_output_tokens}（kind 为 text 或 image）`，选择引用为 `{provider_id,model_alias}` 或 null。新建后的 API 响应和之后的 GET 都不返回密钥。

使用默认 TLS 验证；接口请求不跟随重定向，防止 Authorization 被转发到其他地址。不将上游错误响应原文回显给页面，避免服务响应中泄露密钥。测试是显式的小额真实调用；本项目自动化验证使用本地模拟兼容服务。

右侧 Agent 执行层现已通过 models 插件解析角色绑定并调用模型，通过 sessions 插件保存历史、工具事件和执行状态。模型必须支持 `tools` / `tool_calls` 的 Chat Completions 协议。参见 [Harness 架构](harness.md)。


对话统一从导演（配置键 `planner`）进入，忽略请求中的旧 `role` 选择。LLM 通过 `handoff_agent` 选择专业智能体与风格顾问，交接后重新解析该专业的模型绑定。未设置专业模型时使用默认模型；已选本机文本模型时所有智能体共用它。风格顾问为结构化提示词，不额外加载风格权重。详见 [创作智能体](creative-team.md)。
