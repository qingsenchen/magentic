"""Image-aware chat context and revision-checked canvas tools."""
import json
import time
from .. import image_editor
from ..references import ReferenceType
from .video import function, TEXT

NAME = 'image-workspace'
DESCRIPTION = '画布、图层和图像编辑对话'
REQUIRES = ('workspace', 'references', 'production')
REV = dict(type='integer', description='get_image_document 返回的 image_revision，与项目 revision 独立')
NUM = dict(type='number')
LAYER_FIELDS = ('id', 'type', 'name', 'visible', 'opacity', 'x', 'y', 'width', 'height',
                'angle', 'flipX', 'flipY', 'brightness', 'contrast', 'saturation',
                'text', 'fontSize', 'font', 'color')
PATCH = {key: NUM for key in ('x','y','width','height','angle','opacity','brightness','contrast','saturation','fontSize')}
PATCH.update({key: TEXT for key in ('name','text','color')})
PATCH.update({key: dict(type='boolean') for key in ('visible','flipX','flipY')})
PATCH['font'] = dict(type='string', enum=['sans-serif','serif','monospace'])
TOOLS = [
    function('get_image_document', '读取当前画布和图层参数；仅提供结构和文字，不代表已查看图像像素。'),
    function('update_image_layer', '修改指定图层的位置、尺寸、旋转、翻转、可见性、透明度、色彩参数或文字。只填写需修改的字段。opacity 为0～1；色彩参数100为原值。',
             dict(layer_id=TEXT, image_revision=REV, **PATCH), ['layer_id','image_revision']),
    function('add_image_text', '添加文字图层。坐标以画布像素计。',
             dict(image_revision=REV,text=TEXT,x=NUM,y=NUM,width=NUM,height=NUM,fontSize=NUM,color=TEXT),
             ['image_revision','text','x','y','width','height']),
    function('set_image_canvas', '修改画布尺寸或背景，不缩放图层。background 为十六进制颜色或 transparent。',
             dict(image_revision=REV,width=dict(type='integer'),height=dict(type='integer'),background=TEXT), ['image_revision']),
    function('delete_image_layer', '用户明确要求删除图层时，准备界面确认卡；确认前不删除。',
             dict(image_revision=REV,layer_id=TEXT), ['image_revision','layer_id']),
    function('prepare_image_edit', '在对话中准备图像任务；指定引用的图层或素材为处理对象，用户选择图像模型并确认后才提交生成。',
             dict(prompt=TEXT,operation=dict(type='string',enum=['edit','inpaint','generate','layers']),
                  source_kind=dict(type='string',enum=['canvas','image_layer','image_material']),source_id=TEXT), ['prompt','operation']),
]
COMMON = {'get_project','rename_project','request_user_input','get_production','handoff_agent'}


def layer_view(layer):
    return {key: layer[key] for key in LAYER_FIELDS if key in layer}


def snapshot(app, identity):
    value = image_editor.document(app, identity)
    with app.db() as con:
        project = app.project(con, identity)
    return dict(id=identity, name=project['name'], project_type='image', revision=project['revision'],
                image_revision=value['revision'], width=value['document']['width'], height=value['document']['height'],
                background=value['document']['background'], layers=[layer_view(l) for l in value['document']['layers']],
                materials=image_editor.library(app,identity)['files'])


def read(app, con, identity, revision):
    image_editor.require_project(app, con, identity)
    row = con.execute('SELECT revision,document FROM image_documents WHERE project_id=?',(identity,)).fetchone()
    if not row or revision != row['revision']:
        raise app.APIError(409, '图像已更新，请重新 get_image_document 后决定修改内容')
    return json.loads(row['document'])


def write(app, con, identity, revision, doc):
    image_editor.validate(con, identity, doc)
    result = con.execute('UPDATE image_documents SET document=?,revision=revision+1 WHERE project_id=? AND revision=?',
                         (json.dumps(doc,ensure_ascii=False),identity,revision))
    if result.rowcount != 1:
        raise app.APIError(409, '图像已更新，请重新读取')
    con.execute('UPDATE projects SET updated=? WHERE id=?',(time.time(),identity))
    return dict(image_revision=revision+1, image_changed=True)


def find(doc, identity):
    layer = next((l for l in doc['layers'] if l['id']==identity),None)
    if not layer:
        raise ValueError('图层不存在或不属于当前项目')
    return layer


