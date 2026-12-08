"""Video workspace tools: project edits, generation queue and preview effects."""
import time
from .. import editorial
from ..references import workspace_registry

NAME = 'video-workspace'
DESCRIPTION = '分镜编辑、生成、剪辑、队列和预览工具'
REQUIRES = ()

def function(name, description, properties=None, required=None):
    return {'type': 'function', 'function': {'name': name, 'description': description,
            'parameters': {'type': 'object', 'properties': properties or {},
                           'required': required or [], 'additionalProperties': False}}}


TEXT = {'type': 'string'}
ID = {'type': 'string', 'description': '使用 get_project 返回的分镜 ID'}
REV = {'type': 'integer', 'description': '最近 get_project 返回的 revision；版本冲突时重新读取再决定'}
TOOLS = [
    function('list_generation_models', '读取已登记模型、当前项目的视频模型选择、能力、组件与检查状态。不会加载模型或启动下载。'),
    function('select_generation_model', '为当前项目选择已有且就绪的视频模型；不启动推理、不切换其他项目，不自动回退到付费 API。', {'model_id': TEXT, 'revision': REV}, ['model_id','revision']),
    function('open_workspace', '用户需要查看或手动编辑时打开对应工作区。纯讨论和后台读写不必打开界面；不要一次打开所有工作区。',
             {'workspace': {'type': 'string', 'enum': ['create', 'generate', 'edit', 'sound']}}, ['workspace']),
    function('get_project', '读取当前项目故事结构、叙事镜头、独立剪辑顺序 timeline_order、原片时长、裁切和静音。'),
    function('rename_project', '修改当前项目名称。', {'name': TEXT, 'revision': REV}, ['name', 'revision']),
    function('add_scene', '向时间线追加一个分镜。', {'title': TEXT, 'prompt': TEXT, 'revision': REV}, ['title', 'prompt', 'revision']),
    function('update_scene', '修改分镜提示词、名称、种子、步数、入点出点或静音；仅填写需要修改的字段。时间以秒为单位，按24fps对齐。',
             {'scene_id': ID, 'revision': REV, 'title': TEXT, 'prompt': TEXT, 'seed': TEXT,
              'steps': {'type': 'integer'}, 'trim_start': {'type': 'number'}, 'trim_end': {'type': 'number'},
              'chapter': TEXT, 'purpose': TEXT, 'camera': TEXT, 'muted': {'type': 'boolean'}}, ['scene_id', 'revision']),
    function('duplicate_scene', '复制分镜描述与生成参数为一个新的待生成分镜，不复用原片。', {'scene_id': ID, 'revision': REV}, ['scene_id', 'revision']),
    function('delete_scene', '删除故事镜头并从剪辑移除，历史视频仍保留；仅移出剪辑请用 set_timeline。只在用户明确要求删除镜头时调用。', {'scene_id': ID, 'revision': REV}, ['scene_id', 'revision']),
    function('reorder_scenes', '按完整的分镜ID列表重排时间线，不改变故事镜头顺序；必须包含当前全部分镜各一次。',
             {'scene_ids': {'type': 'array', 'items': TEXT}, 'revision': REV}, ['scene_ids', 'revision']),
    function('set_timeline', '设置剪辑顺序，可省略暂不采用的镜头，不会删除故事镜头。',
             {'scene_ids': {'type': 'array', 'items': TEXT}, 'revision': REV}, ['scene_ids', 'revision']),
    function('update_story', '编辑完整的 Markdown 故事、剧本或制作说明，保留用户选择的文体与结构。',
             {'markdown': TEXT, 'revision': REV}, ['markdown', 'revision']),
    function('generate_scenes', '将指定分镜加入视频生成队列；仅在用户要求生成时调用。成功入队不代表视频已完成。',
             {'scene_ids': {'type': 'array', 'items': TEXT}, 'revision': REV, 'model_id': TEXT}, ['scene_ids', 'revision']),
    function('export_video', '按 timeline_order 内的镜头、裁切和静音导出整片，剪辑中的镜头需有有效素材。仅在用户要求导出时调用。', {'revision': REV}, ['revision']),
    function('list_jobs', '查看当前项目生成或导出任务，完成后提供下载链接。'),
    function('cancel_job', '移除当前项目尚未开始的排队任务。', {'job_id': TEXT}, ['job_id']),
    function('preview_scene', '让用户的预览监视器选中某个分镜。', {'scene_id': ID}, ['scene_id']),
]
SCHEMAS = {t['function']['name']: t['function']['parameters'] for t in TOOLS}
def view(con, app, identity):
    p = app.project(con, identity)
    for scene in p['scenes']:
        row = con.execute('SELECT duration FROM media WHERE id=? AND project_id=?', (scene['media_id'], identity)).fetchone()
        scene['source_duration'] = row['duration'] if row else 5
    from .. import assets, model_library
    p['video_model'] = model_library.public_selection(app, con, identity)
    assets.attach(app, con, p)
    return p


