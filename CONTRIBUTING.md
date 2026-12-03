# Contributing / 贡献指南

Bug reports and focused pull requests are welcome. Include reproduction steps, your OS, Python and FFmpeg versions, and relevant logs. Remove credentials and private paths before posting.

欢迎提交问题和 Pull Request。报告问题时请附复现步骤、系统、Python 与 FFmpeg 版本，以及脱敏日志。

## 开发环境

按 README 安装 Python、FFmpeg 和 Node.js，在虚拟环境中执行：

```bash
python -m pip install -e .
./scripts/check.sh
```

检查包含 Python 集成测试、JavaScript 语法和 Node 契约测试。测试使用临时数据、模拟模型和 FFmpeg，不需要权重或 API Key。

桌面开发还需 Rust、PyInstaller 和系统开发库，见 [桌面构建](docs/desktop.zh-CN.md)。修改进程管理、打包路径或 helper 时，需要运行冻结后端测试，并检查系统 WebView 中的播放与退出。

## 代码约定

- 项目写入通过公共校验和事务入口执行，界面与 Agent 工具复用同一逻辑。导出使用 `editorial.cut_scenes` 读取剪辑顺序。
- Agent 插件在 `studio/plugins/` 中通过 `setup(ctx)` 注册，声明 `REQUIRES`，通过 `ctx.require/provide` 获取服务，使用 `ctx.defer` 清理。具体能力不放进通用执行循环。
- 前端模块通过现有 bridge 访问工作区。布局偏好使用统一状态模块；新增文案同步更新 `locales.js`。
- 注释说明约束和取舍。公共接口写清参数、返回值和错误条件。
- 持久化字段变更需说明旧数据的处理方式。行为变更同步更新文档，测试覆盖实际结果和失败路径。
- 新增模型调用接入 `studio/usage.py` 的逐请求记录；缺失用量保留为空，错误日志不得保存密钥或远程响应正文，见 [调用统计](docs/usage.md)。

不要提交权重、数据库、生成视频、日志、凭据或个人路径。模型执行路径由管理员配置，网页和 Agent 不能指定任意 shell 命令。

## 浏览器检查

```bash
npm install --prefix /tmp/magentic-browser playwright
MAGENTIC_PLAYWRIGHT=/tmp/magentic-browser/node_modules/playwright \
  CHROME_PATH=/path/to/chromium \
  node tests/frontend/workspaces.browser.cjs
```

使用 Playwright 自带浏览器时可省略 `CHROME_PATH`。按修改范围选择回归脚本：

| 脚本（位于 `tests/frontend/`） | 覆盖范围 |
| --- | --- |
| `workspaces.browser.cjs` | 工作区切换、候选预览、故事与剪辑顺序 |
| `workspace-layout.browser.cjs` | 分隔线、停靠、面板显隐和布局恢复 |
| `chat-layout.browser.cjs` | 对话缩放、专注模式和窄屏布局 |
| `references.browser.cjs` | 拖入引用、去重和操作对象 |
| `production.browser.cjs` | 方案与操作确认、生成和导出 |
| `i18n.browser.cjs` | 语言切换、偏好与表单保留 |
| `conversation.browser.cjs` | 对话入口、@ 智能体、模型配置、调用统计和窄屏 |

页面改动检查桌面和窄屏宽度。媒体改动检查输出时长、音轨和播放；新增消耗资源或删除数据的 Agent 操作应经过现有确认机制。

## 提交

PR 说明问题、变更和验证结果。将格式调整与行为变更分开，避免无关重构。项目使用 MIT 许可证，贡献按同一许可证提供。
