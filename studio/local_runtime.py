"""Operator-owned local model manifests and managed isolated inference processes.

The browser can select a registered model, check dependencies, or stop a managed
run. Executables, import paths and weights can only be registered by the host
operator through --local-models, never supplied by an LLM or LAN client.
"""
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import uuid

from .local_engines import ENGINES, H3_COMPONENTS
from .local_engines.video import duration as wan_duration
from . import platform_support, usage, video_api

WORKER = Path(__file__).with_name('local_worker.py')
OPTION_KEYS = {'dtype', 'offload', 'device', 'width', 'height', 'guidance_scale', 'context_size', 'gpu_layers', 'chat_format', 'max_tokens', 'temperature'}
H3_OPTION_KEYS = {'width', 'height', 'offload', 'reserve_vram_gb', 'async_offload', 'fast_disk'}
WAN_OPTION_KEYS = OPTION_KEYS | {'num_frames', 'max_sequence_length', 'text_encoder_quantization'}


def initialize(con):
    con.executescript('''
    CREATE TABLE IF NOT EXISTS local_bindings(kind TEXT PRIMARY KEY,model_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS local_runs(id TEXT PRIMARY KEY,model_id TEXT NOT NULL,kind TEXT NOT NULL,
      operation TEXT NOT NULL,status TEXT NOT NULL,pid INTEGER,request_path TEXT NOT NULL,result_path TEXT NOT NULL,
      output_path TEXT,job_id TEXT,created REAL NOT NULL,finished REAL,error TEXT);
    ''')
    if 'paused_seconds' not in {row[1] for row in con.execute('PRAGMA table_info(local_runs)')}:
        con.execute('ALTER TABLE local_runs ADD COLUMN paused_seconds REAL NOT NULL DEFAULT 0')


