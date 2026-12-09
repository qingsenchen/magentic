"""Model catalog, installations and project routing, independent of inference engines.

Installation records can relocate weights and tune supported engine options. They
never introduce an executable, Python module or repository supplied by the client.
Those remain in the operator's trusted manifest. Jobs freeze resolved profiles.
"""
import json
from pathlib import Path
import re
import sys
import time
import uuid

from . import local_runtime, video_api, model_adapters, api_models
from .local_engines import ENGINES

API_H3 = 'api:moark-h3'
STARTUP = 'startup'
CATALOG = [
    dict(id='h3-nvfp4', name='MiniMax H3', engine='minimax_h3', kind='video', variant='NVFP4',
         source='modelscope', platforms=['linux-nvidia'], license_url='https://modelscope.cn/models/Comfy-Org/MiniMax-H3', homepage='https://modelscope.cn/models/Abiray/Minimax-H3-nvfp4-INT4-INT8-Convrot',
         components=[
             dict(repo='Abiray/Minimax-H3-nvfp4-INT4-INT8-Convrot', file='MiniMax_H3_FL2VA_pruned_nvfp4.safetensors', target='diffusion_models/MiniMax_H3_FL2VA_pruned_nvfp4.safetensors'),
             dict(repo='Comfy-Org/MiniMax-H3', file='text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', target='text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors'),
             dict(repo='Comfy-Org/MiniMax-H3', file='vae/minimax_h3_video_vae_fp16.safetensors', target='vae/minimax_h3_video_vae_fp16.safetensors'),
             dict(repo='Comfy-Org/MiniMax-H3', file='vae/minimax_h3_audio_vae_fp32.safetensors', target='vae/minimax_h3_audio_vae_fp32.safetensors'),
         ]),
] + [model_adapters.card(spec) for spec in model_adapters.ADAPTERS]


def initialize(con):
    api_models.initialize(con)
    con.executescript('''
    CREATE TABLE IF NOT EXISTS model_installations(
      id TEXT PRIMARY KEY,config TEXT NOT NULL,updated REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS video_model_choices(
      scope TEXT PRIMARY KEY,model_id TEXT NOT NULL,updated REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS model_downloads(
      id TEXT PRIMARY KEY,catalog_id TEXT NOT NULL,installation_id TEXT NOT NULL,status TEXT NOT NULL,
      components TEXT NOT NULL,error TEXT,created REAL NOT NULL,updated REAL NOT NULL);
    ''')


def profiles(app, con):
    result = dict(getattr(app, 'LOCAL_MODELS', {}))
    for row in con.execute('SELECT * FROM model_installations'):
        config = json.loads(row['config'])
        base = result.get(config['template_id'])
        if base is None and config['template_id']:
            continue
        if base is None:
            # A fixed built-in engine is safe to register, but may lack dependencies.
            base = dict(id='', name='', engine=config['engine'], kind=ENGINES[config['engine']]['kind'],
                        python=sys.executable, repo_path='', options={}, timeout=7200)
        result[row['id']] = dict(base, id=row['id'], name=config['name'], model_path=config['model_path'],
                                  options=config['options'])
    return result


def profile(app, con, identity):
    return profiles(app, con).get(identity)


def effective_id(app, con, project_id=None):
    scopes = ([project_id] if project_id else []) + ['workspace']
    for scope in scopes:
        row = con.execute('SELECT model_id FROM video_model_choices WHERE scope=?', (scope,)).fetchone()
        if row:
            return row['model_id']
    legacy = con.execute("SELECT model_id FROM local_bindings WHERE kind='video'").fetchone()
    if not legacy and video_api.config(con)['enabled']:
        migrated = con.execute("SELECT 1 FROM model_providers WHERE id='6d6f61726b766964656f000000000001'").fetchone()
        if migrated:return api_models.identity('6d6f61726b766964656f000000000001','moark-h3')
        if con.execute("SELECT 1 FROM api_model_migrations WHERE id='h3-connection'").fetchone():return STARTUP
    return 'local:' + legacy['model_id'] if legacy else API_H3 if video_api.config(con)['enabled'] else STARTUP