def execute(app, identity, name, args):
    if name == 'get_image_document':
        return snapshot(app, identity)
    if name == 'prepare_image_edit':
        with app.db() as con:
            image_editor.require_project(app, con, identity)
        kind=args.get('source_kind','canvas')
        if kind not in ('canvas','image_layer','image_material'):
            raise ValueError('图像处理对象无效')
        if kind != 'canvas':
            view=snapshot(app,identity)
            items=view['layers' if kind=='image_layer' else 'materials']
            if not any(item['id']==args.get('source_id') for item in items):
                raise ValueError('引用元素已删除或不属于当前项目')
        return dict(image_edit_request=args, status='requires_image_review')
    revision=args['image_revision']
    with app.db() as con:
        doc=read(app,con,identity,revision)
        if name == 'update_image_layer':
            layer=find(doc,args['layer_id'])
            patch={k:v for k,v in args.items() if k in PATCH}
            if layer['type'] != 'text' and set(patch).intersection(('text','fontSize','font','color')):
                raise ValueError('此图层不是文字图层')
            layer.update(patch)
        elif name == 'add_image_text':
            doc['layers'].append(dict(id=app.uid(),type='text',name=args['text'][:100],visible=True,opacity=1,
                x=args['x'],y=args['y'],width=args['width'],height=args['height'],angle=0,flipX=False,flipY=False,
                brightness=100,contrast=100,saturation=100,text=args['text'],font='sans-serif',
                fontSize=args.get('fontSize',48),color=args.get('color','#ffffff'),
                sourceWidth=args['width'],sourceHeight=args['height']))
        elif name == 'set_image_canvas':
            doc.update({k:v for k,v in args.items() if k in ('width','height','background')})
        else:
            raise ValueError('未支持的图像工具')
        return write(app,con,identity,revision,doc)


def setup(ctx):
    app=ctx.host
    def allowed(identity, name):
        with app.db() as con:
            image=app.project(con,identity).get('project_type')=='image'
        image_names={t['function']['name'] for t in TOOLS}
        return (name in image_names or name in COMMON) if image else name not in image_names
    ctx.provide('image_chat', dict(snapshot=lambda identity:snapshot(app,identity),allowed=allowed))
    ctx.on('tools/pre-execute',lambda payload: enforce(payload,allowed))
    ctx.defer(ctx.require('references').register('image_layer',ReferenceType('layers',('id','type','name','x','y','width','height','visible','opacity'),title_field='name')))
    ctx.defer(ctx.require('references').register('image_material',ReferenceType('materials',('id','name','width','height'),title_field='name')))
    ctx.defer(ctx.require('references').register('image_canvas',ReferenceType(None,('id','name','width','height','image_revision'),title_field='name')))
    def describe(con,project,args):
        doc=read(app,con,project['id'],args['image_revision'])
        return dict(title='确认删除图层',items=[find(doc,args['layer_id'])['name']],detail='删除所选图层。')
    def remove(con,project,args):
        doc=read(app,con,project['id'],args['image_revision'])
        layer=find(doc,args['layer_id']);doc['layers'].remove(layer)
        return write(app,con,project['id'],args['image_revision'],doc)
    ctx.defer(ctx.require('production').register_action('delete_image_layer',describe,remove))
    for schema in TOOLS:
        name=schema['function']['name']
        ctx.tool(schema,lambda context,_name=name,**args:execute(app,context['project_id'],_name,args))
    ctx.prompt('image-guidance', '''当 project_type=image 时，仅使用图像工具与通用项目/提问工具，不使用视频、对白或制作方案工具。
先 get_image_document 读取当前图层与 image_revision；每次修改使用最新 image_revision，冲突时重新读取，不覆盖用户编辑。
图层按从底到顶排列。引用 image_layer 指定目标。项目上下文与图层只包含结构、参数和文字，不包含图像像素，不能声称已看过图片内容。
可直接调整图层、添加文字和修改画布；明确要求删除时调用 delete_image_layer 准备界面确认。
用户要求生成、修图、改风格、局部重绘或分层时，用 prepare_image_edit 在对话中准备图像任务，等待用户选择模型并确认；返回 requires_image_review 表示尚未提交生成，不能声称已生成。
按用户引用确定 source_kind 和 source_id：image_layer 为图层，image_material 为素材，image_canvas 或整幅画面为 canvas。不得忽略引用而处理整幅画面；多个目标需分别准备任务或先向用户确认。图像分层使用 layers 操作，提示词可为空。
局部重绘需要用户绘制蒙版或选区。普通对话使用文本模型，不将图像模型当成对话模型。''')


def enforce(payload, allowed):
    if not allowed(payload['context']['project_id'],payload['name']):
        raise ValueError('此工具不适用于当前项目类型')
