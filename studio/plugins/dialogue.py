"""IndexTTS dialogue editing and generation capabilities."""
from .. import audio
from ..references import ReferenceType, DIALOGUE_FIELDS
from .video import function, TEXT, REV
NAME = 'dialogue-workspace'
DESCRIPTION = 'IndexTTS 2.5 对白、参考音色与独立音轨工具'
REQUIRES = ('references',)
FIELDS = dict(title=TEXT, text=TEXT, voice_id=TEXT, language={'type':'string','enum':['ZH','EN','JA']},
              start={'type':'number'}, trim_start={'type':'number'}, trim_end={'type':'number'},
              volume={'type':'number'}, muted={'type':'boolean'})
TOOLS = [function('get_dialogue', '读取对白音轨、参考音色和语音后端状态。'),
         function('add_dialogue', '添加独立对白片段。起点以整片时间线秒数计算；需要已上传的参考音色才能生成。', dict(FIELDS, revision=REV), ['title','text','revision']),
         function('update_dialogue', '编辑对白、起点、裁切、音量或静音。修改文本、语言或音色后需要重新生成。', dict(FIELDS, clip_id=TEXT, revision=REV), ['clip_id','revision']),
         function('delete_dialogue', '删除指定对白片段，仅在用户要求删除时调用。', dict(clip_id=TEXT,revision=REV), ['clip_id','revision']),
         function('generate_dialogue', '将对白加入 IndexTTS 2.5 语音队列，仅在用户要求生成时调用。后端未配置会返回错误。', dict(clip_ids={'type':'array','items':TEXT}, revision=REV), ['clip_ids','revision'])]

def execute(app, identity, name, args):
    with app.db() as con:
        p = app.project(con, identity)
        if name == 'get_dialogue':
            audio.public_state(con, p)
            return dict(audio_clips=p['audio_clips'], revision=p['revision'], speech=audio.status(app, con),
                        voices=[dict(r) for r in con.execute('SELECT id,name,duration FROM voices')])
        if name == 'generate_dialogue':
            return dict(job_ids=audio.enqueue(app, con, identity, args['revision'], args['clip_ids']), status='queued')
        if name == 'add_dialogue':
            clip = dict(id=app.uid(), title='对白', text='', voice_id=None, language='ZH', start=0, trim_start=0, trim_end=5, volume=1, muted=False, asset_id=None)
            p['audio_clips'].append(clip)
        else:
            clip = next((c for c in p['audio_clips'] if c['id'] == args['clip_id']), None)
            if not clip:
                raise ValueError('当前项目无此对白')
        if name == 'delete_dialogue':
            p['audio_clips'].remove(clip)
        else:
            clip.update({k:v for k,v in args.items() if k in FIELDS})
        audio.save(app, con, identity, args['revision'], p['audio_clips'])
        return app.project(con, identity)

def setup(ctx):
    registry = ctx.require('references')
    ctx.defer(registry.register('dialogue', ReferenceType('audio_clips', DIALOGUE_FIELDS)))
    enabled = ctx.config.get('tools')
    if enabled is not None and (not isinstance(enabled, list) or set(enabled) - {t['function']['name'] for t in TOOLS}):
        raise ValueError('dialogue 插件 tools 需要已知工具名称数组')
    for schema in TOOLS:
        name = schema['function']['name']
        if enabled is None or name in enabled:
            ctx.tool(schema, lambda context, _name=name, **args: execute(ctx.host, context['project_id'], _name, args))