def load_manifest(path):
    """Validate a trusted operator file. Loading never imports model dependencies."""
    if not path:
        return {}
    manifest = json.loads(Path(path).expanduser().read_text())
    if not isinstance(manifest, dict) or set(manifest) != {'version', 'models'} or manifest['version'] != 1:
        raise ValueError('本地模型清单需要 version=1 和 models')
    models = manifest['models']
    if not isinstance(models, list) or len(models) > 50:
        raise ValueError('本地模型清单最多 50 项')
    profiles = {}
    for item in models:
        if not isinstance(item, dict) or set(item) - {'id', 'name', 'engine', 'python', 'model_path', 'repo_path', 'options', 'timeout'}:
            raise ValueError('本地模型配置字段无效')
        identity, engine = item.get('id'), item.get('engine')
        if not isinstance(identity, str) or not re.fullmatch(r'[a-zA-Z0-9_.-]{1,80}', identity) or identity in profiles:
            raise ValueError('本地模型 ID 无效或重复')
        if engine not in ENGINES:
            raise ValueError('未支持的本地引擎：' + str(engine))
        name = item.get('name', identity)
        if not isinstance(name, str) or not 1 <= len(name) <= 100:
            raise ValueError('本地模型名称需要 1～100 字')
        options = item.get('options', {})
        allowed_options = H3_OPTION_KEYS if engine == 'minimax_h3' else WAN_OPTION_KEYS if engine.startswith('wan') else OPTION_KEYS
        if not isinstance(options, dict) or set(options) - allowed_options:
            raise ValueError('本地模型推理选项无效')
        if engine == 'minimax_h3':
            if options.get('offload', True) is not True:
                raise ValueError('H3 FP4 引擎需要开启 offload')
            reserve = options.get('reserve_vram_gb', 3.5)
            if type(reserve) not in (int, float) or not math.isfinite(reserve) or not 1 <= reserve <= 32:
                raise ValueError('H3 预留显存需要 1～32 GB')
            if type(options.get('async_offload', 2)) is not int or not 1 <= options.get('async_offload', 2) <= 4:
                raise ValueError('H3 offload 流数需要 1～4')
            if type(options.get('fast_disk', False)) is not bool:
                raise ValueError('fast_disk 需要布尔值')
        devices = ('cpu', 'cuda', 'mps') if engine == 'wan_video' else ('cpu', 'cuda')
        if options.get('dtype', 'float16') not in ('float16', 'float32', 'bfloat16') or options.get('device', 'cuda') not in devices:
            raise ValueError('dtype 或 device 无效')
        if engine.startswith('wan'):
            frames = options.get('num_frames', 81)
            if type(frames) is not int or not 9 <= frames <= 81 or frames % 4 != 1:
                raise ValueError('Wan 帧数需要为 9～81 之间的 4n+1')
            length = options.get('max_sequence_length', 226)
            if type(length) is not int or not 32 <= length <= 512:
                raise ValueError('Wan 提示词长度需要为 32～512')
            quantization = options.get('text_encoder_quantization', 'none')
            if quantization not in ('none', 'int8'):
                raise ValueError('Wan 文本编码器量化需要为 none 或 int8')
            if quantization == 'int8' and options.get('device') != 'mps':
                raise ValueError('文本编码器 int8 仅用于 Wan MPS 分阶段推理')
            if options.get('device') == 'mps' and options.get('offload', True) is not True:
                raise ValueError('Wan MPS 需要开启分阶段卸载 offload')
        if type(options.get('offload', True)) is not bool:
            raise ValueError('offload 需要布尔值')
        for key, low, high in [('width', 64, 2048), ('height', 64, 2048), ('context_size', 512, 131072), ('gpu_layers', -1, 1000), ('max_tokens', 1, 32768)]:
            value = options.get(key)
            if value is not None and (type(value) is not int or not low <= value <= high):
                raise ValueError('本地模型选项越界：' + key)
        for key in ('width', 'height'):
            alignment = 32 if engine == 'minimax_h3' else 16 if engine.startswith('wan') else 8
            if key in options and options[key] % alignment:
                raise ValueError('画面尺寸需要符合引擎对齐要求')
        for key in ('temperature', 'guidance_scale'):
            value = options.get(key, 1)
            if type(value) not in (int, float) or not math.isfinite(value) or not 0 <= value <= 30:
                raise ValueError('本地采样参数无效')
        if 'chat_format' in options and (not isinstance(options['chat_format'], str) or len(options['chat_format']) > 80):
            raise ValueError('chat_format 无效')
        timeout = item.get('timeout', 3600)
        if type(timeout) is not int or not 30 <= timeout <= 86400:
            raise ValueError('本地模型超时需要 30～86400 秒')
        value = dict(id=identity, name=name, engine=engine, kind=ENGINES[engine]['kind'], options=options, timeout=timeout)
        for key in ('python', 'model_path', 'repo_path'):
            raw = item.get(key, sys.executable if key == 'python' else '')
            if not isinstance(raw, str) or ('\x00' in raw) or (key != 'repo_path' and not raw):
                raise ValueError('本地模型路径无效：' + key)
            if raw and not Path(raw).expanduser().is_absolute():
                raise ValueError('本地模型路径必须为绝对路径：' + key)
            # Preserve a venv's python symlink: resolving it would bypass its
            # pyvenv.cfg and load the base interpreter's site-packages instead.
            value[key] = str(Path(raw).expanduser().absolute() if key == 'python' else Path(raw).expanduser().resolve()) if raw else ''
        profiles[identity] = value
    return profiles


def video_duration(profile):
    return wan_duration(profile['options']) if profile and profile['engine'] in ('wan_video', 'wan_i2v') else 5


def configured(profile):
    python, weights = Path(profile['python']), Path(profile['model_path'])
    if not python.is_file() or not os.access(python, os.X_OK):
        return False, '未找到可执行的推理 Python'
    fmt = ENGINES[profile['engine']]['format']
    if fmt == 'gguf':
        valid = weights.is_file() and weights.suffix.lower() == '.gguf'
    elif fmt == 'minimax_h3':
        if not profile.get('repo_path') or not (Path(profile['repo_path']) / 'comfy' / 'sd.py').is_file():
            return False, '请配置含 H3 / NVFP4 支持的 comfy 底层推理库目录；不需要启动 ComfyUI 服务'
        missing = [name for name, relative in H3_COMPONENTS.items() if not (weights / relative).is_file()]
        if missing:
            return False, 'H3 缺少权重组件：' + ', '.join(missing)
        valid = True
    elif fmt == 'diffusers':
        valid = weights.is_dir() and (weights / 'model_index.json').is_file()
        if valid:
            try:
                pipeline = json.loads((weights / 'model_index.json').read_text()).get('_class_name')
                expected = {'wan_video': 'WanPipeline', 'wan_i2v': 'WanImageToVideoPipeline'}.get(profile['engine'])
                if expected and pipeline != expected:
                    return False, f'需要 {expected} 格式的模型目录，不支持该检查点'
            except (ValueError, OSError):
                valid = False
    else:
        valid = weights.is_dir() and (weights / 'config.yaml').is_file()
    if not valid:
        return False, '权重未配置或格式不符；此引擎不能直接加载 ComfyUI 单文件权重'
    return True, '已配置；请检查环境并验证真实推理'


