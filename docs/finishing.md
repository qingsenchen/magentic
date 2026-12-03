# Independent editing tools / 独立制作工具

You can import footage, add captions and sound, and export a video without a text model, story plan, or generation backend. The same tools are available in Web and desktop workspaces. These edits do not call a model or consume API tokens.

不配置文本模型、不创建故事方案，也可以直接导入视频，制作字幕、加入配乐并导出。Web 与桌面客户端使用相同的数据和工具。这些编辑操作不会发起模型请求。

## Subtitles / 字幕

Open **More actions → Subtitles**, or click the S1 lane in the timeline. Add cues manually, or import a UTF-8 SRT/WebVTT file. Edit start/end times in seconds and multiline text. Import replaces the editor's subtitle draft; **Save** commits it. Cancel discards the draft. SRT/VTT downloads include the current draft. Up to 5,000 cues, each with 2,000 characters, are supported.

从右上角「更多 → 字幕」或时间线 S1 轨道进入。可手动添加，或导入 UTF-8 编码的 SRT / WebVTT 文件，编辑秒数入出点和多行台词。导入替换当前编辑草稿，点击「保存」才写入项目；取消保留原有字幕。SRT / VTT 下载包含当前草稿。支持最多 5000 条字幕，每条最多 2000 字。

Saved subtitles appear in the cut preview at absolute timeline time. To include them in MP4, enable **Output settings → Burn in subtitles**. Export uses plain text with a fixed readable style; imported HTML/ASS styling is not applied. Burn-in requires FFmpeg's `ass` filter and a font supporting your language. Automatic transcription and word-level alignment are not included.

保存后，字幕按剪辑时间线的绝对时间在预览中显示。需要字幕写入 MP4 时，在「导出设置」启用「烧录字幕」。导出使用统一的纯文本样式，不保留导入文件的 HTML / ASS 样式。需要 FFmpeg 提供 `ass` 滤镜，以及支持对应语言的字体。目前未包含语音识别和逐字对齐。

## Soundtrack / 配乐与音效

Open **More actions → Music & sound effects**, or click A3. Upload an audio file (up to 200 MB and one hour), select it, and add a clip. A file can be reused at different positions. Set the absolute start time, source in/out, volume (0–4), fades, or mute. Uploaded audio is also indexed in the project asset library. Each project supports 100 soundtrack clips.

从「更多 → 配乐与音效」或 A3 轨道进入。上传音频（最多 200 MB、1 小时），选择素材后加入音轨。同一素材可重复添加。可设置时间线起点、素材入出点、音量（0～4）、淡入淡出和静音。上传文件同时登记到项目素材库。每项目支持 100 段配乐或音效。

The main monitor synchronizes sound with video playback and seeking; the player inside the dialog previews the original audio file. Export mixes source audio, dialogue, and soundtrack with a limiter. Clips extending beyond the cut must be trimmed or muted before export. Reordering shots leaves these absolute audio/subtitle positions unchanged. Preview is not a sample-accurate mixing console; use the rendered output for final review.

主监视器播放和跳转时同步配乐；弹窗内的音频播放器试听原始文件。导出混合视频原声、对白及配乐，并限制峰值。超出剪辑长度的片段需要先裁切或静音。调整镜头顺序不会自动移动绝对定位的音轨和字幕。浏览器预览不提供采样级同步，最终效果请检查导出文件。

## Output / 导出设置

Choose landscape, portrait, square, or custom even dimensions (64–3840 per side, up to 3840×2160 pixels). Supported frame rates: 24, 25, 30, 50, 60. Contain preserves the whole image with padding; Cover crops to fill. Original footage remains unchanged. MP4 exports use H.264/AAC and the existing task queue. An export snapshots all settings, so subsequent edits do not change an in-progress render.

可选择横屏、竖屏、方形或自定义偶数尺寸（单边 64～3840，像素总量最多 3840×2160），支持 24 / 25 / 30 / 50 / 60 fps。「保留全画面」补边适配，「裁剪填满」居中裁切。源文件保持原样。MP4 使用 H.264 / AAC 编码，沿用现有任务队列；导出时冻结设置，后续修改不影响当前渲染。

## Portable projects / 项目迁移

**More actions → Project and settings → Back up project** downloads `project.magentic.zip`. It includes the script, scenes and takes, cut order, voice/dialogue/audio files, subtitles, output settings, project assets and their version histories, and shared assets referenced by those assets or pinned to shots. Unrelated shared assets, credentials, model weights/configuration, jobs, usage records, chats, and UI layouts are excluded. The current limit is 1 GB of uncompressed bundle content.

「更多 → 项目与设置 → 备份项目」下载 `project.magentic.zip`，包含文稿、镜头与候选视频、剪辑顺序、音色与对白、配乐、字幕、输出设置、项目素材及其版本历史，以及被这些素材引用或被镜头绑定的公共素材。不会导出无关公共素材、密钥、模型权重与配置、任务、调用统计、对话及界面布局。当前项目包解压内容上限 1 GB。

**Import project bundle** creates a new project, remaps IDs and restores media into managed paths. It never replaces the original project. File hashes are verified before deduplication. Move the ZIP between desktop and Web workspaces; configure model backends separately if you want to generate more media. A project bundle is not a complete server backup.

「导入项目包」始终创建新项目，重新分配编号，并将文件恢复到受管理目录，不会覆盖原项目。素材在去重前检查内容哈希。ZIP 可以在桌面端和 Web 工作区间迁移；继续生成时需要另行配置模型。项目包用于项目迁移，不能替代整个服务器的数据备份。

## Extension points / 扩展位置

- `studio/finishing.py`: validation, revisions, subtitle parsing, audio upload and immutable export snapshots.
- `studio/render.py`: FFmpeg picture, mix and subtitle rendering.
- `studio/project_bundle.py`: explicit bundle schema and dependency closure.
- `studio/plugins/finishing.py`: optional Harness plugin (`finishing-tools`), exposing `get_finishing`, `set_subtitles`, `import_subtitles`, `set_soundtrack`, `set_output_settings`.
- `studio/static/finishing.js`: independent editors; `audio.js` synchronizes preview and draws tracks.

HTTP and Agent calls share the same validation. Model tools refer to uploaded sound IDs, never arbitrary local paths. No tool requires a story or production-plan state. Project revisions reject stale concurrent edits.

HTTP 和 Agent 使用相同校验，模型工具引用已上传音频 ID，不接收任意本机路径；不依赖故事或制作方案的状态。项目版本用于拒绝过期的并发编辑。
