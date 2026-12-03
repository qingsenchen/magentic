# 贡献指南

先按 README 启动 demo 模式。提交前执行 `./scripts/check.sh`。涉及页面交互的修改请验证桌面和手机宽度；涉及媒体的修改请使用 FFmpeg 测试素材检查时长与音轨。

不要提交模型权重、数据库、生成视频、日志或个人路径配置。新增 provider 应通过服务端配置，禁止让客户端指定 shell 命令。修改持久化字段时兼顾旧项目默认值，描述必要的数据迁移。

Issue 请附版本、系统、FFmpeg 版本、复现步骤和脱敏错误日志。PR 应说明用户可见行为、验证结果及已知限制。当前项目使用 MIT 许可证，贡献按同一许可证提供。

## 可读性与扩展约定

新增功能应按职责建立模块，尽量保持“界面交互 → 应用接口 → 领域校验/任务队列”的边界。命名表达用途，避免将多个分支、赋值和异步步骤压缩在一行；注释说明约束、取舍与生命周期。公共接口补充参数与返回约定，错误应能定位到具体操作。

- Agent 能力通过 `studio/plugins/` 的 `setup(ctx)` 注册，声明 `REQUIRES`，通过 `ctx.require/provide` 使用服务，并使用 `ctx.defer` 清理扩展注册。不要在执行循环里增加具体领域分支。
- UI与Agent复用相同的校验、版本控制和队列入口。新增持久化字段提供默认值，兼容已有数据库。
- 前端新功能拆成可说明职责的模块，显式声明读写接口。当前使用原生脚本和有序加载，无打包步骤；历史编辑器仍有全局状态，新模块应通过桥接接口访问。
- 引用类型使用前后端注册表扩展，见 [元素引用开发说明](docs/references.md)。不要在聊天核心中增加类型判断。
- 面向用户的行为变化、接口和限制应同步README或对应文档。新增高影响行为测试覆盖真实结果、失败路径和已有行为的兼容性。

## 统一检查

先在虚拟环境中执行 `python -m pip install .`，安装进程管理依赖。桌面构建另需 Rust、Node.js、PyInstaller 和对应系统开发库，见 [桌面与 Web](docs/desktop.zh-CN.md)。涉及进程、路径、资源或 helper 的修改还需对打包后的后端运行 `tests/test_desktop.py`，并验证 Tauri 系统 WebView。

```bash
./scripts/check.sh
```

该入口执行Python测试、所有前端JS语法检查、Node契约测试和补丁空白检查。CI使用同一入口；测试只调用本机模拟模型和FFmpeg，不需要模型权重或API密钥。

可选浏览器回归需要Playwright和Chromium，使用临时数据库与模拟模型，不修改当前工作区的数据：

```bash
# 安装在独立目录，避免给应用引入运行时依赖
npm install --prefix /tmp/shapemove-browser playwright
SHAPEMOVE_PLAYWRIGHT=/tmp/shapemove-browser/node_modules/playwright \
  CHROME_PATH=/path/to/chromium \
  node tests/frontend/references.browser.cjs
```

已有Playwright浏览器时可省略 `CHROME_PATH`。测试覆盖分镜/视频/原声/对白/项目拖入、去重与移除、LLM准确操作引用对象、历史记录、时间线排序与收起面板时拖入。

创作工作流与用户确认扩展见 [制作工作流](docs/production.md)。新增消耗型或删除操作应注册具体摘要与事务内执行器，确保用户确认的对象与实际执行相同。完整浏览器回归为 `tests/frontend/production.browser.cjs`。

工作区布局与对话渲染模块见 [工作区布局](docs/chat-ui.md)。浏览器回归 `tests/frontend/workspace-layout.browser.cjs` 覆盖全部分隔线、面板排序与显隐、时间线位置、刷新及服务重启恢复；`tests/frontend/chat-layout.browser.cjs` 覆盖对话缩放、专注模式与移动端。新增面板布局偏好应通过统一状态模块校验和保存，避免另建互相覆盖的 localStorage 字段；纯文本格式化规则变更应同时验证 HTML 转义。

工作区视图、故事与剪辑的边界见 [专业工作区](docs/workspaces.md)。`tests/frontend/workspaces.browser.cjs` 覆盖四个工作区、独立布局、停靠、源预览隔离与故事 / 剪辑独立操作。新增媒体或导出逻辑应通过 `editorial.cut_scenes` 读取实际剪辑，不能直接把全部故事镜头视为成片。
