# 模型适配 / Model adapters

供应商只保存连接。生成能力由代码中的「供应商类型 + 模型」适配器提供，不能根据模型名、URL 或远程模型列表推断。相同的 H3 在两个供应商上需要各自实现提交参数、鉴权、任务查询、状态解析与结果下载。

Provider connections contain the vendor, URL and credential reference. An explicit vendor/model contract defines generation capabilities. Matching names or remote model listings do not grant support. A model offered by two vendors requires two tested contracts.

| 供应商 | 模型 | 适配 |
| --- | --- | --- |
| Moark | MiniMax-H3 | 异步音视频提交、任务轮询、恢复、原声下载 |
| Moark | z-image-turbo | JSON 文生图 |
| Moark | Qwen-Image-Edit | multipart 整图编辑 |
| Moark | qwen-image-layered | multipart 分层与多结果保存 |
| OpenAI | gpt-image-1 | 文生图、编辑与蒙版重绘 |

这些适配已通过本地模拟接口验证请求、结果和恢复逻辑；不代表当前账户已获得对应模型权限。保存供应商不会发送付费请求。本机模型由 `studio/local_engines` 的已登记引擎管理，不经过第三方服务。

Contracts are tested against local fixtures, not paid account access. Local inference uses registered local engines and never falls back to a paid API.

- `studio/model_adapters.py`：不可变注册表，明确供应商、真实模型 ID、能力、操作、路径和请求格式。没有泛化的媒体接口回退。
- `studio/api_models.py`：将供应商实例绑定到适配器，生成卡片和选择 ID；独立保存生成参数。
- `studio/model_config.py`：供应商连接与凭据；文本模型单独存入 `provider_text_models`。文本模型继续使用 Chat Completions 协议适配，可以手动配置模型 ID。
- `studio/video_api.py`：当前 Moark H3 异步执行契约。
- `studio/image_editor.py`：校验选定的图片适配器，再按明确契约提交与保存结果。

`api:<provider_id>:<adapter_id>` 唯一标识一个远程模型实例。卡片、下拉选项和后端校验使用同一数据源；伪造另一供应商的适配器 ID 会被拒绝。禁用或删除供应商后不能提交新任务。

Each remote model instance has a provider ID and adapter ID. Cards and execution share the registry; forged cross-vendor combinations are rejected. Disabling or deleting a connection prevents new submissions.

生成任务冻结供应商 ID、适配器 ID、地址、凭据引用与参数。后续编辑供应商只影响新任务。仍被排队或运行任务引用的旧密钥保留；界面与公共状态不返回密钥、凭据路径或签名下载地址。

Jobs freeze the connection, adapter and options. Later edits apply to new jobs. Queued and running jobs retain referenced credentials; public responses omit secrets and signed output URLs.

扩展新模型时：先实现并测试请求、响应、错误与恢复契约，再注册明确的供应商模型组合。视频适配需要接入执行分发；图片适配需要实现相应 transport。增加注册项不能代替协议实现。测试须使用本地模拟服务覆盖路径、请求字段、状态和结果，禁止将「支持 OpenAI」当作所有媒体接口兼容的依据。
