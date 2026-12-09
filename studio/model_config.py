"""Agent model registry: provider metadata in SQLite, credentials in private files.

Inspired by auto-coder's provider / model alias / api_key_path separation;
implemented independently without importing its code or credentials.
"""
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from .agents import ROLES
from . import usage

DEFAULT_PRESET = 'deepseek'
# Curated order for common usage, independent of the new-provider default.
# This is a product ordering, not a live market-share ranking.
PRESETS = [
    {'id': 'deepseek', 'name': 'DeepSeek', 'base_url': 'https://api.deepseek.com/v1',
     'models': [{'alias': 'flash', 'model_name': 'deepseek-flash'},
                {'alias': 'pro', 'model_name': 'deepseek-v4-pro'}]},
    {'id': 'openai', 'name': 'OpenAI', 'base_url': 'https://api.openai.com/v1', 'models': []},
    {'id': 'openrouter', 'name': 'OpenRouter', 'base_url': 'https://openrouter.ai/api/v1', 'models': []},
    {'id': 'siliconflow', 'name': '硅基流动', 'base_url': 'https://api.siliconflow.cn/v1', 'models': []},
    {'id': 'volcano', 'name': '火山方舟', 'base_url': 'https://ark.cn-beijing.volces.com/api/v3', 'models': []},
    {'id': 'moark', 'name': 'Moark', 'base_url': 'https://api.moark.com/v1', 'models': []},
    {'id': 'local', 'name': '本地兼容服务', 'base_url': 'http://127.0.0.1:8000/v1', 'models': []},
    {'id': 'custom', 'name': '自定义兼容接口', 'base_url': '', 'models': []},
]


def initialize(con):
    con.executescript('''
    CREATE TABLE IF NOT EXISTS model_providers(
        id TEXT PRIMARY KEY, config TEXT NOT NULL, key_ref TEXT, updated REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_model_settings(
        id INTEGER PRIMARY KEY CHECK(id=1), config TEXT NOT NULL);
    INSERT OR IGNORE INTO agent_model_settings VALUES(1, '{"default":null,"roles":{}}');
    CREATE TABLE IF NOT EXISTS provider_text_models(provider_id TEXT PRIMARY KEY,models TEXT NOT NULL);
    ''')
    # Existing text aliases remain usable; connections no longer store model data.
    for row in con.execute('SELECT id,config FROM model_providers').fetchall():
        config = json.loads(row['config'])
        if 'models' in config:
            models = config.pop('models')
            con.execute('INSERT OR IGNORE INTO provider_text_models VALUES(?,?)', (row['id'], json.dumps(models)))
            con.execute('UPDATE model_providers SET config=? WHERE id=?', (json.dumps(config), row['id']))