def resolve(app, con, project_id=None, model_id=None, validate=True):
    identity = model_id if model_id is not None else effective_id(app, con, project_id)
    if isinstance(identity, str) and identity.startswith('api:') and identity != API_H3:
        return api_models.video(con, identity, validate=validate)
    if identity == API_H3:
        if con.execute("SELECT 1 FROM api_model_migrations WHERE id='h3-connection'").fetchone():
            return api_models.video(con, api_models.identity('6d6f61726b766964656f000000000001','moark-h3'), validate=validate)
        remote = video_api.snapshot(con, require_enabled=False) if validate else None
        return dict(id=identity, name='MiniMax H3 · Moark', source='api', kind='video',
                    capabilities=video_api.CAPABILITIES, duration=video_api.config(con)['duration_seconds'],
                    remote=remote, local=None, provider='moark_h3')
    if isinstance(identity, str) and identity.startswith('local:'):
        value = profile(app, con, identity[6:])
        if not value or value['kind'] != 'video':
            raise ValueError('视频模型未注册，请重新选择')
        if validate:
            ok, message = local_runtime.configured(value)
            if not ok:
                raise ValueError(message)
        return dict(id=identity, name=value['name'], source='local', kind='video',
                    capabilities=ENGINES[value['engine']]['capabilities'], duration=local_runtime.video_duration(value),
                    local=json.loads(json.dumps(value)), remote=None, provider='local')
    if identity != STARTUP:
        raise ValueError('未知视频模型')
    return dict(id=STARTUP, name=app.SETTINGS.get('provider', 'demo'), source='startup', kind='video',
                capabilities=app.SETTINGS['generator_capabilities'], duration=5, local=None, remote=None,
                provider=app.SETTINGS.get('provider','demo'))


def public_selection(app, con, project_id):
    try:
        value = resolve(app, con, project_id, validate=False)
    except ValueError as error:
        return dict(id=effective_id(app, con, project_id), name='未注册的模型', source='local', ready=False,
                    error=str(error), capabilities=[], duration=5, provider='local')
    result = {key: value[key] for key in ('id','name','source','kind','capabilities','duration','provider')}
    result['paid'] = value['source'] == 'api'
    if value['local']:
        result['ready'], result['error'] = local_runtime.configured(value['local'])
    else:
        if value['source'] != 'api':
            result['ready'] = value['provider'] != 'local'
        elif value['id'] == API_H3:
            result['ready'] = bool(video_api.config(con)['key_ref'])
        else:
            provider, connection, _, _ = api_models.resolve(con, value['id'], ready=False)
            result['ready'] = bool(provider['key_ref'] and connection['enabled'])
        result['error'] = '' if result['ready'] else '请配置模型'
    row = con.execute('SELECT model_id FROM video_model_choices WHERE scope=?', (project_id,)).fetchone()
    result['project_default'] = row['model_id'] if row else None
    return result


def choose(app, con, project_id, body):
    p = app.project(con, project_id)
    if type(body.get('workspace_default',False)) is not bool:
        raise ValueError('默认模型设置无效')
    if body.get('revision') != p['revision']:
        raise app.APIError(409, '项目已更新，请刷新后重试')
    identity = body.get('model_id')
    if identity is None:
        con.execute('DELETE FROM video_model_choices WHERE scope=?', (project_id,))
    else:
        resolve(app, con, project_id, identity)
        con.execute('INSERT OR REPLACE INTO video_model_choices VALUES(?,?,?)', (project_id, identity, time.time()))
    if body.get('workspace_default') is True:
        # Inherited defaults change the next generation too. Invalidate pending
        # approvals in those projects without touching frozen queued tasks.
        con.execute('''UPDATE projects SET revision=revision+1,updated=? WHERE id!=?
            AND id NOT IN (SELECT scope FROM video_model_choices WHERE scope!='workspace')''',
                    (time.time(),project_id))
        if identity is None:
            con.execute("DELETE FROM video_model_choices WHERE scope='workspace'")
        else:
            con.execute('INSERT OR REPLACE INTO video_model_choices VALUES(?,?,?)', ('workspace', identity, time.time()))
    con.execute('UPDATE projects SET revision=revision+1,updated=? WHERE id=?', (time.time(), project_id))


