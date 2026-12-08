# Moark 图像 API

打开「模型」，在 z-image-turbo、qwen-image-edit 或 qwen-image-layered 卡片上点击「配置」，填写 Moark API Key 并保存。三张卡片共用该密钥；留空保留，勾选清除可删除。此配置独立于文本 Agent 和 H3 视频 API。

在图像项目中点击卡片的「使用」，进入图片编辑器的 AI 面板：

| 卡片 | 请求模型 ID | 操作 | 接口 |
| --- | --- | --- | --- |
| z-image-turbo | z-image-turbo | 文生图 | POST /v1/images/generations |
| qwen-image-edit | Qwen-Image-Edit | 整图编辑 | POST /v1/images/edits |
| qwen-image-layered | qwen-image-layered | 图像分层 | POST /v1/images/layers |

Base URL 固定为 `https://api.moark.com/v1`，使用 Bearer 鉴权和 `X-Failover-Enabled: true`。编辑与分层上传当前画布 PNG；文生图只发送提示词。分层不要求提示词，可请求 2～8 层，默认 3 层；平台可能返回不同数量。每张结果均保存到当前项目素材库，保留透明通道，点击「添加全部图层」后加入画布。不会自动覆盖现有画布。

生成前需要在界面确认，按供应商规则计费。保存密钥不发送生成请求。任务已经发送但未收到完整结果时，不自动再次提交；已缓存的完整结果可恢复，不产生新的 API 调用。远程图片下载支持 HTTPS URL 与 Base64，不向结果地址转发 API Key。

接口依据：[官方 OpenAPI](https://moark.com/docs/openapi/v1)、[OpenAPI YAML](https://moark.com/v1/yaml)、[文生图说明](https://moark.com/docs/products/apis/images-vision/text2image)。模型权限、可用性与费用以 Moark 账户为准。
