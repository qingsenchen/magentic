#!/usr/bin/env python3
"""本机分镜工作台：标准库 HTTP / SQLite，复用已部署的生成脚本。"""
import argparse
import contextlib
import json
import math
import sys
import tempfile
import mimetypes
import os
import re
import secrets
import shutil
import sqlite3
import subprocess
import threading
import time
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from . import model_config, agent, audio, candidates, editorial, assets, local_runtime, usage, finishing, project_bundle, video_api, extensions, model_library, api_models
from .providers import generate_command
from .render import inspect
from . import platform_support
from . import job_controls
from . import image_editor
from . import timeline
from .runtime_paths import helper_command, configure_media, default_desktop_data

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get('STORY_DATA_DIR', ROOT.parent / 'data')).expanduser()
SETTINGS = {'provider': os.environ.get('STORY_PROVIDER', 'demo'),
            'generator_script': os.environ.get('STORY_GENERATOR_SCRIPT', ''),
            'demo_video': os.environ.get('STORY_DEMO_VIDEO', ''),
            'generator_capabilities': [],
            'tts_provider': os.environ.get('STORY_TTS_PROVIDER', 'indextts2.5'),
            'tts_script': os.environ.get('STORY_TTS_SCRIPT', ''),
            'tts_python': os.environ.get('STORY_TTS_PYTHON', sys.executable),
            'indextts_repo': os.environ.get('STORY_INDEXTTS_REPO', str(ROOT.parent / '.local/indextts2.5')),
            'indextts_models': os.environ.get('STORY_INDEXTTS_MODELS', str(ROOT.parent / '.local/indextts2.5/checkpoints'))}
LOCAL_MODELS = {}
WAKE = threading.Event()
STOP = threading.Event()
DESKTOP = None
PUBLIC_ORIGIN = None


def uid():
    return uuid.uuid4().hex


@contextlib.contextmanager
def db():
    con = sqlite3.connect(DATA / 'studio.sqlite3', timeout=30)
    con.row_factory = sqlite3.Row
    try:
        con.execute('BEGIN IMMEDIATE')
        yield con
        con.commit()
    except BaseException:
        con.rollback()
        raise
    finally:
        con.close()


def project(con, identity):
    row = con.execute('SELECT * FROM projects WHERE id=?', (identity,)).fetchone()
    if row is None:
        raise APIError(404, '项目不存在')
    result = dict(row)
    result['scenes'] = json.loads(result.pop('scenes_json'))
    result['audio_clips'] = json.loads(result.pop('audio_json', '[]'))
    editorial.hydrate(result)
    finishing.hydrate(result)
    return result


def save_project(con, value):
    con.execute('UPDATE projects SET name=?,scenes_json=?,story_json=?,timeline_json=?,revision=revision+1,updated=? WHERE id=?',
                (value['name'], json.dumps(value['scenes'], ensure_ascii=False),
                 json.dumps(value.get('story', {}), ensure_ascii=False),
                 json.dumps(value.get('timeline_order', [s['id'] for s in value['scenes']])), time.time(), value['id']))


def update_project(con, identity, body):
    p = project(con, identity)
    if body.get('revision') != p['revision']:
        raise APIError(409, '项目已更新，请刷新后重试；当前输入仍保留在页面')
    name = str(body.get('name', '')).strip()
    if not 1 <= len(name) <= 80:
        raise APIError(400, '项目名称需要 1～80 字')
    scenes = validate_scenes(con, identity, body.get('scenes'))
    current = {s['id']: s for s in p['scenes']}
    incoming = {s['id']: s for s in scenes}
    if 'timeline_order' in body:
        order = body['timeline_order']
        if isinstance(order, list):
            order = [sid for sid in order if not isinstance(sid, str) or sid not in current or sid in incoming]
        order = editorial.validate_order(order, scenes)
    else:
        order = [sid for sid in p['timeline_order'] if sid in incoming]
        order += [s['id'] for s in scenes if s['id'] not in current]
    story = editorial.validate_story(body.get('story', p['story']))
    active = con.execute("SELECT scene_id FROM jobs WHERE project_id=? AND kind='generate' AND status IN ('queued','running')", (identity,))
    for row in active:
        sid = row['scene_id']
        if sid not in incoming or any(incoming[sid][k] != current[sid][k] for k in ('prompt', 'seed', 'steps', 'media_id')):
            raise APIError(409, '生成或排队中的分镜不能修改参数或删除，其他分镜仍可编辑')
    if 'audio_clips' in body:
        clips = audio.validate(con, identity, body['audio_clips'])
        if clips != p['audio_clips']:
            audio.save(sys.modules[__name__], con, identity, p['revision'], clips, bump=False)
    p.update(name=name, scenes=scenes, story=story, timeline_order=order)
    save_project(con, p)


def new_scene(title='新分镜', prompt=''):
    return dict(id=uid(), title=title, prompt=prompt, seed='', steps=20, media_id=None, trim_start=0, trim_end=5, muted=False)


