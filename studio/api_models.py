"""Bind implemented media adapters to saved provider connections.

Cards and execution use the same registry. Credentials belong to the provider;
model settings contain only routing and generation options, never API keys.
"""
import json
import re
import time

from . import model_adapters, model_config


def initialize(con):
    con.execute('''CREATE TABLE IF NOT EXISTS api_model_options(
        provider_id TEXT NOT NULL,adapter_id TEXT NOT NULL,config TEXT NOT NULL,
        PRIMARY KEY(provider_id,adapter_id))''')


def identity(provider_id, adapter_id):
    return 'api:' + provider_id + ':' + adapter_id


def resolve(con, model_id, *, ready=True):
    match = re.fullmatch(r'api:([a-f0-9]{32,64}):([a-z0-9-]+)', model_id or '')
    if not match:
        raise ValueError('API 模型编号无效')
    provider_id, adapter_id = match.groups()
    provider = model_config.get_provider(con, provider_id)
    config = json.loads(provider['config'])
    spec = model_adapters.get(adapter_id)
    if spec not in model_adapters.for_provider(config):
        raise ValueError('此供应商的模型尚未适配')
    if ready and (not config['enabled'] or not provider['key_ref']):
        raise ValueError('请先配置并启用模型供应商')
    row = con.execute('SELECT config FROM api_model_options WHERE provider_id=? AND adapter_id=?', match.groups()).fetchone()
    options = json.loads(row['config']) if row else dict(duration_seconds=5, aspect_ratio='16:9')
    return provider, config, spec, options


def inventory(con):
    result = []
    for row in con.execute('SELECT * FROM model_providers ORDER BY updated,id'):
        provider = model_config.get_provider(con,row['id'])
        config = json.loads(provider['config'])
        for spec in model_adapters.for_provider(config):
            result.append(dict(model_adapters.card(spec), id=identity(row['id'], spec.id),
                               provider_id=row['id'], provider=config['name'], vendor=spec.vendor,
                               model_alias=next(m['alias'] for m in model_config.models_for(config) if m.get('adapter_id')==spec.id), ready=config['enabled'] and bool(row['key_ref']),
                               message='' if config['enabled'] and row['key_ref'] else '请配置并启用供应商'))
    return result


def video(con, model_id, *, validate=True):
    row, config, spec, options = resolve(con, model_id, ready=validate)
    if spec.kind != 'video' or spec.transport != 'moark-video':
        raise ValueError('视频适配器未实现')
    remote = dict(adapter_id=spec.id, provider=spec.vendor, provider_id=row['id'],
                  provider_name=config['name'], model=spec.model, api_base=config['base_url'],
                  key_ref=row['key_ref'], **options, task='t2va') if validate else None
    return dict(id=model_id, name=spec.model+' · '+config['name'], source='api', kind='video',
                capabilities=list(spec.capabilities), duration=options['duration_seconds'],
                remote=remote, local=None, provider=spec.vendor)


def save_options(con, model_id, body):
    _, _, spec, _ = resolve(con, model_id, ready=False)
    if spec.kind != 'video' or set(body) - {'duration_seconds', 'aspect_ratio'}:
        raise ValueError('模型参数无效')
    seconds, ratio = body.get('duration_seconds', 5), body.get('aspect_ratio', '16:9')
    if type(seconds) is not int or seconds not in (5, 6) or ratio not in ('16:9', '9:16', '1:1'):
        raise ValueError('视频时长或宽高比无效')
    provider_id, adapter_id = model_id.split(':')[1:]
    con.execute('INSERT OR REPLACE INTO api_model_options VALUES(?,?,?)',
                (provider_id, adapter_id, json.dumps(dict(duration_seconds=seconds, aspect_ratio=ratio))))
    # Invalidate outstanding plans; queued jobs retain their frozen recipe.
    from . import model_library
    for row in con.execute('SELECT id FROM projects').fetchall():
        if model_library.effective_id(None,con,row['id'])==model_id:
            con.execute('UPDATE projects SET revision=revision+1,updated=? WHERE id=?',(time.time(),row['id']))


def migrate_video_connection(con):
    """Register an existing H3 credential once without altering existing jobs."""
    row = con.execute('SELECT * FROM video_api_settings WHERE id=1').fetchone()
    if not row or not row['key_ref']:
        return
    marker = con.execute("SELECT 1 FROM api_model_migrations WHERE id='h3-connection'").fetchone()
    if marker:
        return
    from . import video_api
    provider_id = '6d6f61726b766964656f000000000001'
    config = dict(name='Moark Video', preset='moark', base_url=video_api.API_BASE,
                  enabled=True, protocol='openai-compatible')
    con.execute('INSERT OR IGNORE INTO model_providers VALUES(?,?,?,?)',
                (provider_id, json.dumps(config), row['key_ref'], time.time()))
    old = json.loads(row['config'])
    con.execute('INSERT OR IGNORE INTO api_model_options VALUES(?,?,?)',
                (provider_id, 'moark-h3', json.dumps({k: old.get(k, v) for k, v in
                 dict(duration_seconds=5, aspect_ratio='16:9').items()})))
    con.execute('UPDATE video_model_choices SET model_id=? WHERE model_id=?',
                (identity(provider_id, 'moark-h3'), 'api:moark-h3'))
    con.execute("INSERT INTO api_model_migrations VALUES('h3-connection')")


def migrate(con):
    con.execute('CREATE TABLE IF NOT EXISTS api_model_migrations(id TEXT PRIMARY KEY)')
    migrate_video_connection(con)