def install(app, con, body, *, managed_path=None):
    if not isinstance(body, dict) or set(body) - {'id','updated','template_id','engine','name','model_path','options'}:
        raise ValueError('模型配置字段无效')
    templates = getattr(app, 'LOCAL_MODELS', {})
    template_id = body.get('template_id', '')
    if not isinstance(template_id,str):
        raise ValueError('推理环境编号无效')
    base = templates.get(template_id)
    if not base:
        raise ValueError('请先由管理员配置推理环境')
    engine = base['engine'] if base else body.get('engine')
    if not isinstance(engine,str):
        raise ValueError('推理引擎无效')
    if engine not in ENGINES or ENGINES[engine]['kind'] != 'video' or (template_id and not base):
        raise ValueError('请选择已支持的视频引擎或环境')
    name = body.get('name', 'MiniMax H3' if engine == 'minimax_h3' else 'Wan')
    path = str(managed_path) if managed_path else body.get('model_path')
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 100:
        raise ValueError('模型名称需要 1～100 字')
    if not isinstance(path, str) or '\x00' in path or not Path(path).expanduser().is_absolute():
        raise ValueError('权重目录需要绝对路径')
    if not managed_path and not Path(path).expanduser().is_dir():
        raise ValueError('权重目录不存在')
    options = body.get('options', dict(base['options']) if base else {})
    # Reuse the engine's complete manifest validator; no arbitrary executable fields.
    candidate = dict(id='validate', name=name.strip(), engine=engine, model_path=path, options=options)
    if base:
        candidate.update(python=base['python'], repo_path=base['repo_path'], timeout=base['timeout'])
    import tempfile
    with tempfile.TemporaryDirectory() as temp:
        manifest = Path(temp) / 'manifest.json'
        manifest.write_text(json.dumps(dict(version=1, models=[candidate])))
        validated = local_runtime.load_manifest(manifest)['validate']
    identity = body.get('id') or uuid.uuid4().hex
    if not isinstance(identity,str) or not re.fullmatch(r'[a-f0-9]{32}',identity):
        raise ValueError('模型编号无效')
    old = con.execute('SELECT * FROM model_installations WHERE id=?', (identity,)).fetchone()
    if body.get('id') and (not old or body.get('updated') != old['updated']):
        raise app.APIError(409, '模型配置已更新，请重新打开')
    config = dict(name=validated['name'], engine=engine, template_id=template_id, model_path=validated['model_path'],
                  options=options, managed=bool(managed_path) or bool(old and json.loads(old['config']).get('managed')))
    if old:
        if con.execute("SELECT 1 FROM local_runs WHERE model_id=? AND status IN ('starting','running','stopping')",(identity,)).fetchone():
            raise app.APIError(409,'请先结束模型运行再编辑配置')
        for row in con.execute("SELECT id FROM local_runs WHERE model_id=? AND operation='check'",(identity,)):
            con.execute("UPDATE local_runs SET status='cancelled',error='模型配置已修改，请重新检查' WHERE id=? AND status NOT IN ('starting','running','stopping')",(row['id'],))
        previous = json.loads(old['config'])
        if previous.get('managed') and config['model_path'] != previous['model_path']:
            raise ValueError('受管理权重目录不能修改')
        # Editing a template beneath another installation is not supported.
        if any(json.loads(r['config']).get('template_id') == identity for r in con.execute('SELECT config FROM model_installations')):
            raise ValueError('模型被其他配置用作环境，请先解除引用')
    con.execute('INSERT OR REPLACE INTO model_installations VALUES(?,?,?)', (identity, json.dumps(config), time.time()))
    return identity


def remove(app, con, identity):
    row = con.execute('SELECT * FROM model_installations WHERE id=?', (identity,)).fetchone()
    if not row:
        raise ValueError('管理员清单中的模型请从清单移除')
    for job in con.execute("SELECT snapshot FROM jobs WHERE status IN ('queued','running')"):
        if json.loads(job['snapshot']).get('local_model', {}).get('id') == identity:
            raise app.APIError(409, '模型仍有排队或运行任务')
    if con.execute("SELECT 1 FROM local_runs WHERE model_id=? AND status IN ('starting','running','stopping')", (identity,)).fetchone():
        raise app.APIError(409, '请先停止模型运行')
    if con.execute("SELECT 1 FROM model_downloads WHERE installation_id=? AND status IN ('queued','downloading','verifying','paused')", (identity,)).fetchone():
        raise app.APIError(409, '请先取消下载')
    if any(json.loads(r['config']).get('template_id') == identity for r in con.execute('SELECT config FROM model_installations')):
        raise ValueError('模型被其他配置用作环境')
    con.execute('''UPDATE projects SET revision=revision+1,updated=? WHERE id IN
        (SELECT scope FROM video_model_choices WHERE model_id=?)''',(time.time(),'local:'+identity))
    if con.execute("SELECT 1 FROM video_model_choices WHERE scope='workspace' AND model_id=?", ('local:'+identity,)).fetchone():
        con.execute('''UPDATE projects SET revision=revision+1,updated=? WHERE id NOT IN
            (SELECT scope FROM video_model_choices WHERE scope!='workspace')''',(time.time(),))
    con.execute('DELETE FROM model_installations WHERE id=?', (identity,))
    con.execute('DELETE FROM video_model_choices WHERE model_id=?', ('local:'+identity,))
    con.execute('DELETE FROM local_bindings WHERE model_id=?', (identity,))
    # Unregister only. Imported directories and interrupted downloads remain intact.


