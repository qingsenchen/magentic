"""Resumable fixed-catalog downloads. No caller-controlled URLs or executable code."""
import hashlib
import json
from pathlib import Path
import shutil
import threading
import time
import urllib.parse
import urllib.request
import uuid

from . import model_library

LOCK = threading.Lock()
ACTIVE = set()


def metadata(component):
    query = urllib.parse.urlencode(dict(Revision='master', Recursive='true'))
    url = f'https://modelscope.cn/api/v1/models/{component["repo"]}/repo/files?{query}'
    with urllib.request.urlopen(url, timeout=30) as response:
        data = json.load(response)
    row = next((r for r in data.get('Data', {}).get('Files', []) if r.get('Path') == component['file']), None)
    if not row or type(row.get('Size')) is not int or row['Size'] <= 0:
        raise ValueError('权重源未提供文件大小')
    digest = row.get('Sha256', '')
    if len(digest) != 64 or any(c not in '0123456789abcdef' for c in digest):
        raise ValueError('权重源未提供有效校验值')
    return dict(component, size=row['Size'], sha256=digest, completed=0, verified=False)


def file_url(component):
    return f'https://modelscope.cn/models/{component["repo"]}/resolve/master/' + urllib.parse.quote(component['file'], safe='/')


def status(app, identity):
    with app.db() as con:
        row = con.execute('SELECT status FROM model_downloads WHERE id=?', (identity,)).fetchone()
    return row['status'] if row else 'cancelled'


def persist(app, identity, components, state='downloading', error=None):
    with app.db() as con:
        # A pause/cancel requested during network I/O wins over progress updates.
        row = con.execute('SELECT status FROM model_downloads WHERE id=?', (identity,)).fetchone()
        if not row or row['status'] in ('paused', 'cancelled'):
            return False
        con.execute('UPDATE model_downloads SET components=?,status=?,error=?,updated=? WHERE id=?',
                    (json.dumps(components), state, error, time.time(), identity))
    return True


def transfer(app, identity, component, destination, progress):
    destination.parent.mkdir(parents=True, exist_ok=True)
    partial = destination.with_suffix(destination.suffix + '.part')
    if destination.exists():
        source = destination
        component['completed'] = destination.stat().st_size
    else:
        offset = partial.stat().st_size if partial.exists() else 0
        if offset > component['size']:
            raise ValueError('下载临时文件大小超限')
        if offset < component['size']:
            headers = {'Range': f'bytes={offset}-'} if offset else {}
            with urllib.request.urlopen(urllib.request.Request(file_url(component), headers=headers), timeout=30) as response:
                append = offset > 0 and response.status == 206
                if append and not response.headers.get('Content-Range', '').startswith(f'bytes {offset}-'):
                    raise ValueError('权重源返回的续传范围无效')
                if not append:
                    offset = 0
                last = time.monotonic()
                with partial.open('ab' if append else 'wb') as out:
                    while True:
                        if app.STOP.is_set() or status(app, identity) in ('paused', 'cancelled'):
                            return False
                        block = response.read(1024**2)
                        if not block:
                            break
                        offset += len(block)
                        if offset > component['size']:
                            raise ValueError('权重文件大小与清单不符')
                        out.write(block)
                        component['completed'] = offset
                        if time.monotonic() - last > 1:
                            progress('downloading')
                            last = time.monotonic()
        source = partial
    progress('verifying')
    digest = hashlib.sha256()
    with source.open('rb') as stream:
        for block in iter(lambda: stream.read(4 * 1024**2), b''):
            if app.STOP.is_set() or status(app, identity) in ('paused', 'cancelled'):
                return False
            digest.update(block)
    if source.stat().st_size != component['size'] or digest.hexdigest() != component['sha256']:
        raise ValueError('权重校验失败；请移除对应临时文件后重试')
    if source == partial:
        partial.replace(destination)
    component.update(completed=component['size'], verified=True)
    return True