def selection(app, con, kind):
    from . import model_library
    row = con.execute('SELECT model_id FROM local_bindings WHERE kind=?', (kind,)).fetchone()
    if not row:
        return None
    profile = model_library.profile(app, con, row['model_id'])
    if not profile or profile['kind'] != kind:
        raise ValueError('已选择的本地模型未注册，请重新选择或切回已有后端')
    ok, message = configured(profile)
    if not ok:
        raise ValueError(message)
    return profile


def capabilities(app, con, project_id=None):
    if project_id:
        from . import model_library
        return model_library.resolve(app, con, project_id, validate=False)['capabilities']
    profile = selection(app, con, 'video')
    return ENGINES[profile['engine']]['capabilities'] if profile else video_api.CAPABILITIES if video_api.config(con)['enabled'] else app.SETTINGS['generator_capabilities']


def snapshot(app, con, kind):
    profile = selection(app, con, kind)
    if profile:
        # Deep copy; pending jobs continue with this exact manifest even if changed on restart.
        return json.loads(json.dumps(profile))
    return None


def process_pid(row):
    """Recover a worker only when its private request and worker argv match."""
    return platform_support.matching_process(row['pid'], [str(WORKER), row['request_path']])


def _active(row):
    return process_pid(row) is not None


def reconcile(app, con):
    for row in con.execute("SELECT * FROM local_runs WHERE status IN ('starting','running','stopping')").fetchall():
        pid = process_pid(row)
        if pid:
            if not row['pid']:
                con.execute("UPDATE local_runs SET pid=?,status=CASE WHEN status='starting' THEN 'running' ELSE status END WHERE id=?", (pid, row['id']))
            try:
                timeout = json.loads(Path(row['request_path']).read_text())['profile']['timeout']
            except (OSError, ValueError, KeyError):
                timeout = 86400
            generation_paused = False
            if row['job_id']:
                control = con.execute('''SELECT g.paused FROM jobs j JOIN generation_controls g ON g.project_id=j.project_id
                    WHERE j.id=? AND j.kind='generate' ''',(row['job_id'],)).fetchone()
                generation_paused = bool(control and control['paused'])
            if not generation_paused and time.time() - row['created'] - row['paused_seconds'] > timeout:
                try:
                    platform_support.stop_tree(pid)
                except ProcessLookupError:
                    pass
                con.execute("UPDATE local_runs SET status='failed',finished=?,error='本地推理超时' WHERE id=?", (time.time(), row['id']))
            continue
        if row['status'] == 'starting' and time.time() - row['created'] < 5:
            continue
        target = Path(row['result_path'])
        output = Path(row['output_path']) if row['output_path'] else None
        if row['status'] == 'stopping':
            status, error = 'cancelled', '本地推理已停止'
        elif target.is_file() and (not output or output.is_file()):
            status, error = 'complete', None
            if row['operation'] == 'check':
                try:
                    result = json.loads(target.read_text())
                    if not result.get('ok'):
                        status, error = 'failed', result.get('message', '环境检查失败')
                except (OSError, ValueError):
                    status, error = 'failed', '检查结果无效'
        else:
            status, error = 'failed', '推理进程已退出但没有有效结果；请查看日志'
        con.execute('UPDATE local_runs SET status=?,finished=?,error=? WHERE id=?', (status, time.time(), error, row['id']))
        if status == 'cancelled' and row['job_id']:
            con.execute("UPDATE jobs SET status='cancelled',finished=?,error=? WHERE id=? AND status IN ('running','queued')", (time.time(), error, row['job_id']))


