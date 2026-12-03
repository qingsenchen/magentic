# 批量方案与操作确认

在对话中直接说明需要处理的内容，或独立打开文稿、素材、镜头、剪辑和声音工具。界面不设制作向导，不要求先填时长、风格、对白，也不限定操作顺序。智能体根据当前目标选择工具；需要批量审阅镜头时，可使用 `propose_production` 提交方案。单独写作、整理素材或剪辑不需要先创建方案。

## AI 承担的创作工作

这是通用视频管理软件。文稿使用自由格式 Markdown，可直接编写故事、剧本、教程、产品说明或拍摄笔记。创作区与方案审阅页共用编辑器，支持标题、粗体、列表、行内代码与预览；原始 HTML 以文本显示。文稿自动保存到项目，最多100000字，保留换行和缩进。

AI 按用户目的与题材安排文稿及镜头，不要求开场、伏笔、反转或回收等固定结构。用户可自行采用任何叙事方式。镜头安排与文稿独立，角色跨镜一致性取决于实际后端，最终生成效果需要用户检查。

## 按具体操作确认

**可选批量方案**：默认展示 Markdown 文稿，镜头列表和镜头属性按需展开，镜头语言、用途和对白均为可选属性。只有方案包含对白时显示参考音色。可选择替换或追加到时间线，历史素材保留。「应用」只编辑项目；「应用并生成」同时授权所列视频与对白生成，执行摘要显示具体数量。语言切换保留编辑内容和展开状态。
**批量任务状态**：选择批量生成后，后台跟踪已授权任务，完成后提供导出确认卡。用户可继续编辑或取消导出，下载链接只在实际导出成功后出现。这只用于用户选择的批量任务，不限制其他工具的使用顺序。

有对白时需要部署IndexTTS 2.5并上传、选择参考音色。未就绪时允许仅应用方案；生成会在写入任何项目变更前返回明确错误。导出仍校验所有未静音对白已生成且没有超出视频时间线。

AI普通对话中的生成/重新生成、导出及删除镜头/对白也会准备确认卡，卡片列出具体对象。用户在编辑器直接点击生成或导出仍使用已有操作入口，不额外套确认。AI在遇到确认卡时结束当前轮，避免继续偷偷修改其余内容；拒绝不会执行卡片动作。

## 模块与扩展

| 模块 | 职责 |
| --- | --- |
| `studio/production.py` | 方案校验、确认持久化、原子决策、后台制作推进 |
| `studio/plugins/production.py` | 方案工具、故事/导演指导、内置操作的确认与执行适配器 |
| `studio/static/production.js` | 可选方案编辑、确认卡与任务状态 |
| `studio/plugins/loop.py` | 待确认结果出现后结束完整工具调用组，交还界面 |
| `studio/harness/kernel.py` | 调用可选production服务的确认策略；未加载插件时保留直接执行行为 |
| `studio/server.py` | HTTP路由与worker间隙调用tick |

默认插件配置，production在视频/对白之后加载；自定义profile可省略以保留原工具行为。`production`是服务名，`production-workflow`是插件名。新增需确认的操作通过：

```python
service = ctx.require('production')

def describe(con, project, args):
    # 必须检查对象归属，使用实际数据生成摘要
    return {'title': '确认操作', 'items': ['具体对象'], 'detail': '执行影响'}

def execute(con, project, args):
    # 在确认事务内执行；不要另开写连接或调用远程模型
    return {'status': 'complete'}

ctx.defer(service.register_action('your_tool_name', describe, execute))
```

工具仍由插件通过 `ctx.tool` 注册schema与普通执行器。确认服务只拦截带有 `run_id` 的Agent调用；批准时调用所注册执行适配器。执行器应复用领域校验与队列，新增插件无需在Agent循环里写工具分支。读取类工具可直接执行。当前一轮仅允许一个待确认事项，其后写操作返回同一卡片信息；批量工具适合需要一起审阅的变更，其他任务可独立调用对应工具。

## 数据与接口

- `GET /api/projects/<id>/production`：确认事项、最近制作状态、参考音色与语音配置状态。
- `POST /api/projects/<id>/approvals/<approval_id>`：`{decision:"approve"|"reject",revision}`。
- 方案批准可附 `plan`（用户编辑后完整方案）、`execute`（默认false）、`voice_id`。
- 工具：`propose_production`、`get_production`。

`approvals`保存服务器生成的待确认快照、项目revision和决策结果，`productions`保存方案、任务ID、阶段和导出任务ID。启动自动创建表。数据库事务保证一次确认只执行一次；双击、跨项目、旧revision、正在运行的AI会话均被拒绝。AI重写方案时旧待确认方案标为superseded。

方案批准要求项目仍为准备时的revision。最终成片检查允许用户先编辑时间线，提交当前revision后按最新数据导出。生成期间的编辑会在检查卡提示。生成失败标为failed，任务记录保留具体错误；可手动修正、重试任务并导出，当前不自动重试模型失败。关闭浏览器不影响制作，服务重启沿用任务与制作记录。等待最终导出确认时取消会结束本次制作，保留已完成素材。

## 验证

`./scripts/check.sh`覆盖方案字段、无副作用准备、缺少音色回滚、版本冲突、双击、项目隔离、生成到检查再导出的完整生命周期。可选真实浏览器回归使用模拟LLM与演示媒体：

```bash
MAGENTIC_PLAYWRIGHT=/path/to/node_modules/playwright \
  CHROME_PATH=/path/to/chromium \
  node tests/frontend/production.browser.cjs
```

测试不会调用真实LLM、下载模型或生成AI视频；真实创作质量需要已配置的文本与视频模型另行验证。
