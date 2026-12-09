"""Moark H3 async video jobs. Secrets and signed result URLs never enter public state."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

from .model_config import NoRedirect, secret_dir
from . import platform_support

API_BASE = 'https://api.moark.com/v1'
MODEL = 'MiniMax-H3'
POLL_SECONDS = 10
TIMEOUT_SECONDS = 1800
DEFAULTS = dict(enabled=False, duration_seconds=5, aspect_ratio='16:9')
CAPABILITIES = ['text_to_video', 'generated_audio']


class Paused(Exception):
    """Keep the durable job running when its host shuts down."""


class ResponseError(ValueError):
    def __init__(self, status, detail):
        self.status = status
        # Retained only in memory for classification; never log remote bodies.
        message = str(detail.get('error', detail.get('message', ''))).lower() if isinstance(detail, dict) else ''
        reason = '请检查请求参数、密钥、额度与模型权限'
        if any(word in message for word in ('balance', 'credit', 'quota', '余额', '额度')):
            reason = '账户余额或模型额度不足'
        elif any(word in message for word in ('token', 'api key', '令牌', '密钥')):
            reason = '令牌无效或未授权此模型'
        elif any(word in message for word in ('duration', 'seconds', '时长')):
            reason = '视频时长不在模型允许范围内'
        elif any(word in message for word in ('model', '模型')):
            reason = '模型不存在、不可用或未获得访问权限'
        super().__init__(f'Moark 视频 API 返回 HTTP {status}：{reason}')


def initialize(con):
    con.executescript('''
    CREATE TABLE IF NOT EXISTS video_api_settings(
      id INTEGER PRIMARY KEY CHECK(id=1),config TEXT NOT NULL,key_ref TEXT,updated REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS video_api_tasks(
      job_id TEXT PRIMARY KEY,task_id TEXT,query_url TEXT,phase TEXT NOT NULL,created REAL NOT NULL,
      price REAL,currency TEXT);
    ''')
    columns = {row[1] for row in con.execute('PRAGMA table_info(video_api_tasks)')}
    for name, kind in [('price', 'REAL'), ('currency', 'TEXT')]:
        if name not in columns:
            con.execute(f'ALTER TABLE video_api_tasks ADD COLUMN {name} {kind}')


def config(con):
    row = con.execute('SELECT * FROM video_api_settings WHERE id=1').fetchone()
    return {**DEFAULTS, **json.loads(row['config']), 'key_ref': row['key_ref'], 'updated': row['updated']} if row else {**DEFAULTS, 'key_ref': None, 'updated': None}


def public(con):
    value = config(con)
    return {k: value[k] for k in DEFAULTS} | dict(model=MODEL, provider='Moark', has_api_key=bool(value['key_ref']), updated=value['updated'])


def snapshot(con, *, require_enabled=True):
    value = config(con)
    if require_enabled and not value['enabled']:
        return None
    if not value['key_ref']:
        raise ValueError('请先配置模力方舟视频 API 密钥')
    return dict(provider='moark', model=MODEL, api_base=API_BASE, key_ref=value['key_ref'],
                duration_seconds=value['duration_seconds'], aspect_ratio=value['aspect_ratio'], task='t2va')


def save(app, body):
    if not isinstance(body, dict) or set(body) - {'enabled', 'duration_seconds', 'aspect_ratio', 'api_key', 'clear_api_key', 'updated', 'configure_only'}:
        raise ValueError('视频 API 配置字段无效')
    enabled = body.get('enabled', False)
    seconds = body.get('duration_seconds', 5)
    ratio = body.get('aspect_ratio', '16:9')
    key = body.get('api_key', '')
    clear = body.get('clear_api_key', False)
    if type(enabled) is not bool or type(clear) is not bool:
        raise ValueError('视频 API 启用状态无效')
    if type(seconds) is not int or seconds not in (5, 6):
        raise ValueError('当前 H3 API 实验支持 5 或 6 秒视频')
    if ratio not in ('16:9', '9:16', '1:1'):
        raise ValueError('视频宽高比无效')
    if not isinstance(key, str) or len(key) > 8192 or re.search(r'\s|[\x00-\x1f\x7f]', key) or (clear and key):
        raise ValueError('视频 API 密钥格式无效')
    with app.db() as con:
        old = config(con)
        configure_only = body.get('configure_only', False)
        if type(configure_only) is not bool:
            raise ValueError('视频 API 配置字段无效')
        if configure_only:
            enabled = old['enabled']
        if body.get('updated') != old['updated']:
            raise app.APIError(409, '视频配置已更新，请重新打开后编辑')
        if not configure_only and (con.execute("SELECT 1 FROM jobs WHERE status IN ('queued','running')").fetchone() or con.execute("SELECT 1 FROM chat_runs WHERE status='running'").fetchone()):
            raise app.APIError(409, '请等待当前任务完成后切换视频配置')
        reference = old['key_ref']
        if key:
            reference = uuid.uuid4().hex + '.video-key'
        elif clear:
            reference = None
        if enabled and not reference:
            raise ValueError('请先填写模力方舟视频 API 密钥')
        if key:
            directory = secret_dir(app.DATA)
            with open(directory / reference, 'x', encoding='utf-8', opener=lambda p, flags: os.open(p, flags, 0o600)) as file:
                file.write(key)
        if con.execute("SELECT 1 FROM sqlite_master WHERE name='video_model_choices'").fetchone():
            from . import model_library
            affected = [row['id'] for row in con.execute('SELECT id FROM projects')
                        if model_library.effective_id(app, con, row['id']) == model_library.API_H3]
            con.executemany('UPDATE projects SET revision=revision+1,updated=? WHERE id=?',
                            [(time.time(), identity) for identity in affected])
        con.execute('INSERT OR REPLACE INTO video_api_settings VALUES(1,?,?,?)',
                    (json.dumps(dict(enabled=enabled, duration_seconds=seconds, aspect_ratio=ratio)), reference, time.time()))
        if enabled and not configure_only:
            con.execute("DELETE FROM local_bindings WHERE kind='video'")
        return public(con)


def disable(con):
    value = config(con)
    if value['enabled']:
        value['enabled'] = False
        con.execute('UPDATE video_api_settings SET config=?,updated=? WHERE id=1',
                    (json.dumps({k: value[k] for k in DEFAULTS}), time.time()))


def dispatch(handler, app, method, path):
    match = re.fullmatch(r'/api/jobs/([a-f0-9]{32})/resume', path)
    if match and method == 'POST':
        handler.body()
        resume(app, match[1])
        handler.json_response({'ok': True})
        return True
    if path != '/api/video-api':
        return False
    if method == 'GET':
        with app.db() as con:
            handler.json_response(public(con))
    elif method == 'PUT':
        handler.json_response(save(app, handler.body()))
    else:
        raise app.APIError(405, '视频 API 配置仅支持 GET 和 PUT')
    return True


def resume(app, job_id):
    """Resume only a known task ID; this operation cannot submit a new request."""
    with app.db() as con:
        row = con.execute('''SELECT j.status,j.project_id,j.scene_id,t.task_id,t.phase
            FROM jobs j JOIN video_api_tasks t ON t.job_id=j.id WHERE j.id=?''', (job_id,)).fetchone()
        if not row or row['status'] != 'failed' or not row['task_id'] or row['phase'] in ('failure', 'failed', 'cancelled'):
            raise app.APIError(409, '没有可以恢复查询的远程任务')
        if con.execute("SELECT 1 FROM jobs WHERE project_id=? AND scene_id=? AND status IN ('running','queued')", (row['project_id'],row['scene_id'])).fetchone():
            raise app.APIError(409, '该镜头已有正在执行的任务')
        con.execute("UPDATE jobs SET status='queued',error=NULL,finished=NULL WHERE id=?", (job_id,))
        con.execute("UPDATE inference_usage SET status='running',finished=NULL,latency_ms=NULL,error_code=NULL WHERE job_id=?", (job_id,))
    app.WAKE.set()


def _key(data, reference):
    if not isinstance(reference, str) or Path(reference).name != reference or not reference.endswith(('.video-key', '.key')):
        raise ValueError('视频 API 凭据引用无效')
    try:
        return (Path(data) / 'credentials' / reference).read_text()
    except OSError:
        raise ValueError('视频 API 密钥文件不可用，请重新配置') from None


def _json_request(url, key, payload=None):
    headers = {'Authorization': 'Bearer ' + key, 'Accept': 'application/json'}
    if payload is not None:
        headers.update({'Content-Type': 'application/json', 'X-Failover-Enabled': 'true'})
    request = urllib.request.Request(url, data=json.dumps(payload, ensure_ascii=False).encode() if payload is not None else None, headers=headers)
    handlers = [NoRedirect()]
    if urllib.parse.urlsplit(url).hostname in ('127.0.0.1', 'localhost', '::1'):
        handlers.append(urllib.request.ProxyHandler({}))
    try:
        with urllib.request.build_opener(*handlers).open(request, timeout=60) as response:
            raw = response.read(2_000_001)
            if len(raw) > 2_000_000:
                raise ValueError('Moark 视频 API 响应过大')
            result = json.loads(raw)
            if not isinstance(result, dict):
                raise ValueError('Moark 视频 API 响应格式无效')
            return result
    except urllib.error.HTTPError as error:
        code = error.code
        try:
            detail = json.loads(error.read(16_384))
        except (ValueError, OSError):
            detail = {}
        error.close()
        raise ResponseError(code, detail) from None
    except (OSError, TimeoutError):
        raise ValueError('Moark 视频 API 连接失败或超时') from None
    except (json.JSONDecodeError, UnicodeError):
        raise ValueError('Moark 视频 API 未返回有效 JSON') from None


def _query_url(base, task_id, supplied=None):
    if not isinstance(task_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', task_id):
        raise ValueError('Moark 未返回有效任务编号；提交状态不明，请勿自动重试')
    # Moark returns moark.com links as well as api.moark.com links. Use the
    # documented /v1/task/{id} on the original API origin in both cases. Never
    # forward Authorization to a response-provided host.
    return base + '/task/' + task_id


def _download(url, target, stop):
    parsed = urllib.parse.urlsplit(url) if isinstance(url, str) else None
    if not parsed or parsed.scheme not in ('https', 'http') or not parsed.hostname or parsed.username or parsed.password:
        raise ValueError('Moark 未返回有效的视频下载地址')
    # A result may live on a CDN. Deliberately send no API authorization here.
    partial = target.with_suffix('.download')
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({})) if parsed.hostname in ('localhost', '127.0.0.1', '::1') else urllib.request.build_opener()
        with opener.open(url, timeout=60) as response, partial.open('wb') as file:
            size = 0
            while True:
                if stop.is_set():
                    raise Paused()
                chunk = response.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > 1024 ** 3 or shutil.disk_usage(target.parent).free < 256 * 1024 ** 2:
                    raise ValueError('视频超过 1 GB 或磁盘空间不足，已停止下载')
                file.write(chunk)
        if not size:
            raise ValueError('Moark 返回了空视频')
        partial.replace(target)
    except (OSError, TimeoutError):
        raise ValueError('Moark 视频下载失败，可使用原任务编号恢复') from None
    finally:
        partial.unlink(missing_ok=True)


def generate(app, job, recipe):
    """Submit once, persist its ID, resume polling after restart, then normalize MP4."""
    profile = recipe['remote_video']
    key = _key(app.DATA, profile['key_ref'])
    log = Path(app.DATA) / 'jobs' / (job['id'] + '.log')
    def checkpoint():
        return app.generation_checkpoint(job) if hasattr(app,'generation_checkpoint') else 0
    class DownloadControl:
        def is_set(self):
            checkpoint()
            return app.STOP.is_set()
    checkpoint()
    def report(message):
        with log.open('a', encoding='utf-8') as file:
            file.write(message + '\n')
    with app.db() as con:
        task = con.execute('SELECT * FROM video_api_tasks WHERE job_id=?', (job['id'],)).fetchone()
        if task is None:
            con.execute('INSERT INTO video_api_tasks(job_id,phase,created) VALUES(?,?,?)', (job['id'], 'submitting', time.time()))
            con.execute('UPDATE jobs SET started=? WHERE id=?', (time.time(), job['id']))
    if task is None:
        checkpoint()
        report(f'Moark / MiniMax-H3：提交 {profile["duration_seconds"]} 秒音视频任务')
        payload = dict(prompt=recipe['prompt'], model=profile['model'], duration_seconds=profile['duration_seconds'],
                       num_steps=recipe['steps'], task=profile['task'], aspect_ratio=profile['aspect_ratio'], seed=int(recipe['seed']))
        try:
            response = _json_request(profile['api_base'] + '/async/videos/generations', key, payload)
        except ResponseError as error:
            if 400 <= error.status < 500 and error.status != 408:
                with app.db() as con:
                    con.execute("UPDATE video_api_tasks SET phase='rejected' WHERE job_id=?", (job['id'],))
            raise
        task_id = response.get('task_id')
        supplied = response.get('urls', {}).get('get') if isinstance(response.get('urls'), dict) else None
        query = _query_url(profile['api_base'], task_id, supplied)
        with app.db() as con:
            con.execute("UPDATE video_api_tasks SET task_id=?,query_url=?,phase='waiting' WHERE job_id=?", (task_id, query, job['id']))
        report('远程任务：' + task_id)
    with app.db() as con:
        task = dict(con.execute('SELECT * FROM video_api_tasks WHERE job_id=?', (job['id'],)).fetchone())
    if not task['task_id']:
        raise ValueError('Moark 提交状态不明，未自动重复提交；请在供应商任务记录中核查')
    previous = None
    wait_started = time.monotonic()
    while time.monotonic() - wait_started < TIMEOUT_SECONDS:
        wait_started += checkpoint()
        if app.STOP.is_set():
            report('本机停止等待；保留远程任务编号，下次启动继续查询')
            raise Paused()
        try:
            result = _json_request(task['query_url'], key)
        except ValueError:
            report('暂时无法查询远程任务，稍后继续查询同一编号')
            if app.STOP.wait(POLL_SECONDS):
                raise Paused()
            continue
        status = result.get('status')
        if status != previous:
            report('远程状态：' + (status if status in ('waiting', 'in_progress', 'success', 'failure', 'failed', 'cancelled', 'pending', 'running') else 'unknown'))
            previous = status
        with app.db() as con:
            con.execute('UPDATE video_api_tasks SET phase=? WHERE job_id=?', (str(status)[:30], job['id']))
        if status in ('failure', 'failed', 'cancelled'):
            raise ValueError('Moark 远程视频任务失败或已取消，请按任务编号查看供应商记录')
        if status == 'success':
            price = result.get('price')
            try:
                price = float(price)
            except (ValueError, TypeError):
                price = None
            currency = result.get('currency')
            if price is not None and 0 <= price < 1_000_000 and currency in ('CNY', 'USD'):
                with app.db() as con:
                    con.execute('UPDATE video_api_tasks SET price=?,currency=? WHERE job_id=?', (price, currency, job['id']))
                report(f'平台返回费用：{price:g} {currency}')
            output = result.get('output')
            url = output.get('file_url') if isinstance(output, dict) else None
            raw = Path(job['path']).with_suffix('.remote.mp4')
            normalized = Path(job['path']).with_suffix('.normalized.mp4')
            try:
                _download(url, raw, DownloadControl())
                checkpoint()
                # Keep H3's generated audio; editor exports mix it on the A1 track.
                command = ['ffmpeg', '-y', '-v', 'error', '-i', str(raw), '-map', '0:v:0', '-map', '0:a:0?',
                           '-map_metadata', '-1', '-vf', 'fps=24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
                           '-preset', 'fast', '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', str(normalized)]
                with log.open('ab') as logfile:
                    process = platform_support.spawn(command, stdout=logfile, stderr=logfile)
                    code = process.wait()
                if code:
                    raise ValueError('Moark 成品转码失败，请查看任务日志')
                checkpoint()
                normalized.replace(job['path'])
            finally:
                raw.unlink(missing_ok=True)
                normalized.unlink(missing_ok=True)
            report('视频和原声已下载并转为 H.264 / AAC MP4')
            return
        if app.STOP.wait(POLL_SECONDS):
            raise Paused()
    raise ValueError('等待 Moark 视频任务超过 30 分钟；远程任务可能仍在执行，请按原编号查询')