def validated(payload):
    def text(name, limit, default=''):
        value = payload.get(name, default)
        if not isinstance(value, str) or len(value) > limit:
            raise ValueError(f'{name} 格式或长度无效')
        return value.strip()
    name = text('name', 80)
    if not name:
        raise ValueError('请填写供应商名称')
    base = text('base_url', 2048).rstrip('/')
    try:
        url = urllib.parse.urlsplit(base)
        port = url.port
    except ValueError:
        raise ValueError('接口地址格式无效') from None
    if (url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password
            or url.query or url.fragment or re.search(r'[\s\x00-\x1f\x7f]', base)):
        raise ValueError('接口地址需要 http(s) URL，不能包含账号、密钥、查询参数或锚点')
    if port is not None and not 1 <= port <= 65535:
        raise ValueError('接口端口无效')
    if type(payload.get('enabled', True)) is not bool:
        raise ValueError('启用状态格式无效')
    preset = text('preset', 32, 'custom')
    if preset not in {p['id'] for p in PRESETS}:
        raise ValueError('未知供应商预设')
    models = payload.get('models', [])
    if not isinstance(models, list) or len(models) > 100:
        raise ValueError('每个供应商最多配置 100 个模型')
    clean, aliases = [], set()
    for item in models:
        if not isinstance(item, dict):
            raise ValueError('模型格式无效')
        alias, model = item.get('alias', ''), item.get('model_name', '')
        if not isinstance(alias, str) or not re.fullmatch(r'[A-Za-z0-9_.\-/]{1,80}', alias):
            raise ValueError('模型别名需为 1～80 位字母、数字或 _ . - /')
        if alias in aliases:
            raise ValueError('同一供应商中的模型别名不能重复')
        if not isinstance(model, str) or not model.strip() or len(model) > 256 or re.search(r'[\x00-\x1f\x7f]', model):
            raise ValueError('请填写有效的实际模型名')
        tokens = item.get('max_output_tokens', 4096)
        if type(tokens) is not int or not 1 <= tokens <= 1048576:
            raise ValueError('最大输出 token 数应为 1～1048576')
        reasoning = item.get('is_reasoning', False)
        if type(reasoning) is not bool:
            raise ValueError('推理模型设置格式无效')
        aliases.add(alias)
        kind=item.get('kind','text')
        if kind not in ('text','image'):raise ValueError('模型类型无效')
        entry=dict(alias=alias, model_name=model.strip(), max_output_tokens=tokens, is_reasoning=reasoning)
        if kind=='image':entry['kind']='image'
        clean.append(entry)
    return dict(name=name, base_url=base, preset=preset, protocol='openai-compatible',
                enabled=payload.get('enabled', True), models=clean)


def models_for(provider):
    """Text configurations and implemented media adapters share selection references."""
    from . import model_adapters
    text = [m for m in provider.get('models', []) if m.get('kind', 'text') == 'text']
    media = [dict(alias=next((m['alias'] for m in provider.get('models',[]) if m.get('kind')==a.kind and m['model_name']==a.model),a.id), model_name=a.model, kind=a.kind, adapter_id=a.id,
                  max_output_tokens=4096, is_reasoning=False)
             for a in model_adapters.for_provider(provider)]
    return text + media


def get_provider(con, identity):
    row = con.execute('SELECT * FROM model_providers WHERE id=?', (identity,)).fetchone()
    if row is None:
        raise ValueError('模型供应商不存在')
    result = dict(row)
    config = json.loads(result['config'])
    models = con.execute('SELECT models FROM provider_text_models WHERE provider_id=?',(identity,)).fetchone()
    if models: config['models'] = json.loads(models[0])
    config.setdefault('models', [])
    result['config'] = json.dumps(config)
    return result


def public(row):
    return dict(json.loads(row['config']), id=row['id'], has_api_key=bool(row['key_ref']), updated=row['updated'])


def list_config(con):
    rows = [get_provider(con,r['id']) for r in con.execute('SELECT id FROM model_providers ORDER BY updated,id')]
    providers = [dict(public(r),available_models=models_for(json.loads(r['config']))) for r in rows]
    settings = json.loads(con.execute('SELECT config FROM agent_model_settings WHERE id=1').fetchone()[0])
    return dict(providers=providers, settings=settings, presets=PRESETS, default_preset=DEFAULT_PRESET, roles=ROLES)


def secret_dir(data):
    directory = data / 'credentials'
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    directory.chmod(0o700)
    return directory


def read_key(data, row):
    try:
        return (data / 'credentials' / row['key_ref']).read_text() if row['key_ref'] else ''
    except OSError:
        raise ValueError('密钥文件不可用，请重新配置密钥') from None


