"""Idea-to-film planning, review policies and durable production service."""

from ..production import ProductionService
from .. import audio, editorial
from .video import function, TEXT, REV

NAME = "production-workflow"
DESCRIPTION = "创作方案、用户确认与视频制作流程"
REQUIRES = ("workspace", "references")

SHOT = dict(
    type="object",
    properties={
        "title": TEXT,
        "prompt": TEXT,
        "dialogue": TEXT,
        "camera": dict(type="string", description="景别、机位、运镜、构图与切换理由"),
        "purpose": dict(type="string", description="本镜叙事作用、埋下或回收的线索"),
    },
    required=["title", "prompt", "camera", "purpose"],
    additionalProperties=False,
)
STORY = dict(
    type="object",
    properties={
        "hook": dict(type="string", description="开场吸引观众的疑问或冲突"),
        "setup": dict(type="string", description="可被观众看到的伏笔、在哪镜出现"),
        "twist": dict(type="string", description="反转如何改变观众理解；不适用时说明原因"),
        "payoff": dict(type="string", description="线索回收、情绪落点、结尾"),
    },
    required=["hook", "setup", "twist", "payoff"],
    additionalProperties=False,
)
PLAN_TOOL = function(
    "propose_production",
    "根据用户想法提交可编辑的故事与制作方案，等待界面确认。不会直接修改项目或生成。"
    "每镜固定5秒，1～12镜；对白要简短。默认自行补全钩子、伏笔、合理反转和回收，设计景别运镜。"
    "mode=replace会替换当前时间线，append会追加。",
    dict(
        title=TEXT,
        summary=TEXT,
        mode={"type": "string", "enum": ["append", "replace"]},
        story=STORY,
        shots={"type": "array", "items": SHOT},
        revision=REV,
    ),
    ["title", "summary", "story", "shots", "mode", "revision"],
)


def describe_action(name):
    """Server-owned summaries use actual item titles, never model-written labels."""

    def describe(con, project, args):
        if name == "export_video":
            return dict(
                title="确认导出整片",
                items=[s["title"] for s in editorial.cut_scenes(project)],
                detail="按当前时间线裁切、静音并混合对白，导出 MP4。",
            )
        dialogue = name in ("generate_dialogue", "delete_dialogue")
        collection = project["audio_clips"] if dialogue else project["scenes"]
        ids = args.get("clip_ids" if dialogue else "scene_ids")
        if ids is None:
            ids = [args["clip_id" if dialogue else "scene_id"]]
        items = [c for c in collection if c["id"] in ids]
        if not ids or len({c["id"] for c in items}) != len(set(ids)):
            raise ValueError("操作元素不存在或不属于当前项目")
        deleting = name.startswith("delete_")
        return dict(
            title=("确认删除" if deleting else "确认生成") + ("对白" if dialogue else "分镜"),
            items=[c["title"] for c in items],
            detail=(
                "删除所列故事镜头或对白，并从剪辑移除；历史素材保留。"
                if deleting
                else f"共{len(items)}项，将占用生成队列。视频新结果保留为候选，不替换已采用版本；对白生成会更新对应音轨。"
            ),
        )

    return describe


def execute_action(app, name):
    """Adapter keeps workflow persistence independent of individual tool names."""

    def execute(con, project, args):
        identity = project["id"]
        if name in ("generate_scenes", "export_video"):
            ids = app.enqueue(
                identity, args.get("scene_ids"), export=name == "export_video", connection=con
            )
            return dict(job_ids=ids, status="queued")
        if name == "generate_dialogue":
            ids = audio.enqueue(app, con, identity, project["revision"], args["clip_ids"])
            return dict(job_ids=ids, status="queued")
        if name == "delete_scene":
            project["scenes"] = [s for s in project["scenes"] if s["id"] != args["scene_id"]]
            project['timeline_order'] = [sid for sid in project['timeline_order'] if sid != args['scene_id']]
            app.update_project(con, identity, project)
        elif name == "delete_dialogue":
            clips = [c for c in project["audio_clips"] if c["id"] != args["clip_id"]]
            audio.save(app, con, identity, project["revision"], clips)
        return dict(status="deleted")

    return execute


def setup(ctx):
    service = ProductionService(ctx.host)
    ctx.provide("production", service)
    for name in (
        "generate_scenes",
        "generate_dialogue",
        "export_video",
        "delete_scene",
        "delete_dialogue",
    ):
        ctx.defer(
            service.register_action(name, describe_action(name), execute_action(ctx.host, name))
        )
    ctx.tool(
        PLAN_TOOL,
        lambda context, revision, **plan: service.propose(
            context["project_id"], revision, plan, context.get("run_id")
        ),
    )
    ctx.tool(
        function("get_production", "读取当前制作进度、待确认方案和操作。"),
        lambda context: service.state(context["project_id"]),
    )
    ctx.prompt(
        "production-guidance",
        """用户只需提供一个想法。对于“帮我做一个视频”等完整制作需求，先 get_project/get_dialogue 读取当前状态，
再 propose_production 提交完整可审阅方案。不要先逐镜修改时间线，也不要在方案批准前生成。
主动承担编剧与导演工作，默认补全开场钩子、冲突递进、可视化伏笔、合理反转与线索回收。
伏笔应先在具体镜头可见，反转要由此前线索支撑，不凭空加入新事实；商业展示、教程等不适合反转时用主题呼应并说明。
镜头语言要具体到景别、视角、运镜、视觉重点与剪辑节奏，将执行描述写入prompt/camera，用purpose解释叙事功能。
简短旁白配合画面，不用对白替代所有叙事；每镜5秒，对白尽量20字以内。未指定时默认20秒4镜，统一角色外观、地点、道具与风格。
不向用户追问专业术语，采用合理默认并在summary说明；用户有明确时长/风格/剧情时优先遵循。
返回awaiting_confirmation表示只准备了方案，必须告知用户在卡片中检查和确认，不能声称已执行。
一次只准备一个明确方案或一组操作，等待界面确认后结束本轮；后续模型请求可通过get_production读取确认与制作状态。
系统在批准后持续生成，完成后要求用户预览并确认导出，不用让模型反复轮询。""",
    )
