# 统一素材库与镜头参考

素材库提供项目素材与公共素材，管理角色、造型、场景、道具、风格、参考图，以及既有视频、对白、音色。顶栏「素材库」打开完整浏览器；左侧「资产」可快速浏览，素材卡片可拖入 AI。图片、视频和音频支持预览，名称、描述、标签可搜索，分类与范围可筛选。

## 推荐流程

1. 打开素材库，上传角色正面、侧面或半身参考图。通过范围筛选选择「公共素材」时，新上传图片进入公共库；默认进入当前项目。
2. 新建「角色」，选择参考图、描述身份特征，可绑定已上传的音色。图片本身支持编辑名称、标签及描述；每次编辑保存一个新版。
3. 可新建「造型」，选择所属角色，并关联该造型的图片；场景、道具和风格同样可关联参考图。
4. 在创作或生成区选中镜头，点击「镜头素材」，选择出场角色及造型、场景、风格、道具和定帧图片。每项绑定到确定的版本。
5. 检查定帧，点击确认。确认针对具体图片版本；编辑产生的新版本需再次确认。
6. 选择生成方式。仅文本生成只把现有镜头提示词交给后端；角色和图片保留为制作依据，并不作为模型图片输入。首帧生成会把确认后的定帧真正传给支持的适配器，不支持则拒绝入队。
7. 生成多个候选，继续使用现有 A/B 对比和采用流程。素材库中可查看生成时固定的参考版本，以及实际应用了哪些图像条件。

角色参考管理有助于准备一致的镜头。素材库「生成定帧」可使用已注册的本机 Diffusers 文生图引擎，结果进入素材库待确认；配置见 [本机直接推理](local-runtime.md)。当前未向图片引擎传入独立的多图身份条件。尚不支持角色一致性控制、人脸识别或自动审片。定帧确认由用户完成，Agent 没有代确认工具。

## 角色与小传

角色是素材库中的 `character` 类型，与参考图、造型、默认音色和镜头绑定共用素材系统。打开右上角「更多操作 → 素材库」，分类选择「角色」即可集中查看；新建资产会沿用所选分类。角色卡片优先显示关联参考图，也可从左侧资产列表打开详情。

编辑角色时，「描述」用于简短识别信息，「角色小传」用于较长设定。小传使用自由格式 Markdown，支持编辑、预览和最多 20000 字，不要求填写固定的人物背景、性格或成长阶段。可先建空角色，以后再补内容。详情按素材版本显示小传，搜索也包含当前版本的小传。

小传保存在 `library_versions.metadata_json` 的 `biography` 字段中，无需新增角色表或搬迁已有素材。旧角色没有该字段时显示「暂无小传」。修改会创建新版本，旧镜头和生成快照继续保留原小传；项目角色仅当前项目可用，公共角色可跨项目复用。

角色可以拖入对话，智能体从素材引用或 `get_asset` 中读取小传。`create_asset` 与 `update_asset` 接受可选 `biography`，后者需要素材 revision，并保留未指定的描述、参考图、音色等属性。小传是创作依据，不自动作为身份条件传给视频模型。

## 固定版本与归档

「编辑为新版本」保留旧版本的名字、描述、文件和参考关系。镜头不会自动升级，可打开镜头素材主动选择其他版本。详情显示历史版本及使用位置，公共角色在其他项目更新也不改变已有镜头。

归档隐藏新选择入口，不删除文件或破坏旧镜头和任务；勾选「已归档」可查看，并恢复到素材库。归档不执行物理删除或文件回收。

公共资产只允许依赖公共参考图和公共角色，避免另一个项目无法解析。参考音色沿用原来的本机共享库。上传图片会实际解码、移除元数据并规范化为 PNG，限制 20MB、32～8192 像素、总计 3200 万像素；按内容哈希去重。生成视频、导入视频、导出和已生成对白按稳定来源 ID 自动登记，旧文件无需移动或重生成。

## 首帧适配器

默认命令协议保持不变。只有实际支持 `--first-frame` 的阻塞适配器才可声明能力：

```bash
./run.sh --provider command --generator-script /absolute/generate-video.sh \
  --generator-capabilities first_frame
```

也可以使用 `STORY_GENERATOR_CAPABILITIES=first_frame`。仅声明能力不会修改适配器。首帧模式额外传递：

```text
generate-video.sh --prompt "…" --seed 42 --steps 20 -o /absolute/result.mp4 \
  --first-frame /absolute/confirmed.png
```

任务入队时固定角色、造型、场景、风格、道具、参考图、定帧版本和确认信息。所有输入在同一事务内解析。首帧必须已确认且文件存在；素材版本路径只用于后端，不进入公开素材响应。当前未支持尾帧、多主体图像输入、图片生成或 LoRA 训练。

## 服务与数据

`studio/assets.py` 为统一领域服务，HTTP 与 `studio/plugins/assets.py` 共用校验和事务行为。新增 SQLite 表：

| 表 | 内容 |
| --- | --- |
| `library_assets` | 类别、范围、标签、当前修订和归档状态 |
| `library_versions` | 不可变内容快照、文件关联、图片确认时间 |
| `library_files` | SHA-256、相对文件路径、类型、尺寸、时长 |
| `shot_bindings` | 镜头绑定的确定版本和生成方式 |

新图片放在数据目录 `assets/`，文件登记优先保存相对路径。既有媒体仍由原有表和文件管理；因此整个项目的数据目录迁移仍需考虑旧表的绝对路径，尚未实现项目打包。

| 接口 | 用途 |
| --- | --- |
| `GET /api/projects/:id/assets` | 项目和公共素材及版本 |
| `POST /api/projects/:id/assets` | 建立创作资产 |
| `GET /api/projects/:id/assets/:asset` | 详情、版本与使用关系 |
| `PUT /api/projects/:id/assets/:asset` | 以素材 revision 保存新版本 |
| `POST /api/projects/:id/assets/:asset/archive` | 归档或恢复，携带 revision 和 archived |
| `POST /api/projects/:id/asset-upload` | 原始图片，附 X-File-Name、可选 X-Asset-Scope |
| `GET /api/projects/:id/asset-files/:version` | 当前范围可访问的版本文件 |
| `POST /api/projects/:id/asset-versions/:version/confirm` | 以素材 revision 确认图片版本 |
| `PUT /api/projects/:id/scenes/:scene/bindings` | 以项目 revision 保存 binding |

Agent 插件提供 `list_assets`、`get_asset`、`create_asset`、`update_asset`、`bind_shot_assets`，并注册 `asset` 元素引用。只传白名单文本元数据，不向文本模型发送图片或文件路径；不开放本地任意路径读取。自定义 profile 需将 `studio.plugins.assets` 放在 video 插件之后。

浏览器回归：

```bash
MAGENTIC_PLAYWRIGHT=/path/to/node_modules/playwright \
  CHROME_PATH=/path/to/chromium node tests/frontend/assets.browser.cjs
```