def save(con, data, payload, identity=None):
    old = get_provider(con, identity) if identity else None
    # Connections may be edited without rewriting independently managed models.
    if 'models' not in payload:
        previous = json.loads(old['config']) if old else None
        initial = next((p['models'] for p in PRESETS if p['id'] == payload.get('preset')), [])
        payload = dict(payload, models=previous.get('models', []) if previous else initial)
    config = validated(payload)
    if old and payload.get('updated') != old['updated']:
        raise ValueError('供应商配置已更新，请重新选择后编辑')
    key = payload.get('api_key', '')
    clear = payload.get('clear_api_key', False)
    if not isinstance(key, str) or len(key) > 8192 or re.search(r'[\s\x00-\x1f\x7f]', key):
        raise ValueError('API Key 不能包含空格或换行，最多 8192 字符')
    if type(clear) is not bool or (clear and key):
        raise ValueError('清除密钥与填写新密钥不能同时使用')
    key_ref = old['key_ref'] if old else None
    if key_ref and not key and not clear and config['base_url'] != json.loads(old['config'])['base_url']:
        raise ValueError('修改接口地址时，请重新填写密钥或勾选清除密钥，避免将原密钥发送到新地址')
    new_ref = None
    if key:
        new_ref = uuid.uuid4().hex + '.key'
        directory = secret_dir(data)
        with open(directory / new_ref, 'x', encoding='utf-8', opener=lambda p, flags: os.open(p, flags, 0o600)) as file:
            file.write(key)
        key_ref = new_ref
    elif clear:
        key_ref = None
    identity = identity or uuid.uuid4().hex
    try:
        con.execute('INSERT INTO model_providers VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET config=excluded.config,key_ref=excluded.key_ref,updated=excluded.updated',
                    (identity, json.dumps({k:v for k,v in config.items() if k!='models'}, ensure_ascii=False), key_ref, time.time()))
        con.execute('INSERT OR REPLACE INTO provider_text_models VALUES(?,?)',(identity,json.dumps(config['models'])))
        prune_settings(con)
        settings = json.loads(con.execute('SELECT config FROM agent_model_settings WHERE id=1').fetchone()[0])
        # Saving the first usable provider completes chat setup in one step.
        # An existing default and specialist bindings remain the user's choices.
        chat_models=[m for m in config['models'] if m.get('kind','text')=='text']
        if settings.get('default') is None and config['enabled'] and chat_models:
            model = next((m for m in chat_models if not m['is_reasoning']), chat_models[0])
            save_settings(con, {'default': {'provider_id': identity, 'model_alias': model['alias']},
                                'roles': settings.get('roles', {})})
    except BaseException:
        if new_ref:
            (data / 'credentials' / new_ref).unlink(missing_ok=True)
        raise
    # Caller cleans orphan keys only after the surrounding transaction commits.
    return identity


def cleanup_keys(con, data):
    referenced = {r[0] for r in con.execute('SELECT key_ref FROM model_providers WHERE key_ref IS NOT NULL')}
    if con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='image_ai_requests'").fetchone():
        referenced.update(r[0] for r in con.execute("SELECT r.key_ref FROM image_ai_requests r JOIN jobs j ON j.id=r.job_id WHERE r.key_ref IS NOT NULL AND j.status IN ('queued','running')"))
    if 'snapshot' in {r[1] for r in con.execute('PRAGMA table_info(jobs)')}:
        for row in con.execute("SELECT snapshot FROM jobs WHERE status IN ('queued','running')"):
            snapshot = json.loads(row[0])
            if isinstance(snapshot, dict):
                reference = snapshot.get('remote_video', {}).get('key_ref')
                if reference: referenced.add(reference)
    directory = data / 'credentials'
    if directory.is_dir():
        for path in directory.glob('*.key'):
            if path.name not in referenced:
                path.unlink(missing_ok=True)


def valid_selection(con, choice, kind=None):
    if choice is None:
        return None
    if not isinstance(choice, dict) or set(choice) != {'provider_id', 'model_alias'}:
        raise ValueError('模型选择格式无效')
    if not all(isinstance(choice[k], str) for k in ('provider_id', 'model_alias')):
        raise ValueError('模型选择格式无效')
    row = get_provider(con, choice['provider_id'])
    provider = json.loads(row['config'])
    models = models_for(provider)
    if not provider['enabled'] or choice['model_alias'] not in {m['alias'] for m in models}:
        raise ValueError('请选择已启用供应商中的有效模型')
    if kind and next(m for m in models if m['alias']==choice['model_alias']).get('kind','text')!=kind:
        raise ValueError('请选择匹配任务类型的模型')
    return dict(provider_id=choice['provider_id'], model_alias=choice['model_alias'])


