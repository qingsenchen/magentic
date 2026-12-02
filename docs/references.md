# 元素引用：从界面拖入 AI 对话

用户可以拖入分镜列表、V1 视频、A1 原声、A2 对白右上角的 ↗ 手柄，以及对话区顶部的项目名称。拖入后显示可移除的引用标签，输入要求后一起发送。预览区的「引用到 AI」按钮同时支持点击和拖拽。AI 面板收起时可拖到顶栏「AI 助手」，或悬停展开面板。

对白主体仍用于移动时间线起点；↗ 手柄用于引用，避免两个动作冲突。V1 的时间线排序仍使用原来的拖拽处理器。每条消息最多12个引用，同类型同ID自动去重。引用草稿按项目分开，当前仅在页面内保留；发送成功的引用持久化到对话历史。

## 模块边界

| 模块 | 职责 |
| --- | --- |
| `studio/static/references.js` | 类型注册、拖拽传输、引用草稿、标签渲染；不发起模型请求 |
| `studio/static/workspace-references.js` | 内置元素类型的 DOM 定位与工作区数据适配 |
| `studio/static/chat.js` | 模型选择、消息提交、会话轮询、工具结果展示与同步 |
| `StudioAgentBridge.referenceContext()` | 编辑器提供的当前项目与选中元素读取接口 |
| `studio/references.py` | 服务端类型定义、字段白名单、项目内ID解析与模型上下文序列化 |
| `studio/plugins/video.py` | 提供每个 Harness 独立的 `references` 注册表服务，注册项目/分镜/原声 |
| `studio/plugins/dialogue.py` | 向注册表添加对白类型，卸载时清理注册 |
| `studio/plugins/loop.py` | 提交前解析引用，构造模型消息；执行器不包含具体元素类型分支 |
| `studio/plugins/sessions.py` | 保存发送时快照并随会话历史返回 |

引用完整流向：

```mermaid
sequenceDiagram
    participant UI as 工作区
    participant Ref as 前端引用模块
    participant API as Agent 提交
    participant Registry as 引用注册表
    participant DB as 会话存储
    participant LLM as 模型
    UI->>Ref: 拖拽 MIME / 点击引用
    Ref->>Ref: 显示标签，按项目保存草稿
    Ref->>API: message + references [{kind,id}] + revision
    API->>Registry: 在当前项目解析ID
    Registry-->>API: 字段白名单快照
    API->>DB: 保存消息与引用快照
    API->>LLM: 文本、引用与当前项目上下文
    LLM->>API: 使用真实ID调用工具
    API->>UI: 同步工具执行后的项目
```

## 新增引用类型

前后端类型名必须一致。以下为未来字幕轨的示例；当前项目尚未实现字幕数据与工具，不能直接启用此例。

前端在可信脚本中注册适配器，且在加载 `chat.js` 前运行：

```javascript
StudioReferences.registerType('caption', {
  label: '字幕',
  locate(node) {
    return node.closest('[data-caption-id]')?.dataset.captionId;
  },
  resolve(id, workspace) {
    const item = workspace.project.captions.find(caption => caption.id === id);
    return item ? {title: item.title} : null;
  },
});
```

DOM 节点设置 `draggable="true"`。若希望提供点击或键盘快捷入口，同时加 `data-reference-action`；非原生按钮还应带 `role="button" tabindex="0"`。注册按顺序匹配DOM，定位函数必须仅匹配自身类型。`registerType` 返回清理函数，重复类型会报错。

服务端插件声明依赖并注册字段白名单：

```python
from studio.references import ReferenceType

NAME = 'caption-workspace'
REQUIRES = ('references',)

def setup(ctx):
    registry = ctx.require('references')
    dispose = registry.register(
        'caption', ReferenceType('captions', ('title', 'text', 'start', 'end'))
    )
    ctx.defer(dispose)
    # 另行注册编辑字幕的工具，复用项目校验与 revision。
```

此插件应排在视频插件之后。`ReferenceType` 默认在指定集合内按ID查找，读取 `title` 字段；项目级类型使用 `collection=None`，可通过 `title_field` 指定显示名。新增自定义前端脚本还需在服务端静态路由中声明并在页面中加载。当前插件配置只自动装配后端 Python 模块，前端扩展脚本需要开发者显式接入。

## 接口与一致性

聊天请求向后兼容，缺少 `references` 时视为空列表：

```json
{
  "message": "把这条对白音量调为一半",
  "role": "editor",
  "revision": 8,
  "references": [{"kind": "dialogue", "id": "clip-id"}]
}
```

服务端仅接受 `kind` / `id`，拒绝客户端传入标题或快照，防止过期UI覆盖最新数据。ID必须属于当前项目；不存在或已删除返回400，revision冲突返回409。界面保留失败消息的输入与引用，用户可移除无效引用后重发。

`chat_runs.references_json` 保存发送时快照，启动自动为旧数据库增加默认 `[]`；GET聊天历史返回 `references` 数组。后续对话重新包含历史引用，标明其为发送时快照，工具操作仍使用最新revision。字段白名单避免本地路径进入引用内容。自定义会话插件若替换内置 `sessions` 服务，其 `create` 接口需支持 `references` 关键字参数，`load` 的运行记录需提供 `references_json`（没有引用时为 `[]`）。

当前接入的是文本工具模型：引用包含描述、参数和ID，**不会自动上传视频或音频，也不代表模型已观看或听取媒体**。未来多模态适配应另行实现媒体读取、模型能力判断和请求协议。

## 验证

`./scripts/check.sh` 包含注册与清理、字段白名单、跨项目/无效引用、去重、持久化、同名元素按ID操作、后续模型历史与工具调用验证。可选浏览器测试见 [贡献指南](../CONTRIBUTING.md)，覆盖拖拽与排序互不干扰。
