# AI 创作空间布局

对话作为主要创作入口，编辑器与对话共享工作区。桌面默认约460px；左侧分隔线可拖动，在当前窗口允许范围内调宽。分隔线支持左右键每次24px、Home/End到边界、双击恢复默认。宽度保存在 `shapemove-chat-width`，窗口变小时自动限制可见宽度。

「展开对话」隐藏视频与分镜列表，将对话居中显示，最大正文宽度约800px，避免长行难读。状态保存于 `shapemove-chat-focus`。「返回剪辑」或Esc回到分屏；有模态对话框时Esc优先交给对话框处理。收起对话后显示原片段检查器；对话展开时可用标题栏设置按钮按需显示检查器。对白选择通过事件自动显示检查器。

手机布局优先展示对话，专注模式占满可视屏幕。对话消息独立滚动，输入框自动增高到240px后内部滚动。布局偏好与项目、会话内容互相独立，不写入项目数据库。

## 代码职责

| 模块 | 职责 |
| --- | --- |
| `static/chat-layout.js` | 宽度、指针/键盘缩放、专注/分屏切换、设置面板与本地偏好 |
| `static/chat-format.js` | 将纯文本安全渲染为段落、标题、列表、粗体与代码；不执行模型HTML |
| `static/chat.js` | 请求、会话状态、正文渲染与输入框自动增高；委托布局模块控制可见性 |
| `static/references.js` | 拖入引用，与布局控制独立 |
| `static/production.js` | 制作进度、方案与操作确认 |

前端按HTML脚本顺序加载。`StudioChatLayout.toggle(open)`控制对话显示，`setFocus(value)`控制专注模式。领域界面可派发 `workspace-inspector` 事件要求显示片段设置，避免直接操作布局class。

`StudioChatFormat.render(text)`先转义外部文本，再添加有限排版。不渲染模型提供的HTML、图片或链接，也不自动发起外部网络请求。它是刻意限制的Markdown子集，暂不支持表格、嵌套列表、链接及语法高亮。

状态轮询仅在运行状态改变时锁定/解锁编辑器，避免无变化的轮询重绘工作区，影响用户拖动操作。

## 验证

`./scripts/check.sh`包含排版与转义测试。浏览器回归：

```bash
SHAPEMOVE_PLAYWRIGHT=/path/to/node_modules/playwright \
  CHROME_PATH=/path/to/chromium \
  node tests/frontend/chat-layout.browser.cjs
```

覆盖调宽、刷新记忆、键盘缩放、Esc、专注模式、检查器切换、输入框高度和390～1920px窗口。可设置 `SHAPEMOVE_SCREENSHOTS` 保存截图；模拟对话只用于排版测试，不调用真实模型。