def job_view(con, identity):
    jobs = [dict(r) for r in con.execute('SELECT id,scene_id,kind,status,media_id,created FROM jobs WHERE project_id=? ORDER BY created DESC LIMIT 50', (identity,))]
    for job in jobs:
        if job['media_id'] and job['kind'] == 'image':
            job['asset_id'] = job['media_id']
        elif job['media_id']:
            job['download_url'] = ('/audio/' if job['kind'] == 'speech' else '/media/') + job['media_id'] + '?download=1'
    return {'jobs': jobs}


def execute(app, identity, name, args):
    from .. import model_library
    if name == 'list_generation_models':
        return model_library.inventory(app, identity)
    if name == 'select_generation_model':
        with app.db() as con:
            model_library.choose(app, con, identity, args)
            return model_library.public_selection(app, con, identity)
    if name == 'open_workspace':
        return {'workspace_request': args['workspace']}
    if name == 'get_project':
        with app.db() as con:
            image = app.project(con, identity).get('project_type') == 'image'
        if image:
            from .image import snapshot
            return snapshot(app, identity)
        with app.db() as con:
            return view(con, app, identity)
    if name == 'list_jobs':
        with app.db() as con:
            return job_view(con, identity)
    if name == 'cancel_job':
        with app.db() as con:
            job = con.execute('SELECT status FROM jobs WHERE id=? AND project_id=?', (args['job_id'], identity)).fetchone()
            if not job or job['status'] != 'queued':
                raise ValueError('只能移除当前项目尚未开始的排队任务')
            con.execute("UPDATE jobs SET status='cancelled',finished=? WHERE id=?", (time.time(), args['job_id']))
            return {'cancelled': args['job_id']}
    with app.db() as con:
        p = app.project(con, identity)
        if name == 'preview_scene':
            if not any(s['id'] == args['scene_id'] for s in p['scenes']):
                raise ValueError('当前项目中无此分镜')
            return {'preview_scene_id': args['scene_id']}
        if args['revision'] != p['revision']:
            raise ValueError('项目版本冲突，请重新 get_project 后决定修改内容')
        if name in ('generate_scenes', 'export_video'):
            # enqueue uses this transaction too, keeping revision check and snapshot atomic.
            ids = app.enqueue(identity, args.get('scene_ids'), export=name == 'export_video', connection=con, model_id=args.get('model_id'))
            return {'job_ids': ids, 'status': 'queued', 'revision': p['revision']}
        if name == 'rename_project':
            p['name'] = args['name']
        elif name == 'add_scene':
            scene = app.new_scene(args['title'], args['prompt'])
            p['scenes'].append(scene)
            p['timeline_order'].append(scene['id'])
        elif name == 'update_story':
            p['story'] = editorial.validate_story({'markdown': args['markdown']})
        elif name == 'set_timeline':
            p['timeline_order'] = args['scene_ids']
        elif name == 'reorder_scenes':
            ids = args['scene_ids']
            if len(ids) != len(p['scenes']) or set(ids) != {s['id'] for s in p['scenes']}:
                raise ValueError('排序必须包含全部分镜且无重复')
            p['timeline_order'] = ids
        else:
            scene = next((s for s in p['scenes'] if s['id'] == args['scene_id']), None)
            if scene is None:
                raise ValueError('当前项目中无此分镜')
            if name == 'delete_scene':
                p['scenes'].remove(scene)
                p['timeline_order'] = [sid for sid in p['timeline_order'] if sid != scene['id']]
            elif name == 'duplicate_scene':
                copy = app.new_scene(scene['title'][:90] + ' 副本', scene['prompt'])
                copy.update(seed=scene['seed'], steps=scene['steps'])
                p['scenes'].insert(p['scenes'].index(scene) + 1, copy)
                p['timeline_order'].append(copy['id'])
            elif name == 'update_scene':
                scene.update({k: v for k, v in args.items() if k not in ('scene_id', 'revision')})
        app.update_project(con, identity, p)
        return view(con, app, identity)



def setup(ctx):
    host = ctx.host
    ctx.provide('references', workspace_registry())
    # Filtering capabilities is a profile decision, not an LLM argument.
    enabled = ctx.config.get('tools')
    names = {t['function']['name'] for t in TOOLS}
    if enabled is not None and (not isinstance(enabled, list) or set(enabled) - names):
        raise ValueError('video 插件 tools 必须为已知工具名称数组')
    ctx.provide('workspace', lambda identity: host.state(identity))
    for schema in TOOLS:
        name = schema['function']['name']
        if enabled is None or name in enabled:
            ctx.tool(schema, lambda context, _name=name, **args: execute(host, context['project_id'], _name, args))
