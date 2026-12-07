"""Idea-to-film planning, review policies and durable production service."""

from ..production import ProductionService
from .. import audio, editorial, model_library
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
        "purpose": dict(type="string", description="本镜用途或表达的内容"),
    },
    required=["title", "prompt"],
    additionalProperties=False,
)
STORY = dict(
    type="object",
    properties={
        "markdown": dict(type="string", description="自由格式的 Markdown 故事、剧本、解说或制作说明，不套用固定叙事模板"),
    },
    required=["markdown"],
    additionalProperties=False,
)
PLAN_TOOL = function(
    "propose_production",
    "根据用户想法提交可编辑的故事与制作方案，等待界面确认。不会直接修改项目或生成。"
    "每镜固定5秒，1～12镜；对白要简短。文稿使用 Markdown，按题材与用户意图自由组织。"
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


def describe_action(name, app=None):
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
        model = model_library.public_selection(app, con, project['id']) if app and name == 'generate_scenes' else None
        if model and args.get('model_id'):
            resolved=model_library.resolve(app, con, project['id'], args['model_id'], validate=False)
            model={key:resolved[key] for key in ('id','name','source','duration')}
            model['paid']=resolved['source']=='api'
        return dict(
            model=model,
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
                identity, args.get("scene_ids"), export=name == "export_video", connection=con, model_id=args.get("model_id")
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
            service.register_action(name, describe_action(name, ctx.host), execute_action(ctx.host, name))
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
    ctx.tool(
        function(
            "request_user_input",
            "当必须让用户澄清范围或选择处理方式时，以界面选项提问。"
            "用户也可填写其他回答。提交后停止本轮，等待用户在卡片中选择；不会执行项目操作。",
            dict(question=TEXT, options=dict(
                type="array", minItems=1, maxItems=3,
                items=dict(type="object", properties=dict(label=TEXT, description=TEXT),
                           required=["label", "description"], additionalProperties=False),
            ), revision=REV),
            ["question", "options", "revision"],
        ),
        lambda context, revision, question, options: service.ask(
            context["project_id"], revision, question, options, context.get("run_id")
        ),
    )
    ctx.prompt(
        "production-guidance",
        """这是通用视频工作区，文稿、素材、镜头、剪辑和声音可独立处理，不预设制作顺序。
按用户当前请求与项目状态选择工具，不要求先写故事、填完所有属性或提交整片方案。
用户只需写作时交付文稿；只需剪辑或声音时处理对应内容，不扩展成完整制作。
需要批量安排镜头并让用户审阅时可使用 propose_production；这是可选工具，不是所有任务的前置步骤。
按用户意图自由编写 Markdown，不强制开场、伏笔、反转或固定叙事结构，不擅自增加剧情、对白或风格。
镜头语言与用途按内容需要填写；当前批量方案工具每镜生成5秒、最多12镜，这是适配器约束，不是创作模板。
不预设总时长、镜头数量或对白字数。尊重用户明确要求。
必须让用户选择处理方式或澄清必要范围时调用request_user_input，用1～3个明确选项呈现；不要只在聊天文字中列编号、问“是否继续”并等待口头确认。
用户意图和范围明确时，直接调用删除、生成、导出等工具准备操作确认卡，不先用文字再次征求许可。界面确认由系统处理，不能把聊天中的“同意”当作已经按下确认。
返回awaiting_confirmation表示只准备了待确认内容，直接结束本轮，不能声称已执行，也不用再追加“请在上方卡片确认”等重复说明。
一次只准备一个明确方案或一组操作，等待界面确认后结束本轮；后续模型请求可通过get_production读取确认与制作状态。
用户选择批量生成后，系统跟踪该批任务并提供可选导出确认；不调用此工具时不强加批量流程，不用让模型反复轮询。""",
    )