def inventory(app):
    from . import model_library
    with app.db() as con:
        reconcile(app, con)
        bindings = {r['kind']: r['model_id'] for r in con.execute('SELECT * FROM local_bindings')}
        runs = [dict(r) for r in con.execute('SELECT id,model_id,kind,operation,status,job_id,created,finished,error FROM local_runs ORDER BY created DESC LIMIT 100')]
        models = []
        for profile in model_library.profiles(app, con).values():
            ok, message = configured(profile)
            latest = next((r for r in runs if r['model_id'] == profile['id']), None)
            check = next((r for r in runs if r['model_id'] == profile['id'] and r['operation'] == 'check'), None)
            models.append(dict(id=profile['id'], name=profile['name'], kind=profile['kind'], engine=profile['engine'],
                               capabilities=ENGINES[profile['engine']]['capabilities'], configured=ok, message=message,
                               selected=bindings.get(profile['kind']) == profile['id'], options=profile['options'], latest_run=latest, check=check))
    return {'models': models, 'bindings': bindings, 'runs': runs, 'engines': {key: {k: v for k, v in spec.items() if k != 'module'} for key, spec in ENGINES.items()}}


def bind(app, kind, identity):
    from . import model_library
    if kind not in ('text', 'image', 'video', 'speech'):
        raise ValueError('模型类型无效')
    with app.db() as con:
        reconcile(app, con)
        if con.execute("SELECT 1 FROM local_runs WHERE status IN ('starting','running','stopping')").fetchone():
            raise app.APIError(409, '请等待本地推理结束或停止后切换模型')
        if con.execute("SELECT 1 FROM jobs WHERE status IN ('queued','running')").fetchone():
            raise app.APIError(409, '任务队列未结束，请稍后切换运行方式')
        if con.execute("SELECT 1 FROM chat_runs WHERE status='running'").fetchone():
            raise app.APIError(409, 'AI 正在处理，请稍后切换运行方式')
        if identity is None:
            con.execute('DELETE FROM local_bindings WHERE kind=?', (kind,))
        else:
            profile = model_library.profile(app, con, identity)
            if not profile or profile['kind'] != kind:
                raise ValueError('未注册该类型的本地模型')
            ok, message = configured(profile)
            if not ok:
                raise ValueError(message)
            con.execute('INSERT INTO local_bindings VALUES(?,?) ON CONFLICT(kind) DO UPDATE SET model_id=excluded.model_id', (kind, identity))
            if kind == 'video':
                video_api.disable(con)


def start(app, profile, request, *, operation='infer', job_id=None):
    """Spawn only the fixed worker, with a private JSON request. Never a shell."""
    directory = app.DATA / 'local-runtime'
    directory.mkdir(mode=0o700, exist_ok=True)
    identity = uuid.uuid4().hex
    input_path, result_path = directory / f'{identity}.request.json', directory / f'{identity}.result.json'
    with open(input_path, 'x', encoding='utf-8', opener=lambda p, flags: os.open(p, flags, 0o600)) as file:
        json.dump({'profile': profile, 'request': request}, file, ensure_ascii=False)
    output = request.get('output')
    with app.db() as con:
        con.execute('INSERT INTO local_runs(id,model_id,kind,operation,status,pid,request_path,result_path,output_path,job_id,created,finished,error) VALUES(?,?,?,?,?,NULL,?,?,?,?,?,NULL,NULL)',
                    (identity, profile['id'], profile['kind'], operation, 'starting', str(input_path), str(result_path), output, job_id, time.time()))
        if job_id:
            # Persist the attempt before launching; recovery reattaches or fails
            # this attempt instead of launching the same media inference twice.
            con.execute('UPDATE jobs SET started=? WHERE id=?', (time.time(), job_id))
    args = [profile['python'], str(WORKER), '--request', str(input_path), '--result', str(result_path), '--lock', str(directory / 'inference.lock')]
    if operation == 'check':
        args.append('--check')
    try:
        with (directory / f'{identity}.log').open('ab', buffering=0) as log:
            process = platform_support.spawn(args, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                                       env=platform_support.external_environment())
        with app.db() as con:
            con.execute("UPDATE local_runs SET pid=?,status='running' WHERE id=?", (process.pid, identity))
        return identity, process
    except BaseException:
        with app.db() as con:
            con.execute("UPDATE local_runs SET status='failed',finished=?,error=? WHERE id=?", (time.time(), '无法启动推理进程', identity))
        raise