def save_settings(con, payload):
    roles = payload.get('roles', {})
    if not isinstance(roles, dict) or set(roles) - {r['id'] for r in ROLES}:
        raise ValueError('Agent 角色无效')
    config = {'default': valid_selection(con, payload.get('default'),kind='text'),
              'roles': {role: valid_selection(con, roles.get(role),kind='text') for role in [r['id'] for r in ROLES]}}
    con.execute('UPDATE agent_model_settings SET config=? WHERE id=1', (json.dumps(config),))


def prune_settings(con):
    config = json.loads(con.execute('SELECT config FROM agent_model_settings WHERE id=1').fetchone()[0])
    def keep(choice):
        try:
            return valid_selection(con, choice, kind='text')
        except ValueError:
            return None
    config['default'] = keep(config.get('default'))
    config['roles'] = {k: keep(v) for k, v in config.get('roles', {}).items()}
    con.execute('UPDATE agent_model_settings SET config=? WHERE id=1', (json.dumps(config),))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def remote(data, row, suffix, payload=None, timeout=20, on_delta=None):
    config = json.loads(row['config'])
    identity = usage.begin(data, source='api', kind='text' if suffix == '/chat/completions' else 'request',
                           provider_id=row['id'], provider_name=config['name'],
                           model=payload.get('model') if isinstance(payload, dict) else None,
                           operation='model_list' if suffix == '/models' else 'chat_completion')
    telemetry = {}
    try:
        response = _remote(data, row, suffix, payload, timeout, telemetry, on_delta)
    except BaseException as exc:
        usage.finish(data, identity, 'failed', http_status=telemetry.get('status'),
                     error_code='http_error' if telemetry.get('status', 0) >= 400 else type(exc).__name__)
        raise
    usage.finish(data, identity, 'complete', response=response, http_status=telemetry.get('status'))
    return response


def _remote(data, row, suffix, payload, timeout, telemetry, on_delta=None):
    config = json.loads(row['config'])
    if not config['enabled']:
        raise ValueError('请先启用供应商')
    key = read_key(data, row)
    headers = {'Accept': 'text/event-stream' if on_delta else 'application/json', 'Content-Type': 'application/json'}
    if key:
        headers['Authorization'] = 'Bearer ' + key
    request = urllib.request.Request(config['base_url'] + suffix,
                                     data=json.dumps(payload).encode() if payload is not None else None,
                                     headers=headers)
    # Disable ambient proxy configuration for predictable localhost behavior. Use system proxy for external endpoints.
    handlers = [NoRedirect()]
    if urllib.parse.urlsplit(config['base_url']).hostname in ('localhost', '127.0.0.1', '::1'):
        handlers.append(urllib.request.ProxyHandler({}))
    try:
        with urllib.request.build_opener(*handlers).open(request, timeout=timeout) as response:
            telemetry['status'] = response.status
            if on_delta and 'text/event-stream' in response.headers.get('Content-Type',''):
                return read_stream(response,on_delta)
            raw = response.read(2_000_001)
            if len(raw) > 2_000_000:
                raise ValueError('供应商响应过大，请检查接口地址')
            return json.loads(raw)
    except urllib.error.HTTPError as exc:
        telemetry['status'] = exc.code
        exc.close()
        # Never reflect remote bodies: they can contain API keys, prompts or upstream internals.
        messages = {401: '密钥无效或未提供', 403: '无访问权限', 404: '接口或模型不存在',
                    429: '额度不足或请求频率受限'}
        raise ValueError(f'供应商返回 HTTP {exc.code}：{messages.get(exc.code, "请求失败，请检查接口配置")}') from None
    except (OSError, TimeoutError):
        raise ValueError('连接失败或超时，请检查接口地址、网络和本地服务') from None
    except (json.JSONDecodeError, UnicodeError):
        raise ValueError('供应商未返回有效 JSON，请检查接口地址是否包含正确的 API 路径') from None


