# 供应商图标与展示顺序

预设与已配置供应商按常见使用程度维护展示顺序：DeepSeek、OpenAI、OpenRouter、硅基流动、火山方舟、Moark、本地兼容服务、自定义兼容接口。同一预设下按显示名称排序。这是产品维护的顺序，不宣称实时市场份额排名；没有排名 API 或遥测请求。

`studio/model_config.py` 中的 `PRESETS` 决定顺序，`DEFAULT_PRESET` 单独决定新建时默认选中的供应商。DeepSeek 是新建对话供应商的默认选项，排序不会改变用户已有模型绑定。

图标通过本地 `studio/static/provider-icons.svg` SVG sprite 提供，运行时没有外部图标请求。DeepSeek、OpenAI、OpenRouter、硅基流动、火山方舟标识来自 [Lobe Icons](https://github.com/lobehub/lobe-icons)，分别使用 `deepseek`、`openrouter`、`siliconcloud`、`volcengine`，遵循其 [MIT 许可证](licenses/lobe-icons-MIT.txt)。Moark 图标取自 [官方标识](https://ai-assets.moark.com/docs/img/logo/logo-moark-full.svg) 的图形部分，适配为单色；本地和自定义图标由本项目绘制。

各品牌标识用于识别对应供应商，不表示合作、认可或背书，商标权归各自所有者。magentic 的 MIT 许可证不授予品牌商标使用权。

OpenAI 使用项目绘制的几何占位图标，非官方商标图形。
