# 工作区布局与 AI 创作空间

顶部按创作、生成、剪辑、声音切换工作区，参见 [工作区使用与架构](workspaces.md)。桌面由故事与素材、主工作区、片段设置、AI 对话组成，AI 与属性默认合并为标签组。拖动分镜列表、设置与对话的边界调整宽度，拖动预览与时间线之间的分隔线调整时间线高度。分隔线支持方向键每次调整 24px、Home/End 到边界、双击恢复默认尺寸。AI 默认宽 460px。

顶部「布局」提供以下设置：

- 用左右箭头调整四个面板的顺序，手机按这个顺序上下排列。
- 分别显示或隐藏分镜列表、片段设置、AI 对话、预览、时间线；预览与时间线至少保留一个。
- 把时间线放在预览上方或下方。
- 切换创作、剪辑、专注对话预设，或重置默认布局。

「展开对话」隐藏其他创作面板，将对话居中显示，最大正文宽度约 800px。「返回剪辑」或 Esc 回到分屏；有模态对话框时 Esc 优先交给对话框处理。对白选择通过事件自动显示设置面板。

四个工作区的布局分别保存在 `shapemove-workspaces-v2`，旧版布局自动迁入剪辑工作区，包含面板顺序、宽度、可见性、时间线高度与位置、对话专注状态。同一浏览器、同一来源地址下，刷新、重新打开页面及重启服务后恢复。localhost 和局域网 IP 属于不同来源，不共享布局；清除站点数据会清除布局。布局偏好不写入项目数据库，不随项目切换，也不与其他设备同步。浏览器禁用存储或存储失败时，布局仍可调整，设置窗口会提示无法保存。

窗口缩小时临时压缩面板；760px 及以下改为上下排列。适配不会覆盖保存的尺寸与显隐偏好，回到大屏恢复。对话消息独立滚动，输入框自动增高到 240px 后内部滚动。

## 代码职责

| 模块 | 职责 |
| --- | --- |
| `static/layout-state.js` | 带版本的纯状态模型，默认值、输入校验、存储加载与旧版对话偏好迁移 |
| `static/workspace-layout.js` | 布局渲染、分隔线指针和键盘操作、面板设置、响应式适配、统一保存 |
| `static/workspaces.js` | 故事 / 素材视图、源预览及阶段切换，参见工作区文档 |
| `static/chat-layout.js` | 对话布局兼容入口，委托统一工作区控制器 |
| `static/chat-format.js` | 将纯文本安全渲染为段落、标题、列表、粗体与代码；不执行模型 HTML |
| `static/chat.js` | 请求、会话状态、正文渲染与输入框自动增高；委托布局控制器改变可见性 |
| `static/references.js` | 拖入引用，与布局控制独立 |
| `static/production.js` | 制作进度、方案与操作确认 |

前端按 HTML 脚本顺序加载。`StudioWorkspaceLayout.toggle(open)` 控制对话显示，`setFocus(value)` 控制专注模式；`StudioChatLayout` 为兼容别名。领域界面可派发 `workspace-inspector` 事件要求显示片段设置，避免直接操作布局 class。

布局状态只持久化用户偏好，临时压缩后的可见尺寸不反写到状态。存储值需经 `StudioLayoutState.normalize(input)` 校验；损坏或不支持版本回退默认值。新增面板时同时维护默认值、校验、DOM 映射和样式，不在聊天或媒体模块中另建布局持久化入口。

`StudioChatFormat.render(text)` 先转义外部文本，再添加有限排版。不渲染模型提供的 HTML、图片或链接，也不自动发起外部网络请求。当前为 Markdown 子集，暂不支持表格、嵌套列表、链接及语法高亮。

状态轮询仅在运行状态改变时锁定或解锁编辑器，避免无变化的轮询重绘工作区，影响用户拖动操作。

## 验证

`./scripts/check.sh` 包含布局状态校验、迁移及排版转义测试。浏览器回归：

```bash
SHAPEMOVE_PLAYWRIGHT=/path/to/node_modules/playwright \
  CHROME_PATH=/path/to/chromium \
  node tests/frontend/workspace-layout.browser.cjs

SHAPEMOVE_PLAYWRIGHT=/path/to/node_modules/playwright \
  CHROME_PATH=/path/to/chromium \
  node tests/frontend/chat-layout.browser.cjs
```

覆盖全部分隔线、面板排序与显隐、时间线上下位置、刷新记忆、服务重启后新页面恢复、重置、键盘缩放、Esc、专注模式、检查器切换、输入框高度和 390～1920px 窗口。可设置 `SHAPEMOVE_SCREENSHOTS` 保存截图；测试使用独立临时数据，不调用真实模型。