class APIError(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message


def initialize():
    DATA.mkdir(parents=True, exist_ok=True)
    for name in ('media', 'jobs', 'audio', 'voices', 'sounds'):
        (DATA / name).mkdir(exist_ok=True)
    with db() as con:
        con.executescript('''
        CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,name TEXT NOT NULL,scenes_json TEXT NOT NULL,
            revision INTEGER NOT NULL DEFAULT 0,updated REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS media(id TEXT PRIMARY KEY,project_id TEXT,scene_id TEXT,path TEXT NOT NULL,
            thumb TEXT,duration REAL NOT NULL,prompt TEXT,seed TEXT);
        CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,project_id TEXT,scene_id TEXT,kind TEXT NOT NULL,
            status TEXT NOT NULL,snapshot TEXT NOT NULL,path TEXT NOT NULL,media_id TEXT,error TEXT,
            created REAL NOT NULL,started REAL,finished REAL,pid INTEGER);
        CREATE UNIQUE INDEX IF NOT EXISTS active_scene ON jobs(project_id,scene_id)
            WHERE status IN ('queued','running') AND kind='generate';
        CREATE UNIQUE INDEX IF NOT EXISTS active_export ON jobs(project_id)
            WHERE status IN ('queued','running') AND kind='export';
        CREATE INDEX IF NOT EXISTS media_candidates ON media(project_id,scene_id);
        ''')
        model_config.initialize(con)
        image_editor.initialize(con)
        job_controls.initialize(con)
        audio.initialize(con)
        editorial.initialize(con)
        assets.initialize(con)
        local_runtime.initialize(con)
        video_api.initialize(con)
        model_library.initialize(con)
        api_models.migrate(con)
        con.execute("UPDATE model_downloads SET status='paused' WHERE status IN ('queued','downloading','verifying')")
        finishing.initialize(con)
        timeline.initialize(con)
        usage.initialize(con)
        usage.recover(con)
        if con.execute('SELECT COUNT(*) FROM projects').fetchone()[0]:
            return
        identity = uid()
        fox = new_scene('雪林中的红狐狸', '一只红狐狸缓缓走过积雪的松树林。中景侧拍，镜头平稳跟随，柔和日光，写实电影风格。声音：踩雪声和轻微风声，无音乐、无字幕。')
        demo = Path(SETTINGS['demo_video']) if SETTINGS['demo_video'] else None
        if demo and demo.is_file():
            media_id = uid()
            dest = DATA / 'media' / f'{media_id}.mp4'
            shutil.copy2(demo, dest)
            thumb = thumbnail(dest)
            con.execute('INSERT INTO media VALUES(?,?,?,?,?,?,?,?)',
                        (media_id, identity, fox['id'], str(dest), str(thumb) if thumb else None, 5.0,
                         fox['prompt'], '42'))
            fox.update(media_id=media_id, seed='42')
        scenes = [fox,
                  new_scene('林间光影', '雪后的松树林，阳光穿过枝叶，细小雪粒缓缓飘落。缓慢向前推进，写实电影风格。声音：轻柔风声，无音乐、无字幕。'),
                  new_scene('远去的身影', '一只红狐狸走向积雪松树林深处，留下细小脚印。远景，固定镜头，柔和日光，写实电影风格。声音：远去的踩雪声，无音乐、无字幕。')]
        con.execute('INSERT INTO projects(id,name,scenes_json,revision,updated) VALUES(?,?,?,0,?)', (identity, '雪林漫游', json.dumps(scenes, ensure_ascii=False), time.time()))


def thumbnail(path):
    target = path.with_suffix('.jpg')
    result = subprocess.run(['ffmpeg', '-y', '-v', 'error', '-ss', '1', '-i', str(path),
                             '-frames:v', '1', '-vf', 'scale=480:-2', str(target)], capture_output=True)
    return target if result.returncode == 0 else None


def validate_scenes(con, identity, scenes):
    if not isinstance(scenes, list) or len(scenes) > 100:
        raise APIError(400, '每个项目最多 100 个分镜')
    seen, clean = set(), []
    for item in scenes:
        if not isinstance(item, dict):
            raise APIError(400, '分镜格式错误')
        sid = str(item.get('id', ''))
        title, prompt = str(item.get('title', '')).strip(), str(item.get('prompt', '')).strip()
        if not re.fullmatch(r'[a-zA-Z0-9-]{1,64}', sid) or sid in seen:
            raise APIError(400, '分镜编号无效或重复')
        if not title or len(title) > 100 or len(prompt) > 12000:
            raise APIError(400, '标题需要 1～100 字，提示词最多 12000 字')
        seed = str(item.get('seed', '')).strip()
        if seed and (not re.fullmatch(r'[0-9]{1,20}', seed) or int(seed) >= 2**64):
            raise APIError(400, '种子应为空或 0～18446744073709551615 的整数')
        steps = item.get('steps', 20)
        if type(steps) is not int or not 1 <= steps <= 100:
            raise APIError(400, '采样步数需要 1～100')
        mid = item.get('media_id')
        if mid and not con.execute('SELECT 1 FROM media WHERE id=? AND project_id=? AND scene_id=?',
                                   (mid, identity, sid)).fetchone():
            raise APIError(400, '分镜素材不属于当前分镜')
        duration = con.execute('SELECT duration FROM media WHERE id=?', (mid,)).fetchone()[0] if mid else 5
        start, end = item.get('trim_start', 0), item.get('trim_end', min(5, duration))
        if any(type(v) not in (int, float) or not math.isfinite(v) for v in (start, end)):
            raise APIError(400, '裁切时间需要有限数值')
        # 导出按帧取整，避免看似相同的时间线在不同浏览器中产生误差。
        start, end = round(start * 24) / 24, round(end * 24) / 24
        if not 0 <= start < end <= duration + 0.001 or end - start < 1 / 24:
            raise APIError(400, '裁切区间需要在素材时长内，至少保留一帧')
        if type(item.get('muted', False)) is not bool:
            raise APIError(400, '静音设置需要布尔值')
        seen.add(sid)
        clean.append(dict(id=sid, title=title, prompt=prompt, seed=seed, steps=steps, media_id=mid or None,
                          trim_start=start, trim_end=end, muted=item.get('muted', False)))
        for key, limit in (('chapter', 100), ('purpose', 1000), ('camera', 1000)):
            value = item.get(key, '')
            if not isinstance(value, str) or len(value) > limit:
                raise APIError(400, f'分镜 {key} 最多 {limit} 字')
            clean[-1][key] = value.strip()
    return clean


def state(identity=None):
    with db() as con:
        projects = [dict(r) for r in con.execute('SELECT id,name,revision,updated,project_type FROM projects ORDER BY updated DESC')]
        p = project(con, identity or projects[0]['id'])
        media = {r['id']: dict(r) for r in con.execute('SELECT id,duration,prompt,seed FROM media WHERE project_id=?', (p['id'],))}
        jobs = [dict(r) for r in con.execute('''SELECT j.id,j.project_id,j.scene_id,j.kind,j.status,j.error,
            j.created,j.started,j.finished,j.media_id,j.snapshot,t.task_id AS remote_task_id,t.phase AS remote_status,
            t.price AS remote_price,t.currency AS remote_currency,COALESCE(g.paused,0) AS generation_paused
            FROM jobs j LEFT JOIN video_api_tasks t ON t.job_id=j.id
            LEFT JOIN generation_controls g ON g.project_id=j.project_id ORDER BY j.created DESC LIMIT 200''')]
        for job in jobs:
            recipe = json.loads(job.pop('snapshot'))
            job['model'] = recipe.get('model_selection') if isinstance(recipe, dict) else None
        audio.public_state(con, p)
        candidates.attach(con, p)
        assets.attach(sys.modules[__name__], con, p)
        for scene in p['scenes']:
            scene['media'] = media.get(scene['media_id'])
        remote = video_api.public(con)
        selected_model = model_library.public_selection(sys.modules[__name__], con, p['id'])
        choices = model_library.profiles(sys.modules[__name__], con)
        video_choices = [dict(id='local:'+m['id'],name=m['name'],source='local',ready=local_runtime.configured(m)[0]) for m in choices.values() if m['kind']=='video']
        video_choices += [m for m in api_models.inventory(con) if m['kind']=='video']
        if SETTINGS['provider']!='local':video_choices += [dict(id='startup',name='演示' if SETTINGS['provider']=='demo' else '启动时配置的后端',source='startup',ready=SETTINGS['provider']!='local')]
    return dict(video_models=video_choices, video_model=selected_model, project=p, projects=projects, jobs=jobs, generation_paused=job_controls.paused(sys.modules[__name__],p['id']), provider=selected_model['provider'], speech=audio.status(sys.modules[__name__]), generator_capabilities=selected_model['capabilities'], local_video=selected_model['name'] if selected_model['source']=='local' else None, video_api=dict(remote,duration_seconds=selected_model['duration']))


def enqueue(identity, requested, export=False, connection=None, model_id=None):
    with (contextlib.nullcontext(connection) if connection is not None else db()) as con:
        p = project(con, identity)
        if p['project_type'] != 'video':
            raise ValueError('此操作仅适用于视频项目')
        if export:
            cut = editorial.cut_scenes(p)
            if not cut or any(not s['media_id'] for s in cut):
                raise APIError(400, '请先将素材加入剪辑，并完成剪辑中所有镜头的生成')
            if con.execute("SELECT 1 FROM jobs WHERE project_id=? AND kind='export' AND status IN ('queued','running')", (identity,)).fetchone():
                raise APIError(409, '整片正在导出，请稍候')
            snapshot = []
            for s in cut:
                m = con.execute('SELECT * FROM media WHERE id=?', (s['media_id'],)).fetchone()
                if not m or not Path(m['path']).is_file():
                    raise APIError(400, '素材文件缺失，请重新生成对应分镜')
                # Export the adopted take. The recipe may already describe a new
                # experiment and must not invalidate the user's existing cut.
                snapshot.append(dict(path=m['path'], scene_id=s['id'], trim_start=s.get('trim_start', 0),
                                     trim_end=s.get('trim_end', m['duration']), muted=s.get('muted', False)))
            extra = finishing.export_snapshot(sys.modules[__name__], con, p)
            entries = [(None, 'export', dict(video=snapshot, audio=audio.export_snapshot(sys.modules[__name__], con, p) + extra.pop('sounds'), **extra))]
        else:
            if not isinstance(requested, list) or not requested:
                raise APIError(400, '请选择要生成的分镜')
            wanted = set(requested)
            selected = model_library.resolve(sys.modules[__name__], con, identity, model_id)
            entries = []
            for s in p['scenes']:
                if s['id'] not in wanted:
                    continue
                if not s['prompt'].strip():
                    raise APIError(400, f'请填写「{s["title"]}」的提示词')
                if con.execute("SELECT 1 FROM jobs WHERE project_id=? AND scene_id=? AND status IN ('queued','running')", (identity, s['id'])).fetchone():
                    continue
                snapshot = {k: s[k] for k in ('id', 'title', 'prompt', 'seed', 'steps')}
                camera = s.get('camera', '')
                if camera and camera not in snapshot['prompt']:
                    snapshot['prompt'] += '\n镜头语言：' + camera
                snapshot['seed'] = s['seed'] or str(secrets.randbelow(2**64))
                snapshot['asset_inputs'] = assets.snapshot(sys.modules[__name__], con, identity, s['id'], selected['capabilities'])
                snapshot['model_selection'] = {k:selected[k] for k in ('id','name','source','kind','duration')}
                local_profile = selected['local']
                if local_profile:
                    if local_profile['engine'] == 'wan_i2v' and not snapshot['asset_inputs'].get('first_frame_path'):
                        raise ValueError('所选 Wan I2V 模型需要首帧模式和已确认定帧')
                    snapshot['local_model'] = local_profile
                else:
                    remote = selected['remote']
                    if remote:
                        if snapshot['asset_inputs'].get('first_frame_path'):
                            raise ValueError('当前 Moark H3 API 仅接入文生音视频，不支持首帧输入')
                        snapshot['seed'] = s['seed'] or str(secrets.randbelow(2**31))
                        if int(snapshot['seed']) >= 2**31:
                            raise ValueError('Moark H3 实验种子需要为 0～2147483647')
                        snapshot['remote_video'] = remote
                entries.append((s['id'], 'generate', snapshot))
            if wanted - {s['id'] for s in p['scenes']}:
                raise APIError(400, '分镜不存在，请刷新页面')
        ids = []
        for sid, kind, snapshot in entries:
            jid = uid()
            path = DATA / 'media' / f'{jid}.mp4'
            con.execute('INSERT INTO jobs(id,project_id,scene_id,kind,status,snapshot,path,created) VALUES(?,?,?,?,?,?,?,?)',
                        (jid, identity, sid, kind, 'queued', json.dumps(snapshot, ensure_ascii=False), str(path), time.time()))
            ids.append(jid)
    WAKE.set()
    return ids


def alive(job):
    with db() as con:
        row = con.execute('SELECT * FROM local_runs WHERE job_id=? ORDER BY created DESC LIMIT 1', (job['id'],)).fetchone()
        if row:
            local_runtime.reconcile(sys.modules[__name__], con)
            row = con.execute('SELECT * FROM local_runs WHERE id=?', (row['id'],)).fetchone()
            return row['status'] in ('starting', 'running', 'stopping')
    if not job['pid']:
        return False
    return platform_support.matching_process(job['pid'], [job['path']]) is not None


def generation_checkpoint(job):
    return job_controls.wait(sys.modules[__name__],job)


def run_job(job):
    if job['kind'] == 'image_edit':
        return image_editor.run_job(sys.modules[__name__], job)
    path = Path(job['path'])
    logpath = DATA / 'jobs' / f'{job["id"]}.log'
    snapshot = json.loads(job['snapshot'])
    managed = isinstance(snapshot, dict) and bool(snapshot.get('local_model'))
    if managed and not job['started']:
        with db() as con:
            prior = con.execute('SELECT created,pid FROM local_runs WHERE job_id=? LIMIT 1', (job['id'],)).fetchone()
        if prior:
            job = dict(job, started=prior['created'], pid=prior['pid'])
    process = None
    if isinstance(snapshot, dict) and snapshot.get('remote_video'):
        job_controls.wait(sys.modules[__name__],job)
        if not path.is_file():
            remote = snapshot['remote_video']
            # Persisted jobs name their concrete contract; never guess by model ID.
            adapter = remote.get('adapter_id', 'moark-h3')
            from . import model_adapters
            if model_adapters.get(adapter).transport != 'moark-video':
                raise ValueError('视频适配器未实现')
            video_api.generate(sys.modules[__name__], job, snapshot)
    elif not job['started']:
        if managed:
            request = dict(snapshot, output=str(path))
            request['first_frame_path'] = snapshot.get('asset_inputs', {}).get('first_frame_path')
            identity, process = local_runtime.start(sys.modules[__name__], snapshot['local_model'], request, job_id=job['id'])
            with db() as con:
                con.execute("UPDATE jobs SET pid=?,started=?,status=CASE WHEN status='cancelled' THEN status ELSE 'running' END WHERE id=?", (process.pid, time.time(), job['id']))
            logpath.write_text('本机直接推理，模型：' + snapshot['local_model']['name'] + '\n运行日志：/api/local-models/runs/' + identity + '/log\n')
            if job['kind'] == 'generate':
                job_controls.started(sys.modules[__name__], job)
            pause_check = (lambda: job_controls.wait(sys.modules[__name__],job)) if job['kind'] == 'generate' else None
            local_runtime.wait(sys.modules[__name__], identity, process, snapshot['local_model']['timeout'], pause_check=pause_check)
        elif job['kind'] == 'generate':
            args = generate_command(SETTINGS, snapshot, path)
        elif job['kind'] == 'speech':
            args = audio.command(sys.modules[__name__], snapshot, path)
        else:
            listing = DATA / 'jobs' / f'{job["id"]}.json'
            listing.write_text(json.dumps(snapshot, ensure_ascii=False))
            args = helper_command('render') + [str(listing), str(path)]
        if not managed:
            with logpath.open('ab', buffering=0) as logfile:
                process = platform_support.spawn(args, stdin=subprocess.DEVNULL, stdout=logfile,
                                           stderr=subprocess.STDOUT, env=platform_support.external_environment())
            with db() as con:
                con.execute("UPDATE jobs SET pid=?,started=?,status=CASE WHEN status='cancelled' THEN status ELSE 'running' END WHERE id=?", (process.pid, time.time(), job['id']))
            if job['kind'] == 'generate':
                job_controls.started(sys.modules[__name__],job)
            code = process.wait()
            if code != 0:
                raise RuntimeError(logpath.read_text(errors='replace')[-5000:] or f'任务退出码 {code}')
    else:
        # 服务重启后继续等待独立运行的子进程，避免重复提交 GPU 任务。
        while alive(job):
            time.sleep(2)
        if managed:
            with db() as con:
                local_runtime.reconcile(sys.modules[__name__], con)
                run = con.execute('SELECT status FROM local_runs WHERE job_id=? ORDER BY created DESC LIMIT 1', (job['id'],)).fetchone()
            if not run or run['status'] not in ('complete', 'cancelled'):
                raise ValueError('本地推理恢复失败，请查看模型运行记录')
    with db() as con:
        current_job = con.execute('SELECT status FROM jobs WHERE id=?', (job['id'],)).fetchone()
        if current_job['status'] == 'cancelled':
            return
    if not path.is_file():
        raise RuntimeError('任务进程已退出，未找到成品；请查看日志并重试')
    if job['kind'] == 'image':
        assets.complete_image(sys.modules[__name__], job, snapshot, path)
        return
    probe = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_format', '-of', 'json', str(path)]))
    duration = float(probe['format']['duration'])
    if job['kind'] == 'speech':
        if not math.isfinite(duration) or not 0 < duration <= 600:
            raise RuntimeError('对白输出时长无效')
        peaks = audio.waveform(path)
        with db() as con:
            con.execute('INSERT INTO audio_assets VALUES(?,?,?,?,?,?,?,?,?)', (job['id'], job['project_id'], job['scene_id'], str(path), duration, json.dumps(peaks), snapshot['text'], snapshot['voice_id'], snapshot['language']))
            p = project(con, job['project_id'])
            for clip in p['audio_clips']:
                if clip['id'] == job['scene_id']:
                    clip.update(asset_id=job['id'], trim_start=0, trim_end=duration)
            con.execute('UPDATE projects SET audio_json=?,revision=revision+1,updated=? WHERE id=?', (json.dumps(p['audio_clips'], ensure_ascii=False), time.time(), p['id']))
            con.execute("UPDATE jobs SET status='complete',finished=?,media_id=? WHERE id=?", (time.time(), job['id'], job['id']))
        return
    video_snapshot = snapshot.get('video', []) if isinstance(snapshot, dict) else snapshot
    expected = (snapshot['remote_video']['duration_seconds'] if snapshot.get('remote_video') else local_runtime.video_duration(snapshot.get('local_model'))) if job['kind'] == 'generate' else sum(s['trim_end'] - s['trim_start'] for s in video_snapshot)
    if not (isinstance(snapshot,dict) and snapshot.get('remote_video')) and abs(duration - expected) > 0.12:
        raise RuntimeError(f'成品时长不符：{duration} 秒，预期 {expected} 秒')
    thumb = thumbnail(path)
    with db() as con:
        if con.execute('SELECT status FROM jobs WHERE id=?',(job['id'],)).fetchone()['status'] == 'cancelled':
            return
        con.execute('INSERT INTO media VALUES(?,?,?,?,?,?,?,?)',
                    (job['id'], job['project_id'], job['scene_id'], str(path), str(thumb) if thumb else None,
                     duration, snapshot['prompt'] if job['kind'] == 'generate' else '',
                     snapshot['seed'] if job['kind'] == 'generate' else ''))
        if job['kind'] == 'generate':
            p = project(con, job['project_id'])
            for s in p['scenes']:
                if s['id'] == job['scene_id'] and not s['media_id']:
                    s.update(media_id=job['id'], trim_start=0, trim_end=round(duration * 24) / 24)
            save_project(con, p)
        con.execute("UPDATE jobs SET status='complete',finished=?,media_id=? WHERE id=?", (time.time(), job['id'], job['id']))


def worker():
    while not STOP.is_set():
        try:
            with db() as con:
                row = con.execute("""SELECT j.* FROM jobs j LEFT JOIN generation_controls g ON g.project_id=j.project_id
                    WHERE j.status IN ('running','queued') AND (j.kind!='generate' OR COALESCE(g.paused,0)=0)
                    ORDER BY CASE j.status WHEN 'running' THEN 0 ELSE 1 END,j.created LIMIT 1""").fetchone()
                job = dict(row) if row else None
                if job:
                    con.execute("UPDATE jobs SET status='running' WHERE id=?", (job['id'],))
            if job:
                usage_id = None
                try:
                    usage_id = usage.begin_job(sys.modules[__name__], job)
                    run_job(job)
                except video_api.Paused:
                    break
                except job_controls.Cancelled:
                    pass
                except Exception as exc:
                    with db() as con:
                        con.execute("UPDATE jobs SET status='failed',finished=?,error=? WHERE id=? AND status!='cancelled'", (time.time(), str(exc)[-6000:], job['id']))
                finally:
                    usage.finish_job(sys.modules[__name__], usage_id, job['id'])
            else:
                WAKE.wait(2)
                WAKE.clear()
            if 'production' in HARNESS.services:
                HARNESS.service('production').tick()
        except Exception as exc:
            print('worker:', exc, flush=True)
            time.sleep(2)


class Handler(BaseHTTPRequestHandler):
    server_version = 'Storyboard/1.0'

    def chat_stream(self, identity):
        with db() as con:
            project(con,identity)
        self.send_response(200)
        self.send_header('Content-Type','text/event-stream; charset=utf-8')
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Accel-Buffering','no')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Connection','close')
        self.end_headers()
        self.close_connection=True
        previous,heartbeat='',time.monotonic()
        try:
            while not STOP.is_set():
                with db() as con:
                    value=agent.history(sys.modules[__name__],con,identity)
                encoded=json.dumps(value,ensure_ascii=False)
                if encoded!=previous:
                    self.wfile.write(('data: '+encoded+'\n\n').encode('utf-8'))
                    self.wfile.flush();previous=encoded;heartbeat=time.monotonic()
                elif time.monotonic()-heartbeat>12:
                    self.wfile.write(b': heartbeat\n\n');self.wfile.flush();heartbeat=time.monotonic()
                STOP.wait(.1 if any(run['status']=='running' for run in value['runs']) else .5)
        except (BrokenPipeError,ConnectionResetError,OSError):
            pass

    def log_message(self, fmt, *args):
        if '/api/state' not in self.path:
            super().log_message(fmt, *args)

    def json_response(self, value, code=200):
        data = json.dumps(value, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(data)

    def check_origin(self):
        expected = PUBLIC_ORIGIN or 'http://' + self.headers.get('Host', '')
        origin = self.headers.get('Origin')
        if (origin and origin != expected) or self.headers.get('Sec-Fetch-Site') == 'cross-site':
            raise APIError(403, '请从工作台页面操作')

    def javascript_response(self, payload):
        self.send_response(200)
        self.send_header('Content-Type', 'text/javascript; charset=utf-8')
        self.send_header('Content-Length', str(len(payload)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(payload)

    def body(self):
        self.check_origin()
        if not self.headers.get('Content-Type', '').startswith('application/json'):
            raise APIError(415, '需要 application/json')
        size = int(self.headers.get('Content-Length', '0'))
        if not 0 < size <= 2_000_000:
            raise APIError(400, '请求内容为空或过大')
        value = json.loads(self.rfile.read(size))
        if not isinstance(value, dict):
            raise APIError(400, '请求需要 JSON 对象')
        return value

    def serve_file(self, path, download=False):
        if not path.is_file():
            raise APIError(404, '文件不存在')
        size = path.stat().st_size
        begin, end = 0, size - 1
        header = self.headers.get('Range')
        if header:
            match = re.fullmatch(r'bytes=(\d*)-(\d*)', header)
            if not match or not any(match.groups()):
                raise APIError(416, 'Range 无效')
            a, b = match.groups()
            begin = int(a) if a else max(0, size - int(b))
            end = min(size - 1, int(b)) if a and b else size - 1
            if begin > end or begin >= size:
                raise APIError(416, 'Range 超出文件长度')
        self.send_response(206 if header else 200)
        self.send_header('Content-Type', mimetypes.guess_type(path.name)[0] or 'application/octet-stream')
        self.send_header('Content-Length', str(end - begin + 1))
        self.send_header('Accept-Ranges', 'bytes')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; media-src 'self'; object-src 'none'; frame-ancestors 'none'")
        if header:
            self.send_header('Content-Range', f'bytes {begin}-{end}/{size}')
        if download:
            self.send_header('Content-Disposition', f'attachment; filename="{path.name}"')
        self.end_headers()
        with path.open('rb') as file:
            file.seek(begin)
            remaining = end - begin + 1
            while remaining > 0:
                chunk = file.read(min(1024 * 256, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def dispatch(self, method):
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)
        if image_editor.dispatch(self, sys.modules[__name__], method, path):
            return
        if path == '/desktop-preferences.js' and method == 'GET':
            return self.javascript_response(DESKTOP.preferences_script() if DESKTOP else b'window.StudioDesktopPreferences=null;')
        if path == '/api/desktop/preferences' and DESKTOP:
            if method != 'PUT':
                raise APIError(405, 'Method not allowed')
            DESKTOP.save_preferences(self.body())
            return self.json_response({'ok': True})
        if path == '/api/desktop/status' and method == 'GET' and DESKTOP:
            with db() as con:
                active = con.execute("SELECT count(*) FROM jobs WHERE status IN ('running','queued')").fetchone()[0]
                active += con.execute("SELECT count(*) FROM chat_runs WHERE status='running'").fetchone()[0]
                active += con.execute("SELECT count(*) FROM local_runs WHERE status IN ('starting','running','stopping')").fetchone()[0]
            return self.json_response({'busy': bool(active), 'active': active, 'locale': DESKTOP.preferences().get('magentic.locale', 'zh-CN')})
        if project_bundle.dispatch(self, sys.modules[__name__], method, path):
            return
        if job_controls.dispatch(self, sys.modules[__name__], method, path):
            return
        if model_library.dispatch(self, sys.modules[__name__], method, path, query):
            return
        if video_api.dispatch(self, sys.modules[__name__], method, path):
            return
        if (method == 'GET' or path.endswith('/finishing/sound-upload')) and finishing.dispatch(self, sys.modules[__name__], method, path):
            return
        if method == 'GET' and local_runtime.dispatch(self, sys.modules[__name__], method, path):
            return
        if method == 'GET' or (method == 'POST' and path.endswith('/asset-upload')):
            if assets.dispatch(self, sys.modules[__name__], method, path):
                return
        if method == 'GET':
            stream_match = re.fullmatch(r'/api/projects/([a-f0-9]{32})/chat/stream',path)
            if stream_match:
                return self.chat_stream(stream_match[1])
            chat_match = re.fullmatch(r'/api/projects/([a-f0-9]{32})/chat', path)
            if chat_match:
                with db() as con:
                    project(con, chat_match[1])
                    return self.json_response(agent.history(sys.modules[__name__], con, chat_match[1]))
            if path == '/api/model-providers':
                with db() as con:
                    return self.json_response(model_config.list_config(con))
            if path == '/api/state':
                return self.json_response(state(query.get('project', [None])[0]))
            if path == '/api/voices':
                with db() as con:
                    return self.json_response({'voices':[dict(r) for r in con.execute('SELECT id,name,duration FROM voices')], 'speech':audio.status(sys.modules[__name__], con)})
            audio_match = re.fullmatch(r'/(audio|voices|sounds)/([a-f0-9]{32})', path)
            if audio_match:
                with db() as con:
                    table = {'audio': 'audio_assets', 'voices': 'voices', 'sounds': 'sound_assets'}[audio_match[1]]
                    row = con.execute(f'SELECT path FROM {table} WHERE id=?', (audio_match[2],)).fetchone()
                if not row:
                    raise APIError(404, '对白音频不存在')
                return self.serve_file(Path(row['path']), 'download' in query)
            production_match = re.fullmatch(r'/api/projects/([a-f0-9]{32})/production', path)
            if production_match:
                return self.json_response(HARNESS.service('production').state(production_match[1]))
            if path == '/api/agent/plugins':
                return self.json_response({'plugins': HARNESS.inventory()})
            if path == '/api/extensions':
                with db() as con:
                    return self.json_response(extensions.inventory(sys.modules[__name__], con))
            skill_match = re.fullmatch(r'/api/extensions/skills/([A-Za-z0-9][A-Za-z0-9_.-]{0,79})', path)
            if skill_match:
                try:
                    return self.json_response(extensions.skill_detail(DATA, skill_match[1]))
                except (OSError, UnicodeError, ValueError):
                    raise APIError(404, '技能文件无法读取，请检查 UTF-8 编码、文件大小和路径') from None
            clipboard_match = re.fullmatch(r'/api/projects/([a-f0-9]{32})/edit/clipboard', path)
            if clipboard_match:
                return self.json_response(timeline.clipboard_state(sys.modules[__name__], clipboard_match[1]))
            if path == '/api/usage':
                with db() as con:
                    return self.json_response(usage.report(con, query))
            if path == '/api/agent/catalog':
                if 'creative_team' in HARNESS.services:
                    return self.json_response(HARNESS.service('creative_team').catalog())
                from .agents import ROLES
                return self.json_response({'agents': ROLES, 'styles': []})
            if path == '/api/health':
                return self.json_response({'ok': True, 'provider': SETTINGS['provider'], 'mode': 'local'})
            match = re.fullmatch(r'/media/([a-f0-9]{32})(/thumb)?', path)
            if match:
                with db() as con:
                    row = con.execute('SELECT path,thumb FROM media WHERE id=?', (match[1],)).fetchone()
                if not row or (match[2] and not row['thumb']):
                    raise APIError(404, '素材不存在')
                return self.serve_file(Path(row['thumb'] if match[2] else row['path']), 'download' in query)
            match = re.fullmatch(r'/api/jobs/([a-f0-9]{32})/log', path)
            if match:
                log = DATA / 'jobs' / f'{match[1]}.log'
                with db() as con:
                    row = con.execute('SELECT id FROM local_runs WHERE job_id=? ORDER BY created DESC LIMIT 1', (match[1],)).fetchone()
                managed_log = DATA / 'local-runtime' / f'{row[0]}.log' if row else log
                return self.json_response({'text': managed_log.read_text(errors='replace')[-12000:] if managed_log.exists() else '任务尚未开始'})
            static = {'/settings.css':'settings.css','/timeline-editor.js':'timeline-editor.js','/timeline-editor.css':'timeline-editor.css','/chat-sidebar.css': 'chat-sidebar.css', '/dropdowns.js': 'dropdowns.js', '/dropdowns.css': 'dropdowns.css', '/logo.svg': 'logo.svg', '/model-library.js': 'model-library.js', '/model-library.css': 'model-library.css', '/video-api.js': 'video-api.js', '/': 'index.html', '/logo.png': 'logo.png', '/favicon.png': 'favicon.png', '/header-menu.js': 'header-menu.js', '/workspace-theme.css': 'workspace-theme.css', '/i18n.js': 'i18n.js', '/desktop-preferences-client.js': 'desktop-preferences-client.js', '/locales.js': 'locales.js', '/app.js': 'app.js', '/style.css': 'style.css', '/models.js': 'models.js', '/provider-icons.svg': 'provider-icons.svg', '/layout-state.js': 'layout-state.js', '/workspace-layout.js': 'workspace-layout.js', '/workspaces.js': 'workspaces.js', '/chat-layout.js': 'chat-layout.js', '/chat-format.js': 'chat-format.js', '/markdown-editor.js': 'markdown-editor.js', '/chat.js': 'chat.js', '/agent-mentions.js': 'agent-mentions.js', '/usage.js': 'usage.js', '/finishing.js': 'finishing.js', '/candidates.js': 'candidates.js', '/audio.js': 'audio.js', '/production.js': 'production.js', '/references.js': 'references.js', '/workspace-references.js': 'workspace-references.js', '/assets.js': 'assets.js', '/local-models.js': 'local-models.js'}
            static.update({
                '/artplayer.js': 'artplayer.js', '/artplayer.css': 'artplayer.css',
                '/artplayer-LICENSE.txt': 'artplayer-LICENSE.txt',
                '/media-player.js': 'media-player.js', '/media-player.css': 'media-player.css',
                '/timeline-menu.js': 'timeline-menu.js',
                '/extensions.js': 'extensions.js', '/extensions.css': 'extensions.css',
                '/project-tabs.js':'project-tabs.js', '/project-hub.js':'project-hub.js', '/image-editor.js':'image-editor.js', '/image-library.js':'image-library.js', '/omni-studio.css':'omni-studio.css',
            })
            if path in static:
                return self.serve_file(ROOT / 'static' / static[path])
            raise APIError(404, '页面不存在')
        if method == 'POST' and path == '/api/voices/upload':
            return self.json_response(audio.upload_voice(self, sys.modules[__name__]), 201)
        match = re.fullmatch(r'/api/projects/([a-f0-9]{32})/upload', path)
        if method == 'POST' and match:
            return self.upload(match[1])
        body = self.body()
        if timeline.dispatch(self, sys.modules[__name__], method, path, body):
            return
        if finishing.dispatch(self, sys.modules[__name__], method, path, body):
            return
        if local_runtime.dispatch(self, sys.modules[__name__], method, path, body):
            return
        image_match = re.fullmatch(r'/api/projects/([a-f0-9]{32})/images/generate', path)
        if method == 'POST' and image_match:
            return self.json_response({'job_ids': [local_runtime.enqueue_image(sys.modules[__name__], image_match[1], body)]}, 202)
        if assets.dispatch(self, sys.modules[__name__], method, path, body):
            return
        if image_editor.dispatch(self, sys.modules[__name__], method, path, body):
            return
        candidate_match = re.fullmatch(r'/api/projects/([a-f0-9]{32})/scenes/([a-zA-Z0-9-]{1,64})/adopt', path)
        if method == 'POST' and candidate_match:
            identity, scene_id = candidate_match.groups()
            with db() as con:
                candidates.adopt(sys.modules[__name__], con, identity, scene_id,
                                 body.get('media_id'), body.get('revision'))
            return self.json_response(state(identity))
        approval_match = re.fullmatch(r'/api/projects/([a-f0-9]{32})/approvals/([a-f0-9]{32})', path)
        if method == 'POST' and approval_match:
            identity, approval_id = approval_match.groups()
            result = HARNESS.service('production').decide(identity, approval_id, body)
            return self.json_response({'result': result})
        audio_match = re.fullmatch(r'/api/projects/([a-f0-9]{32})/audio(/generate)?', path)
        if audio_match:
            identity, action = audio_match.groups()
            if method == 'PUT' and not action:
                with db() as con:
                    audio.save(sys.modules[__name__], con, identity, body.get('revision'), body.get('audio_clips'))
                return self.json_response(state(identity))
            if method == 'POST' and action == '/generate':
                with db() as con:
                    ids = audio.enqueue(sys.modules[__name__], con, identity, body.get('revision'), body.get('clip_ids'))
                return self.json_response({'job_ids':ids}, 202)
        chat_match = re.fullmatch(r'/api/projects/([a-f0-9]{32})/chat', path)
        if method == 'POST' and chat_match:
            # Use the running module instance, including its configured DATA / worker queue.
            jid = agent.submit(sys.modules[__name__], chat_match[1], body)
            return self.json_response({'run_id': jid}, 202)
        if path == '/api/agent-models' and method == 'PUT':
            with db() as con:
                model_config.save_settings(con, body)
                if body.get('default'):
                    con.execute("DELETE FROM local_bindings WHERE kind='text'")
                return self.json_response(model_config.list_config(con))
        text_models = re.fullmatch(r'/api/provider-models/([a-f0-9]{32,64})', path)
        if text_models and method == 'PUT':
            with db() as con:
                old = model_config.public(model_config.get_provider(con, text_models[1]))
                if not isinstance(body.get('models'), list) or any(not isinstance(m,dict) or m.get('kind','text')!='text' for m in body['models']):
                    raise ValueError('文本模型配置无效')
                model_config.save(con, DATA, dict(old, models=body['models'], updated=body.get('updated')), text_models[1])
                return self.json_response(model_config.list_config(con))
        match = re.fullmatch(r'/api/model-providers(?:/([a-f0-9]{32,64})(/test|/models)?)?', path)
        if match:
            identity, action = match.groups()
            if (method == 'POST' and identity is None) or (method == 'PUT' and identity and not action):
                with db() as con:
                    model_config.save(con, DATA, body, identity)
                with db() as con:
                    model_config.cleanup_keys(con, DATA)
                    return self.json_response(model_config.list_config(con))
            if method == 'DELETE' and identity and not action:
                with db() as con:
                    model_config.get_provider(con, identity)
                    con.execute('DELETE FROM model_providers WHERE id=?', (identity,))
                    con.execute('DELETE FROM provider_text_models WHERE provider_id=?',(identity,))
                    con.execute('DELETE FROM api_model_options WHERE provider_id=?',(identity,))
                    model_config.prune_settings(con)
                with db() as con:
                    model_config.cleanup_keys(con, DATA)
                    return self.json_response(model_config.list_config(con))
            if method == 'POST' and identity and action in ('/test', '/models'):
                # Network I/O stays outside the database transaction.
                with db() as con:
                    row = model_config.get_provider(con, identity)
                result = model_config.discover(DATA, row) if action == '/models' else model_config.test_connection(DATA, row, body.get('model_alias'))
                return self.json_response(result)
        if method == 'POST' and path == '/api/projects':
            name = str(body.get('name', '未命名项目')).strip()
            if not 1 <= len(name) <= 80:
                raise APIError(400, '项目名称需要 1～80 字')
            identity = uid()
            project_type = body.get('project_type', 'video')
            if project_type not in ('video', 'image'):
                raise ValueError('项目类型无效')
            document = image_editor.blank(body.get('width',1536), body.get('height',1024)) if project_type == 'image' else None
            with db() as con:
                con.execute('INSERT INTO projects(id,name,scenes_json,revision,updated,project_type) VALUES(?,?,?,0,?,?)', (identity, name, json.dumps([new_scene()] if project_type == 'video' else []), time.time(), project_type))
                if document is not None:
                    con.execute('INSERT INTO image_documents VALUES(?,0,?)',(identity,json.dumps(document)))
            return self.json_response(state(identity), 201)
        match = re.fullmatch(r'/api/projects/([a-f0-9]{32})(/generate|/export)?', path)
        if match:
            identity, action = match.groups()
            if method == 'PUT' and action is None:
                with db() as con:
                    update_project(con, identity, body)
                return self.json_response(state(identity))
            if method == 'POST' and action in ('/generate', '/export'):
                jobs = enqueue(identity, body.get('scene_ids'), export=action == '/export', model_id=body.get('model_id'))
                return self.json_response({'job_ids': jobs}, 202)
        match = re.fullmatch(r'/api/jobs/([a-f0-9]{32})/cancel', path)
        if method == 'POST' and match:
            with db() as con:
                row = con.execute('SELECT status FROM jobs WHERE id=?', (match[1],)).fetchone()
                if not row or row['status'] != 'queued':
                    raise APIError(409, '只能移除尚未开始的排队任务')
                con.execute("UPDATE jobs SET status='cancelled',finished=? WHERE id=?", (time.time(), match[1]))
            return self.json_response({'ok': True})
        raise APIError(404, '接口不存在')

    def upload(self, identity):
        self.check_origin()
        if self.headers.get('Content-Type') != 'application/octet-stream':
            raise APIError(415, '上传需要 application/octet-stream')
        size = int(self.headers.get('Content-Length', '0'))
        if not 0 < size <= 1024 ** 3:
            raise APIError(400, '视频大小应在 1GB 以内')
        revision = int(self.headers.get('X-Project-Revision', '-1'))
        with db() as con:
            p = project(con, identity)
            if p['revision'] != revision:
                raise APIError(409, '项目已更新，请刷新后重新导入')
            if len(p['scenes']) >= 100:
                raise APIError(400, '每个项目最多 100 个分镜')
        mid = uid()
        dest = DATA / 'media' / f'{mid}.mp4'
        thumb = None
        try:
            with tempfile.TemporaryDirectory(dir=DATA / 'media') as temporary:
                raw = Path(temporary) / 'upload'
                with raw.open('wb') as file:
                    remaining = size
                    self.connection.settimeout(120)
                    while remaining:
                        chunk = self.rfile.read(min(1024 * 1024, remaining))
                        if not chunk:
                            raise APIError(400, '上传中断')
                        file.write(chunk)
                        remaining -= len(chunk)
                try:
                    info = inspect(raw)
                except subprocess.SubprocessError:
                    raise APIError(400, '无法识别视频文件')
                if not any(s['codec_type'] == 'video' for s in info.get('streams', [])):
                    raise APIError(400, '文件不包含视频轨道')
                duration = float(info['format']['duration'])
                if not math.isfinite(duration) or not 1 / 24 <= duration <= 3600:
                    raise APIError(400, '导入视频需要在一帧至 1 小时之间')
                # 转成可预览的 MP4，同时移除上传文件的原始元数据。
                subprocess.run(['ffmpeg', '-n', '-v', 'error', '-i', str(raw), '-map', '0:v:0', '-map', '0:a:0?',
                                '-vf', 'scale=864:480:force_original_aspect_ratio=decrease,pad=864:480:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24',
                                '-map_metadata', '-1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'fast',
                                '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', str(dest)],
                               check=True, capture_output=True, timeout=1800)
            duration = float(inspect(dest)['format']['duration'])
            thumb = thumbnail(dest)
            title = urllib.parse.unquote(self.headers.get('X-File-Name', '导入视频'))
            title = Path(title).stem[:90] or '导入视频'
            scene = new_scene(title)
            scene.update(media_id=mid, trim_end=round(min(duration, 5) * 24) / 24)
            with db() as con:
                p = project(con, identity)
                if p['revision'] != revision or len(p['scenes']) >= 100:
                    raise APIError(409, '导入期间项目已更新，请重新导入')
                con.execute('INSERT INTO media VALUES(?,?,?,?,?,?,?,?)',
                            (mid, identity, scene['id'], str(dest), str(thumb) if thumb else None, duration, '__import__', ''))
                p['scenes'].append(scene)
                p['timeline_order'].append(scene['id'])
                save_project(con, p)
            return self.json_response(state(identity), 201)
        except BaseException:
            dest.unlink(missing_ok=True)
            if thumb:
                thumb.unlink(missing_ok=True)
            raise

    def handle_request(self, method):
        try:
            # Accept the connection's local destination, including an explicitly
            # enabled LAN listener, without accepting arbitrary DNS Host names.
            host = urllib.parse.urlsplit('http://' + self.headers.get('Host', '')).hostname
            allowed_hosts = {'localhost', '127.0.0.1', '::1', self.connection.getsockname()[0]}
            if PUBLIC_ORIGIN:
                allowed_hosts.add(urllib.parse.urlsplit(PUBLIC_ORIGIN).hostname)
            if host not in allowed_hosts:
                raise APIError(403, '请通过本机地址或服务监听的 IP 访问')
            if DESKTOP and not DESKTOP.authenticated(self):
                raise APIError(401, 'Desktop session required')
            self.dispatch(method)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except APIError as exc:
            self.json_response({'error': exc.message}, exc.status)
        except (ValueError, TypeError, KeyError) as exc:
            self.json_response({'error': f'参数错误：{exc}'}, 400)
        except Exception as exc:
            print('request error:', repr(exc), flush=True)
            self.json_response({'error': '服务处理失败，请查看工作台日志'}, 500)

    def do_GET(self):
        self.handle_request('GET')

    def do_POST(self):
        self.handle_request('POST')

    def do_PUT(self):
        self.handle_request('PUT')

    def do_DELETE(self):
        self.handle_request('DELETE')


def main():
    global DATA, LOCAL_MODELS, DESKTOP, PUBLIC_ORIGIN
    parser = argparse.ArgumentParser(description='magentic：视频生成与剪辑工作台')
    parser.add_argument('--host', default='127.0.0.1', help='监听地址；局域网使用 0.0.0.0 或本机局域网 IP')
    parser.add_argument('--port', type=int, default=8189)
    parser.add_argument('--data-dir', type=Path, default=DATA)
    parser.add_argument('--provider', choices=['demo', 'command', 'local'], default=SETTINGS['provider'])
    parser.add_argument('--generator-script', default=SETTINGS['generator_script'])
    parser.add_argument('--generator-capabilities', default=os.environ.get('STORY_GENERATOR_CAPABILITIES', ''), help='适配器实际支持的能力，首帧为 first_frame；需支持 --first-frame 参数')
    parser.add_argument('--demo-video', default=SETTINGS['demo_video'], help='可选：将本地示例视频复制到初始项目')
    parser.add_argument('--local-models', default=os.environ.get('STORY_LOCAL_MODELS', ''), help='管理员本地模型清单 JSON；独立进程直接推理')
    parser.add_argument('--agent-profile', help='可信插件组合 JSON 路径；修改后重启生效')
    parser.add_argument('--tts-python', default=SETTINGS['tts_python'])
    parser.add_argument('--tts-script', default=SETTINGS['tts_script'], help='可执行语音适配器')
    parser.add_argument('--indextts-repo', default=SETTINGS['indextts_repo'])
    parser.add_argument('--indextts-models', default=SETTINGS['indextts_models'])
    parser.add_argument('--desktop', action='store_true', help='Private loopback service owned by the desktop host')
    parser.add_argument('--public-origin', default=os.environ.get('STORY_PUBLIC_ORIGIN'), help='External http(s) origin behind a trusted reverse proxy')
    args = parser.parse_args()
    configure_media()
    if args.desktop:
        if args.host != '127.0.0.1':
            parser.error('Desktop service must listen on 127.0.0.1')
        # Desktop resources and user data live separately from the installation.
        if '--data-dir' not in sys.argv:
            args.data_dir = default_desktop_data()
        if not args.local_models:
            candidate = args.data_dir / 'local-models.json'
            if candidate.is_file():
                args.local_models = str(candidate)
    if args.public_origin:
        origin = urllib.parse.urlsplit(args.public_origin)
        if origin.scheme not in ('http', 'https') or not origin.netloc or origin.path not in ('', '/') or origin.query or origin.fragment or origin.username or origin.password:
            parser.error('public-origin must be an http(s) origin without credentials or a path')
        PUBLIC_ORIGIN = args.public_origin.rstrip('/')
    LOCAL_MODELS = local_runtime.load_manifest(args.local_models)
    for key in ('tts_python', 'tts_script', 'indextts_repo', 'indextts_models'):
        value = getattr(args, key)
        SETTINGS[key] = str(Path(value).expanduser().resolve()) if value else ''
    SETTINGS.update(provider=args.provider, generator_script=str(Path(args.generator_script).expanduser().resolve()) if args.generator_script else '', demo_video=args.demo_video)
    for command in ('ffmpeg', 'ffprobe'):
        if not shutil.which(command):
            parser.error(f'缺少 {command}，请先安装 FFmpeg')
    capabilities = [value.strip() for value in args.generator_capabilities.split(',') if value.strip()]
    if set(capabilities) - {'first_frame'} or (capabilities and args.provider != 'command'):
        parser.error('仅 command 后端可声明 first_frame 能力')
    SETTINGS['generator_capabilities'] = capabilities
    DATA = args.data_dir.resolve()
    DATA.mkdir(parents=True, exist_ok=True)
    with platform_support.FileLock(DATA / '.server.lock', blocking=False):
        server = ThreadingHTTPServer((args.host, args.port), Handler)
        # A signal handler cannot call shutdown on the serve_forever thread.
        # Docker's SIGTERM therefore delegates shutdown to a short-lived thread.
        import signal
        def terminate(*_):
            STOP.set()
            WAKE.set()
            threading.Thread(target=server.shutdown, daemon=True).start()
        signal.signal(signal.SIGTERM, terminate)
        initialize()
        agent.start(sys.modules[__name__], args.agent_profile)
        threading.Thread(target=worker, daemon=True).start()
        if args.desktop:
            from .desktop import Session
            DESKTOP = Session(DATA)
            # Private parent pipe only. Never copy this line into a public log.
            print(json.dumps({'event': 'ready', 'port': server.server_port, 'session': DESKTOP.token, 'protocol': 1}), flush=True)
            def parent_lease():
                # The Rust host holds stdin open. EOF means normal exit or crash.
                for _ in sys.stdin:
                    pass
                STOP.set()
                WAKE.set()
                platform_support.stop_children()
                server.shutdown()
            threading.Thread(target=parent_lease, daemon=True).start()
        else:
            print(f'分镜工作台：http://{args.host}:{server.server_port}', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            STOP.set()
            WAKE.set()
            platform_support.stop_children()
            server.server_close()


if __name__ == '__main__':
    main()
