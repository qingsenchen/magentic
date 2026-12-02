# IndexTTS 2.5 对白接入

ShapeMove 默认选择 IndexTTS 2.5。应用仅包含调用适配器，运行环境和权重需单独安装；旧版 IndexTTS 2 环境不能直接当作 2.5 使用。

官方源码：https://github.com/index-tts/index-tts

ModelScope 权重：https://modelscope.cn/models/IndexTeam/IndexTTS-2.5

在独立目录按官方当前 README 安装依赖，然后通过 ModelScope CLI 下载权重：

```bash
# 在官方源码目录执行；modelscope CLI 需事先安装
modelscope download --model IndexTeam/IndexTTS-2.5 --local_dir checkpoints
```

启动时指定安装目录、权重和对应环境的 Python，均使用绝对路径：

```bash
./run.sh --provider command --generator-script /path/to/generate-video.sh \
  --tts-python /path/to/indextts-env/bin/python \
  --indextts-repo /path/to/index-tts \
  --indextts-models /path/to/index-tts/checkpoints
```

也可设置环境变量 `STORY_TTS_PYTHON`、`STORY_INDEXTTS_REPO`、`STORY_INDEXTTS_MODELS`。默认目录是项目内 `.local/indextts2.5` 及其 `checkpoints` 子目录，默认 Python 为启动应用的解释器。

适配器使用官方 `indextts.infer_v2_5.IndexTTS2`，传入 `cfg_path`、`model_dir`、`use_bf16=True`，再调用 `infer(spk_audio_prompt=..., text=..., lang=..., output_path=...)`。页面「已配置」表示目录和配置文件存在；首次真实生成才验证依赖与权重是否完整，错误日志可在任务记录查看。需要支持 BF16 的运行环境；具体系统依赖、额外模型和许可按官方说明。

自定义部署也可提供可执行脚本：

```bash
./run.sh --tts-script /absolute/path/to/speech-adapter.sh
```

脚本协议（参数通过进程 argv 传递，无 shell 拼接）：

```text
speech-adapter.sh --text <台词> --voice <本机参考WAV路径> --language ZH -o <输出WAV路径>
```

脚本必须等待推理结束、成功返回0，并写出1段有效WAV；输出支持最长600秒。项目中的语音文本最长5000字。单任务队列避免同时启动两个应用内模型任务；外部服务如 ComfyUI 常驻的显存需要由实际后端管理。

`STORY_TTS_PROVIDER=demo` 仅用于开发测试，会生成明确标注的正弦测试音，**不是真人语音或 IndexTTS 输出**。正式使用保持默认 `indextts2.5`。

## HTTP 与插件

- `GET /api/voices`：音色列表与语音后端配置状态。
- `POST /api/voices/upload`：原始文件体，`Content-Type: application/octet-stream`，`X-File-Name` 为 URL 编码文件名。服务规范化为24kHz单声道WAV。
- `GET /voices/<id>`：参考人声试听。
- `PUT /api/projects/<id>/audio`：`{revision, audio_clips}`，版本冲突返回409。主项目保存接口也支持同事务保存画面与对白。
- `POST /api/projects/<id>/audio/generate`：`{revision, clip_ids}`，返回排队任务ID。
- `GET /audio/<asset_id>`：生成音频，支持Range与`?download=1`。

每个对白记录包含 `id,title,text,voice_id,language,start,trim_start,trim_end,volume,muted,asset_id`。`start` 是整片秒数，裁切是原始音频秒数。生成期间禁止删除片段或更改文本、音色、语言及素材关联，仍可移动或调音量。

`studio.plugins.dialogue` 提供 `get_dialogue`、`add_dialogue`、`update_dialogue`、`delete_dialogue`、`generate_dialogue`。遵循当前项目隔离和revision检查，使用同一校验、数据库与任务队列。可在可信插件配置的 `tools` 数组中限制开放的工具。导出沿用视频插件的 `export_video`，导出快照包含视频与对白；FFmpeg按位置延迟音轨、裁切、增益、混合与限幅，再封装H.264/AAC成片。