def discover(data, row):
    response = remote(data, row, '/models')
    entries = response.get('data') if isinstance(response, dict) else None
    if not isinstance(entries, list):
        raise ValueError('模型列表格式无效；可直接手动填写模型名')
    ids = sorted({entry['id'] for entry in entries if isinstance(entry, dict)
                  and isinstance(entry.get('id'), str) and 0 < len(entry['id']) <= 256})
    return {'models': ids[:1000]}


def test_connection(data, row, alias):
    config = json.loads(row['config'])
    model = next((m for m in config['models'] if m['alias'] == alias), None)
    if not model:
        raise ValueError('请选择已保存的模型进行测试')
    start = time.monotonic()
    response = remote(data, row, '/chat/completions', {
        'model': model['model_name'], 'messages': [{'role': 'user', 'content': 'Reply with OK.'}],
        'stream': False, 'max_tokens': min(model['max_output_tokens'], 256),
    })
    choices = response.get('choices') if isinstance(response, dict) else None
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict) or not isinstance(choices[0].get('message'), dict):
        raise ValueError('接口可达，但响应不符合 Chat Completions 格式')
    message = choices[0]['message']
    if not any(isinstance(message.get(k), str) and message[k] for k in ('content', 'reasoning_content')):
        raise ValueError('接口响应为空，请检查模型名或输出 token 限额')
    return dict(ok=True, model=model['model_name'], latency_ms=round((time.monotonic()-start)*1000),
                message='模型调用成功')


def read_stream(response, on_delta):
    """Assemble a bounded OpenAI SSE response, including fragmented tool arguments."""
    message = {'role':'assistant','content':''}
    calls, event_lines, total, finish, done, counters = {}, [], 0, None, False, None
    def consume(raw):
        nonlocal finish,done,counters
        if raw.strip() == '[DONE]':
            done=True
            return
        value=json.loads(raw)
        if not isinstance(value,dict) or value.get('error'):
            raise ValueError('模型流式回复失败，请检查模型服务')
        if isinstance(value.get('usage'),dict):counters=value['usage']
        for choice in value.get('choices',[]):
            if choice.get('index',0)!=0:continue
            delta=choice.get('delta',choice.get('message',{}))
            content=delta.get('content')
            if isinstance(content,str) and content:
                message['content']+=content
                on_delta(content)
            reasoning=delta.get('reasoning_content')
            if isinstance(reasoning,str):message['reasoning_content']=message.get('reasoning_content','')+reasoning
            for item in delta.get('tool_calls') or []:
                index=item.get('index',0)
                if type(index) is not int or not 0<=index<24:raise ValueError('模型工具调用格式无效')
                target=calls.setdefault(index,{'id':'','type':'function','function':{'name':'','arguments':''}})
                if item.get('id'):target['id']+=item['id']
                for key in ('name','arguments'):
                    fragment=item.get('function',{}).get(key)
                    if fragment is not None:
                        if not isinstance(fragment,str):raise ValueError('模型工具调用格式无效')
                        target['function'][key]+=fragment
            if choice.get('finish_reason') is not None:finish=choice['finish_reason']
    while True:
        raw=response.readline(2_000_001)
        if not raw:break
        total+=len(raw)
        if total>2_000_000:raise ValueError('供应商响应过大，请检查接口地址')
        line=raw.decode('utf-8').rstrip('\r\n')
        if not line:
            if event_lines:consume('\n'.join(event_lines));event_lines=[]
            if done:break
        elif line.startswith('data:'):event_lines.append(line[5:].lstrip(' '))
    if event_lines:consume('\n'.join(event_lines))
    if not done and finish is None:raise ValueError('模型回复中断，已收到的文字已保留，请重试')
    if calls:message['tool_calls']=[calls[index] for index in sorted(calls)]
    result={'choices':[{'index':0,'message':message,'finish_reason':finish or 'stop'}]}
    if counters is not None:result['usage']=counters
    return result