def worker(app, identity):
    try:
        with app.db() as con:
            row = dict(con.execute('SELECT * FROM model_downloads WHERE id=?', (identity,)).fetchone())
            installation = json.loads(con.execute('SELECT config FROM model_installations WHERE id=?', (row['installation_id'],)).fetchone()['config'])
        components = json.loads(row['components'])
        root = Path(installation['model_path'])
        root.mkdir(parents=True, exist_ok=True)
        if root.is_symlink() or not root.resolve().is_relative_to((app.DATA/'models').resolve()):
            raise ValueError('受管理权重目录无效')
        if not components:
            spec = next(c for c in model_library.CATALOG if c['id'] == row['catalog_id'])
            components = [metadata(c) for c in spec['components']]
            if shutil.disk_usage(root).free < sum(c['size'] for c in components) + 1024**3:
                raise ValueError('磁盘空间不足，需预留全部权重及 1 GB 空间')
        for component in components:
            destination = root / component['target']
            if not destination.resolve().is_relative_to(root.resolve()):
                raise ValueError('权重目标路径无效')
            if component['verified'] and destination.is_file():
                continue
            if not persist(app, identity, components):
                with app.db() as con:
                    con.execute('UPDATE model_downloads SET components=? WHERE id=?',(json.dumps(components),identity))
                return
            completed = transfer(app, identity, component, destination,
                                 lambda state: persist(app, identity, components, state))
            if not completed:
                if app.STOP.is_set():
                    with app.db() as con:
                        con.execute("UPDATE model_downloads SET status='paused',components=?,updated=? WHERE id=? AND status NOT IN ('cancelled','complete')",
                                    (json.dumps(components), time.time(), identity))
                else:
                    with app.db() as con:
                        con.execute('UPDATE model_downloads SET components=? WHERE id=?', (json.dumps(components), identity))
                return
        persist(app, identity, components, 'complete')
    except Exception as error:
        # No signed URLs, credentials or remote response bodies in public state.
        message = str(error) if isinstance(error, ValueError) else '下载连接失败，请重试'
        with app.db() as con:
            con.execute("UPDATE model_downloads SET status='failed',error=?,updated=? WHERE id=? AND status NOT IN ('paused','cancelled')",
                        (message, time.time(), identity))
    finally:
        with LOCK:
            ACTIVE.discard(identity)


def launch(app, identity):
    with LOCK:
        if identity in ACTIVE:
            raise app.APIError(409, '下载正在处理，请稍后重试')
        ACTIVE.add(identity)
    threading.Thread(target=worker, args=(app, identity), daemon=True).start()


def start(app, body):
    spec = next((c for c in model_library.CATALOG if c['id'] == body.get('catalog_id') and c.get('components')), None)
    if not spec:
        raise ValueError('该模型没有受支持的下载清单')
    with app.db() as con:
        if con.execute("SELECT 1 FROM model_downloads WHERE status IN ('queued','downloading','verifying')").fetchone():
            raise app.APIError(409, '已有模型正在下载')
        iid = uuid.uuid4().hex
        root = app.DATA / 'models' / iid
        template = getattr(app, 'LOCAL_MODELS', {}).get(body.get('template_id', ''))
        if not template or template['engine'] != spec['engine']:
            raise ValueError('请先由管理员配置此模型的推理环境')
        install_id = model_library.install(app, con, dict(template_id=template['id'],name=spec['name']+' · '+spec['variant']), managed_path=root)
        identity = uuid.uuid4().hex
        con.execute('INSERT INTO model_downloads VALUES(?,?,?,?,?,NULL,?,?)',
                    (identity, spec['id'], install_id, 'queued', '[]', time.time(), time.time()))
    launch(app, identity)
    return identity


def action(app, identity, operation):
    with app.db() as con:
        row = con.execute('SELECT * FROM model_downloads WHERE id=?', (identity,)).fetchone()
        if not row:
            raise ValueError('下载不存在')
        if operation in ('pause', 'cancel'):
            if row['status'] == 'complete':
                raise ValueError('下载已完成')
            con.execute('UPDATE model_downloads SET status=?,updated=? WHERE id=?',
                        ('paused' if operation == 'pause' else 'cancelled', time.time(), identity))
            return
        if operation != 'resume' or row['status'] not in ('paused', 'failed'):
            raise ValueError('此下载无法继续')
        with LOCK:
            if identity in ACTIVE:
                raise app.APIError(409, '下载正在停止，请稍后继续')
        if con.execute("SELECT 1 FROM model_downloads WHERE status IN ('queued','downloading','verifying')").fetchone():
            raise app.APIError(409, '已有模型正在下载')
        con.execute("UPDATE model_downloads SET status='queued',error=NULL,updated=? WHERE id=?", (time.time(), identity))
    launch(app, identity)