def inventory(app, project_id=None):
    with app.db() as con:
        local_runtime.reconcile(app, con)
        if project_id:
            app.project(con, project_id)
        all_profiles = profiles(app, con)
        registrations = {row['id']: dict(row) for row in con.execute('SELECT * FROM model_installations')}
        runs = [dict(r) for r in con.execute('SELECT id,model_id,kind,operation,status,created,finished,error FROM local_runs ORDER BY created DESC LIMIT 100')]
        models = []
        for p in all_profiles.values():
            ok, message = local_runtime.configured(p)
            latest_check = next((r for r in runs if r['model_id'] == p['id'] and r['operation'] == 'check'), None)
            config = json.loads(registrations[p['id']]['config']) if p['id'] in registrations else None
            components = []
            if p['engine'] == 'minimax_h3':
                for key, relative in local_runtime.H3_COMPONENTS.items():
                    path = Path(p['model_path']) / relative
                    components.append(dict(name=key, path=relative, exists=path.is_file(), size=path.stat().st_size if path.is_file() else 0))
            size = sum(c['size'] for c in components)
            models.append(dict(size=size, id='local:'+p['id'], local_id=p['id'], name=p['name'], kind=p['kind'], source='local',
                               variant='NVFP4' if p['engine']=='minimax_h3' else p['options'].get('dtype',''), engine=p['engine'],
                               capabilities=ENGINES[p['engine']]['capabilities'], ready=ok, message=message,
                               model_path=p['model_path'], options=p['options'], components=components, check=latest_check,
                               editable=config is not None, managed=bool(config and config['managed']),
                               template_id=config['template_id'] if config else p['id'],
                               updated=registrations[p['id']]['updated'] if config else None))
        remote = video_api.public(con)
        models.extend(api_models.inventory(con))
        if app.SETTINGS['provider'] != 'local':models.append(dict(id=STARTUP, name='演示' if app.SETTINGS['provider']=='demo' else '启动时配置的后端',
                           source='startup', kind='video', variant=app.SETTINGS['provider'],
                           ready=app.SETTINGS['provider']!='local', capabilities=app.SETTINGS['generator_capabilities']))
        downloads = [dict(r) for r in con.execute('SELECT * FROM model_downloads ORDER BY created DESC LIMIT 30')]
        for d in downloads:
            d['components'] = json.loads(d['components'])
            d['total'] = sum(c.get('size',0) for c in d['components'])
            d['completed'] = sum(c.get('completed',0) for c in d['components'])
        return dict(models=models, catalog=CATALOG, runs=runs, downloads=downloads,
                    selection=public_selection(app, con, project_id) if project_id else None,
                    workspace_default=effective_id(app, con), api=remote)


def dispatch(handler, app, method, path, query):
    match_api = re.fullmatch(r'/api/model-library/api/(api:[a-f0-9]{32,64}:[a-z0-9-]+)', path)
    if match_api and method in ('GET', 'PUT'):
        with app.db() as con:
            if method == 'PUT':
                api_models.save_options(con, match_api[1], handler.body())
            row, config, spec, options = api_models.resolve(con, match_api[1], ready=False)
            result = dict(model_id=match_api[1], provider_id=row['id'], adapter_id=spec.id,
                          provider_name=config['name'], kind=spec.kind, options=options)
        handler.json_response(result)
        return True
    if path == '/api/model-library' and method == 'GET':
        handler.json_response(inventory(app, query.get('project', [None])[0]))
        return True
    match = re.fullmatch(r'/api/projects/([a-f0-9]{32})/video-model', path)
    if match and method == 'PUT':
        body = handler.body()
        with app.db() as con:
            choose(app, con, match[1], body)
        handler.json_response(app.state(match[1]))
        return True
    if path == '/api/model-library/download' and method == 'POST':
        from . import model_downloads
        handler.json_response(dict(id=model_downloads.start(app, handler.body())), 202)
        return True
    download_match = re.fullmatch(r'/api/model-library/downloads/([a-f0-9]{32})/(pause|resume|cancel)', path)
    if download_match and method == 'POST':
        from . import model_downloads
        handler.body()
        model_downloads.action(app, download_match[1], download_match[2])
        handler.json_response(dict(ok=True))
        return True
    if path == '/api/model-library/install' and method == 'POST':
        body = handler.body()
        with app.db() as con:
            identity = install(app, con, body)
        handler.json_response(dict(id=identity), 201)
        return True
    match = re.fullmatch(r'/api/model-library/installations/([a-f0-9]{32})', path)
    if match and method == 'DELETE':
        handler.body()
        with app.db() as con:
            remove(app, con, match[1])
        handler.json_response(dict(ok=True))
        return True
    return False