def finish(app, identity, code):
    with app.db() as con:
        row = con.execute('SELECT * FROM local_runs WHERE id=?', (identity,)).fetchone()
        cancelled = row['status'] in ('stopping', 'cancelled')
        valid = code == 0 and Path(row['result_path']).is_file() and (not row['output_path'] or Path(row['output_path']).is_file())
        status = 'cancelled' if cancelled else 'complete' if valid else 'failed'
        error = None if status == 'complete' else '本地推理已停止' if cancelled else '本地推理失败，请查看模型运行日志'
        con.execute('UPDATE local_runs SET status=?,finished=?,error=? WHERE id=?', (status, time.time(), error, identity))
        if cancelled and row['job_id']:
            con.execute("UPDATE jobs SET status='cancelled',finished=?,error=? WHERE id=? AND status IN ('queued','running')", (time.time(), error, row['job_id']))
    return status


def wait(app, identity, process, timeout, pause_check=None):
    try:
        if pause_check is None:
            code = process.wait(timeout=timeout)
        else:
            deadline = time.monotonic() + timeout
            while True:
                deadline += pause_check()
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise subprocess.TimeoutExpired(process.args,timeout)
                try:
                    code = process.wait(timeout=min(.5,remaining))
                    break
                except subprocess.TimeoutExpired:
                    continue
    except subprocess.TimeoutExpired:
        platform_support.stop_tree(process.pid)
        code = process.wait()
    status = finish(app, identity, code)
    if status != 'complete':
        raise ValueError('本地推理已停止' if status == 'cancelled' else '本地推理失败或超时，请查看模型运行日志')
    with app.db() as con:
        row = con.execute('SELECT result_path FROM local_runs WHERE id=?', (identity,)).fetchone()
    return json.loads(Path(row['result_path']).read_text())


def stop(app, identity):
    with app.db() as con:
        reconcile(app, con)
        row = con.execute('SELECT * FROM local_runs WHERE id=?', (identity,)).fetchone()
        if not row or row['status'] not in ('starting', 'running'):
            raise ValueError('没有可停止的本地推理')
        if not _active(row):
            raise ValueError('进程正在启动或已退出，请刷新后重试')
        con.execute("UPDATE local_runs SET status='stopping' WHERE id=?", (identity,))
        if row['job_id']:
            con.execute("UPDATE jobs SET status='cancelled',finished=?,error='用户停止本地推理' WHERE id=?", (time.time(), row['job_id']))
        pid = row['pid']
    # Kill the managed group, including inference helper processes. No external server is touched.
    try:
        platform_support.stop_tree(pid)
    except ProcessLookupError:
        pass


def check(app, identity):
    from . import model_library
    with app.db() as con:
        profile = model_library.profile(app, con, identity)
    if not profile:
        raise ValueError('模型未注册')
    ok, message = configured(profile)
    if not ok:
        raise ValueError(message)
    with app.db() as con:
        reconcile(app, con)
        if con.execute("SELECT 1 FROM local_runs WHERE status IN ('starting','running','stopping')").fetchone():
            raise app.APIError(409, '已有本地进程，请等待结束')
    rid, process = start(app, profile, {}, operation='check')
    # Reaped by a small background thread; HTTP returns immediately.
    import threading
    def complete():
        try:
            result = wait(app, rid, process, 30)
            if not result.get('ok'):
                with app.db() as con:
                    con.execute("UPDATE local_runs SET status='failed',error=? WHERE id=?", (result['message'], rid))
        except Exception:
            pass  # wait persisted status; details remain in the run log.
    threading.Thread(target=complete, daemon=True).start()
    return rid


def request_text(app, profile, messages, tools, max_tokens):
    record = usage.begin(app.DATA, source='local', kind='text', provider_name=profile['name'],
                         model=profile['id'], operation='chat_completion')
    try:
        identity, process = start(app, profile, {'messages': messages, 'tools': tools, 'max_tokens': max_tokens})
        result = wait(app, identity, process, profile['timeout'])
    except BaseException:
        usage.finish(app.DATA, record, 'failed', error_code='local_inference_error')
        raise
    usage.finish(app.DATA, record, 'complete', response=result)
    return result


