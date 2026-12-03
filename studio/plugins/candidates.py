"""Agent access to the same candidate library and adoption used by the UI."""
from .. import candidates
from .video import function, ID, REV, TEXT

NAME = 'shot-candidates'
DESCRIPTION = '镜头候选版本查询与采用'
REQUIRES = ('workspace',)


def setup(ctx):
    app = ctx.host

    def list_takes(context, scene_id):
        with app.db() as con:
            project = app.project(con, context['project_id'])
            scene = next((s for s in project['scenes'] if s['id'] == scene_id), None)
            if scene is None:
                raise ValueError('分镜不存在')
            return dict(scene_id=scene_id, adopted_media_id=scene['media_id'],
                        candidates=candidates.list_for_project(con, project['id']).get(scene_id, []),
                        revision=project['revision'])

    def adopt(context, scene_id, media_id, revision):
        with app.db() as con:
            candidates.adopt(app, con, context['project_id'], scene_id, media_id, revision)
        return app.state(context['project_id'])['project']

    ctx.tool(function('list_scene_candidates', '列出当前分镜的候选版本、生成参数与已采用版本。参数不能证明画面质量，需用户预览判断。',
                      {'scene_id': ID}, ['scene_id']), list_takes)
    ctx.tool(function('adopt_scene_candidate', '用户明确选定版本后，将候选素材采用到时间线；不改生成提示词，保留有效裁切。',
                      {'scene_id': ID, 'media_id': TEXT, 'revision': REV},
                      ['scene_id', 'media_id', 'revision']), adopt)
    ctx.prompt('candidate-guidance', '一个分镜可有多个候选视频。首次生成自动采用，后续生成仅增加候选，不替换已采用素材。'
               '需要替换时先查询候选，由用户预览和选定后 adopt_scene_candidate；不能仅凭种子或提示词声称某版画面更好。')
