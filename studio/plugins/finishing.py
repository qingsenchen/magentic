"""Optional post-production tools, independent of story planning and generation."""
from .. import finishing
from .video import function, TEXT, REV
NAME = 'finishing-tools'
DESCRIPTION = '字幕、配乐音效与输出规格'
REQUIRES = ('workspace',)
NUMBER = {'type': 'number'}
CUE = dict(type='object', properties=dict(id=TEXT, start=NUMBER, end=NUMBER, text=TEXT), required=['id','start','end','text'], additionalProperties=False)
SOUND = dict(type='object', properties=dict(id=TEXT, asset_id=TEXT, start=NUMBER, trim_start=NUMBER, trim_end=NUMBER, volume=NUMBER, fade_in=NUMBER, fade_out=NUMBER, muted={'type':'boolean'}), required=['id','asset_id','start'], additionalProperties=False)
OUTPUT = dict(type='object', properties=dict(width={'type':'integer'}, height={'type':'integer'}, fps={'type':'integer'}, fit={'type':'string','enum':['contain','cover']}, burn_subtitles={'type':'boolean'}), additionalProperties=False)


def setup(ctx):
    app = ctx.host
    specs = [function('get_finishing', '读取独立字幕、配乐音效素材与片段、输出规格和项目 revision。'),
             function('set_subtitles', '用完整列表编辑独立字幕。时间单位秒；不要求先创建故事或制作方案。', dict(revision=REV, subtitles={'type':'array','items':CUE}), ['revision','subtitles']),
             function('import_subtitles', '从用户提供的 SRT 或 WebVTT 文本替换字幕，保留原始台词，不调用外部服务。', dict(revision=REV,text=TEXT), ['revision','text']),
             function('set_soundtrack', '编辑配乐或音效片段完整列表，引用当前项目已上传的 sound_assets ID；支持裁切、音量和淡入淡出。', dict(revision=REV,sounds={'type':'array','items':SOUND}), ['revision','sounds']),
             function('set_output_settings', '修改导出宽高、帧率、画面适配及是否烧录字幕。支持偶数宽高与24/25/30/50/60fps，不启动导出。', dict(revision=REV,output=OUTPUT), ['revision','output'])]
    def execute(context, name, args):
        with app.db() as con:
            identity = context['project_id']
            if name != 'get_finishing':
                p = app.project(con, identity); value = p['finishing']
                if name == 'set_subtitles': value['subtitles'] = args['subtitles']
                elif name == 'import_subtitles': value['subtitles'] = finishing.parse_subtitles(args['text'], app.uid)
                elif name == 'set_soundtrack': value['sounds'] = args['sounds']
                else: value['output'].update(args['output'])
                finishing.save(app, con, identity, dict(revision=args['revision'],finishing=value))
            return finishing.state(app, con, identity)
    for schema in specs:
        name = schema['function']['name']
        ctx.tool(schema, lambda context, _name=name, **args: execute(context, _name, args))
    ctx.prompt('finishing-guidance', '字幕、配乐、音效和输出设置为独立工具，不需要故事方案。先get_finishing读取项目revision与真实音频素材ID。文件上传由用户操作；不编造已上传素材或语音转录结果。')
