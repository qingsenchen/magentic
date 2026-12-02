# 贡献指南

先按 README 启动 demo 模式。提交前执行 `python3 -m unittest discover -s tests -v` 与 `node --check studio/static/app.js`。涉及页面交互的修改请验证桌面和手机宽度；涉及媒体的修改请使用 FFmpeg 测试素材检查时长与音轨。

不要提交模型权重、数据库、生成视频、日志或个人路径配置。新增 provider 应通过服务端配置，禁止让客户端指定 shell 命令。修改持久化字段时兼顾旧项目默认值，描述必要的数据迁移。

Issue 请附版本、系统、FFmpeg 版本、复现步骤和脱敏错误日志。PR 应说明用户可见行为、验证结果及已知限制。当前项目使用 MIT 许可证，贡献按同一许可证提供。