def dispatch(handler, app, method, path, body=None):
    match = re.fullmatch(r'/api/local-models(?:/(bind|check)|/runs/([a-f0-9]{32})/(stop|log))?', path)
    if not match:
        return False
    action, rid, run_action = match.groups()
    if method == 'GET' and not action and not rid:
        handler.json_response(inventory(app))
    elif method == 'GET' and run_action == 'log':
        with app.db() as con:
            row = con.execute('SELECT result_path FROM local_runs WHERE id=?', (rid,)).fetchone()
        if not row:
            raise ValueError('运行记录不存在')
        log = app.DATA / 'local-runtime' / f'{rid}.log'
        result = None
        if Path(row['result_path']).is_file():
            result = json.loads(Path(row['result_path']).read_text())
        handler.json_response({'text': log.read_text(errors='replace')[-12000:] if log.exists() else '', 'check_result': result if isinstance(result, dict) and 'missing_packages' in result else None})
    elif method == 'POST' and action == 'bind':
        bind(app, body.get('kind'), body.get('model_id'))
        handler.json_response(inventory(app))
    elif method == 'POST' and action == 'check':
        handler.json_response({'run_id': check(app, body.get('model_id'))}, 202)
    elif method == 'POST' and run_action == 'stop':
        stop(app, rid)
        handler.json_response({'ok': True})
    else:
        raise app.APIError(404, '本地模型接口不存在')
    return True


def enqueue_image(app, project_id, body):
    prompt = body.get('prompt')
    if not isinstance(prompt, str) or not 1 <= len(prompt.strip()) <= 12000:
        raise ValueError('图片提示词需要 1～12000 字')
    seed = body.get('seed', '42')
    steps = body.get('steps', 20)
    if not isinstance(seed, str) or not re.fullmatch(r'[0-9]{1,20}', seed) or int(seed) >= 2**64:
        raise ValueError('图片种子无效')
    if type(steps) is not int or not 1 <= steps <= 100:
        raise ValueError('图片采样步数需要 1～100')
    with app.db() as con:
        p = app.project(con, project_id)
        if body.get('revision') != p['revision']:
            raise app.APIError(409, '项目已更新，请刷新后生成定帧')
        sid = body.get('scene_id')
        if sid and sid not in {s['id'] for s in p['scenes']}:
            raise ValueError('镜头不存在')
        profile = snapshot(app, con, 'image')
        if not profile:
            raise ValueError('请在本地模型中选择图片引擎')
        if con.execute("SELECT 1 FROM jobs WHERE project_id=? AND kind='image' AND status IN ('queued','running')", (project_id,)).fetchone():
            raise app.APIError(409, '当前项目已有图片任务，请等待完成')
        identity = app.uid()
        directory = app.DATA / 'assets'
        directory.mkdir(exist_ok=True)
        recipe = {'prompt': prompt.strip(), 'seed': seed, 'steps': steps, 'title': p['name'] + ' · 定帧', 'local_model': profile}
        con.execute('INSERT INTO jobs(id,project_id,scene_id,kind,status,snapshot,path,created) VALUES(?,?,?,?,?,?,?,?)',
                    (identity, project_id, sid, 'image', 'queued', json.dumps(recipe, ensure_ascii=False), str(directory / f'{identity}.png'), time.time()))
    app.WAKE.set()
    return identity


def public_capabilities(app):
    with app.db() as con:
        row = con.execute("SELECT model_id FROM local_bindings WHERE kind='video'").fetchone()
        if row:
            profile = app.LOCAL_MODELS.get(row['model_id'])
            return ENGINES[profile['engine']]['capabilities'] if profile else []
        if video_api.config(con)['enabled']:
            return video_api.CAPABILITIES
    return app.SETTINGS['generator_capabilities']


def selected_name(app, kind):
    with app.db() as con:
        row = con.execute('SELECT model_id FROM local_bindings WHERE kind=?', (kind,)).fetchone()
        if row:
            return app.LOCAL_MODELS.get(row['model_id'], {}).get('name', '未注册的本地模型')
    return None
