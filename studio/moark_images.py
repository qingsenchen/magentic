"""Built-in Moark image catalog and credential configuration."""
import json

from . import model_config

API_BASE = 'https://api.moark.com/v1'
PROVIDER_ID = '6d6f61726b696d61676573000000000001'
MODELS = [
    dict(id='moark-z-image-turbo', name='z-image-turbo', model='z-image-turbo',
         operations=['generate'], capabilities=['text_to_image']),
    dict(id='moark-qwen-image-edit', name='qwen-image-edit', model='Qwen-Image-Edit',
         operations=['edit'], capabilities=['image_edit']),
    dict(id='moark-qwen-image-layered', name='qwen-image-layered', model='qwen-image-layered',
         operations=['layers'], capabilities=['image_layers']),
]


def specification(name):
    return next((m for m in MODELS if m['model'].casefold() == name.rsplit('/', 1)[-1].casefold()), None)


def operations(name):
    spec = specification(name)
    return spec['operations'] if spec else ['edit', 'inpaint', 'generate']


def public(con):
    row = con.execute('SELECT * FROM model_providers WHERE id=?', (PROVIDER_ID,)).fetchone()
    return dict(has_api_key=bool(row and row['key_ref']), updated=row['updated'] if row else None,
                enabled=bool(row and json.loads(row['config'])['enabled']), base_url=API_BASE)


def catalog():
    return [dict(id=m['id'], name=m['name'], kind='image', source='api', provider='Moark',
                 variant=m['model'], capabilities=m['capabilities']) for m in MODELS]


def inventory(con):
    config = public(con)
    return [dict(m, id='api:'+m['id'], kind='image', source='api', provider='Moark', variant=m['model'],
                 ready=config['has_api_key'] and config['enabled'],
                 message='' if config['has_api_key'] else '未配置密钥',
                 provider_id=PROVIDER_ID, model_alias=m['name'], operations=m['operations'])
            for m in MODELS]


def save(app, body):
    if not isinstance(body, dict) or set(body) - {'api_key', 'clear_api_key', 'updated'}:
        raise ValueError('图像 API 配置字段无效')
    with app.db() as con:
        old = public(con)
        if body.get('updated') != old['updated']:
            raise app.APIError(409, '供应商配置已更新，请重新选择后编辑')
        payload = dict(name='Moark Images', preset='moark', base_url=API_BASE, enabled=True,
                       models=[dict(alias=m['name'], model_name=m['model'], kind='image') for m in MODELS],
                       api_key=body.get('api_key', ''), clear_api_key=body.get('clear_api_key', False),
                       updated=old['updated'])
        identity = model_config.save(con, app.DATA, payload, PROVIDER_ID if old['updated'] is not None else None)
        # New providers normally receive a random ID; keep a stable catalog link.
        if old['updated'] is None:
            con.execute('UPDATE model_providers SET id=? WHERE id=?', (PROVIDER_ID, identity))
        result = public(con)
    with app.db() as con:
        model_config.cleanup_keys(con, app.DATA)
    return result
