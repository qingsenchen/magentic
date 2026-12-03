# 生成后端协议

`studio/providers.py` 根据配置生成 argv，`server.py` 的单 worker 依次执行任务。前端不接触脚本路径，也不能从请求传入可执行文件。

## demo

使用 FFmpeg 生成 5 秒几何测试画面和静音音轨。固定 seed 选择配色。用于无 GPU 体验和集成验证，不模拟 AI 能力。

## command

管理员通过 `--generator-script` 或 `STORY_GENERATOR_SCRIPT` 配置可执行脚本的绝对路径。平台调用：

```text
/path/to/script --prompt <UTF-8 文本> --seed <uint64 十进制> --steps <1..100> -o <新 MP4 绝对路径>
```

- 退出码 0：文件必须存在，时长为 5 秒（允许容器时长约 0.12 秒误差）。
- 非零退出码：任务标记失败，保留 stdout / stderr，页面提供日志和重新生成入口。
- 输出使用独立 UUID 文件名，不覆盖旧版本；上传素材使用新的 UUID。
- 脚本自行负责模型加载、offload、后端可用性、任务超时和生成取消行为。
- stdout 不要求 JSON；进度目前显示任务状态和耗时，没有虚假的采样百分比。
- 生成脚本必须阻塞等待生成完成；不要只启动后台任务后立刻返回。

MiniMax H3 的已部署 Bash 脚本符合这一协议，因此不需要把模型加载代码耦合进平台。未来可添加 ComfyUI API provider 和远程服务 provider，保留相同的任务结果模型。

## 可选首帧能力

支持 `--first-frame <PNG绝对路径>` 的适配器可通过 `--generator-capabilities first_frame` 声明。镜头选择首帧模式后，入队会校验定帧确认与文件，再将确定版本传入命令 argv。未声明则明确拒绝，不回退为文本生成。见 [素材协议](assets.md)。
