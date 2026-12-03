"""Dialogue clips, reference voices, waveform data and speech jobs."""
import json
import math
import os
import subprocess
import sys
import tempfile
import time
import urllib.parse
from pathlib import Path


def initialize(con):
    if 'audio_json' not in {row[1] for row in con.execute('PRAGMA table_info(projects)')}:
        con.execute("ALTER TABLE projects ADD COLUMN audio_json TEXT NOT NULL DEFAULT '[]'")
    con.executescript('''
    CREATE TABLE IF NOT EXISTS voices(id TEXT PRIMARY KEY,name TEXT NOT NULL,path TEXT NOT NULL,duration REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS audio_assets(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,clip_id TEXT NOT NULL,
        path TEXT NOT NULL,duration REAL NOT NULL,waveform TEXT NOT NULL,text TEXT NOT NULL,voice_id TEXT NOT NULL,language TEXT NOT NULL DEFAULT 'ZH');
    CREATE UNIQUE INDEX IF NOT EXISTS active_speech ON jobs(project_id,scene_id)
        WHERE kind='speech' AND status IN ('queued','running');
    ''')

    if 'language' not in {row[1] for row in con.execute('PRAGMA table_info(audio_assets)')}:
        con.execute("ALTER TABLE audio_assets ADD COLUMN language TEXT NOT NULL DEFAULT 'ZH'")

def public_state(con, project):
    rows = {r['id']: dict(r) for r in con.execute('SELECT id,duration,waveform,text,voice_id,language FROM audio_assets WHERE project_id=?', (project['id'],))}
    for clip in project['audio_clips']:
        asset = rows.get(clip['asset_id'])
        if asset:
            asset['waveform'] = json.loads(asset['waveform'])
        clip['asset'] = asset


def validate(con, identity, clips):
    if not isinstance(clips, list) or len(clips) > 100:
        raise ValueError('每个项目最多 100 条对白')
    import re
    clean, ids = [], set()
    for c in clips:
        if not isinstance(c, dict):
            raise ValueError('对白格式错误')
        cid = c.get('id', '')
        if not isinstance(cid, str) or not re.fullmatch(r'[A-Za-z0-9-]{1,64}', cid) or cid in ids:
            raise ValueError('对白编号无效或重复')
        text, title, voice = c.get('text', ''), c.get('title', ''), c.get('voice_id')
        if not isinstance(text, str) or len(text) > 5000 or not isinstance(title, str) or not 1 <= len(title.strip()) <= 100:
            raise ValueError('对白标题需要 1～100 字，文本最多 5000 字')
        if voice is not None and (not isinstance(voice, str) or not con.execute('SELECT 1 FROM voices WHERE id=?', (voice,)).fetchone()):
            raise ValueError('音色不存在')
        lang = c.get('language', 'ZH')
        if lang not in ('ZH', 'EN', 'JA'):
            raise ValueError('语言需要为 ZH / EN / JA')
        asset_id = c.get('asset_id')
        asset = con.execute('SELECT * FROM audio_assets WHERE id=? AND project_id=? AND clip_id=?', (asset_id, identity, cid)).fetchone() if isinstance(asset_id, str) else None
        if asset_id and not asset:
            raise ValueError('音频不属于当前对白')
        vals = {k: c.get(k, default) for k, default in [('start', 0), ('trim_start', 0), ('trim_end', asset['duration'] if asset else 5), ('volume', 1)]}
        if any(type(v) not in (int, float) or not math.isfinite(v) for v in vals.values()):
            raise ValueError('音轨参数需要有限数值')
        if not 0 <= vals['start'] <= 3600 or not 0 <= vals['trim_start'] < vals['trim_end'] <= (asset['duration'] + .001 if asset else 3600) or not 0 <= vals['volume'] <= 4:
            raise ValueError('对白起点、裁切范围或音量无效')
        if type(c.get('muted', False)) is not bool:
            raise ValueError('对白静音参数无效')
        ids.add(cid)
        clean.append(dict(id=cid, title=title.strip(), text=text.strip(), voice_id=voice, language=lang,
                          asset_id=asset_id or None, muted=c.get('muted', False), **vals))
    return clean


def save(app, con, identity, revision, clips, bump=True):
    p = app.project(con, identity)
    if revision != p['revision']:
        raise app.APIError(409, '项目已更新，请同步后再编辑对白')
    clips = validate(con, identity, clips)
    index = {c['id']: c for c in clips}
    old = {c['id']: c for c in p['audio_clips']}
    active = con.execute("SELECT scene_id FROM jobs WHERE project_id=? AND kind='speech' AND status IN ('queued','running')", (identity,))
    for row in active:
        cid = row['scene_id']
        if cid not in index or any(index[cid][k] != old[cid][k] for k in ('text', 'voice_id', 'language', 'asset_id')):
            raise app.APIError(409, '生成中的对白不能删除或修改文本、音色')
    con.execute(f'UPDATE projects SET audio_json=?,revision=revision+{1 if bump else 0},updated=? WHERE id=?',
                (json.dumps(clips, ensure_ascii=False), time.time(), identity))


def enqueue(app, con, identity, revision, clip_ids):
    p = app.project(con, identity)
    if revision != p['revision']:
        raise app.APIError(409, '项目已更新，请刷新')
    if not isinstance(clip_ids, list) or not clip_ids or any(not isinstance(cid, str) for cid in clip_ids) or set(clip_ids) - {c['id'] for c in p['audio_clips']}:
        raise ValueError('请选择当前项目的对白')
    ready = status(app, con)
    if not ready['ready']:
        raise ValueError(ready['message'])
    ids = []
    for clip in p['audio_clips']:
        if clip['id'] not in clip_ids:
            continue
        if not clip['text'] or not clip['voice_id']:
            raise ValueError('请先填写对白文本并选择参考音色')
        voice = con.execute('SELECT path FROM voices WHERE id=?', (clip['voice_id'],)).fetchone()
        if not voice or not Path(voice['path']).is_file():
            raise ValueError('参考音色文件缺失')
        if con.execute("SELECT 1 FROM jobs WHERE project_id=? AND scene_id=? AND kind='speech' AND status IN ('queued','running')", (identity, clip['id'])).fetchone():
            continue
        jid = app.uid()
        snapshot = dict(clip, voice_path=voice['path'])
        from . import local_runtime
        profile = local_runtime.snapshot(app, con, 'speech')
        if profile:
            snapshot['local_model'] = profile
        con.execute('INSERT INTO jobs(id,project_id,scene_id,kind,status,snapshot,path,created) VALUES(?,?,?,?,?,?,?,?)',
                    (jid, identity, clip['id'], 'speech', 'queued', json.dumps(snapshot, ensure_ascii=False),
                     str(app.DATA / 'audio' / f'{jid}.wav'), time.time()))
        ids.append(jid)
    app.WAKE.set()
    return ids


def status(app, connection=None):
    from . import local_runtime
    import contextlib
    if hasattr(app, 'LOCAL_MODELS'):
        with (contextlib.nullcontext(connection) if connection is not None else app.db()) as con:
            row = con.execute("SELECT model_id FROM local_bindings WHERE kind='speech'").fetchone()
            if row:
                profile = app.LOCAL_MODELS.get(row['model_id'])
                ready, message = local_runtime.configured(profile) if profile else (False, '已选择的本地语音模型未注册')
                return dict(provider='local', ready=ready, message=message, name=profile['name'] if profile else row['model_id'])
    settings = app.SETTINGS
    if settings['tts_provider'] == 'demo':
        return dict(provider='demo', ready=True, message='演示音频（测试音，不是语音）')
    script = settings.get('tts_script')
    if script:
        ready = Path(script).is_file() and os.access(script, os.X_OK)
    else:
        repo, models = Path(settings['indextts_repo']), Path(settings['indextts_models'])
        ready = (repo / 'indextts/infer_v2_5.py').is_file() and (models / 'config.yaml').is_file() and Path(settings['tts_python']).is_file()
    return dict(provider='indextts2.5', ready=ready, message='IndexTTS 2.5 已配置' if ready else 'IndexTTS 2.5 尚未部署：请配置语音环境、权重目录或语音适配脚本')


def command(app, snapshot, output):
    script = app.SETTINGS.get('tts_script')
    if script:
        return [script, '--text', snapshot['text'], '--voice', snapshot['voice_path'], '--language', snapshot['language'], '-o', str(output)]
    return [app.SETTINGS['tts_python'] if app.SETTINGS['tts_provider'] != 'demo' else sys.executable,
            str(Path(__file__).with_name('speech_worker.py')), '--provider', app.SETTINGS['tts_provider'],
            '--repo', app.SETTINGS['indextts_repo'], '--models', app.SETTINGS['indextts_models'],
            '--text', snapshot['text'], '--voice', snapshot['voice_path'], '--language', snapshot['language'], '-o', str(output)]


def waveform(path):
    import array
    raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(path), '-t', '3600', '-ac', '1', '-ar', '400', '-f', 's16le', '-'])
    samples = array.array('h', raw)
    if sys.byteorder != 'little':
        samples.byteswap()
    count = min(240, len(samples))
    return [round(max(abs(x) for x in samples[i * len(samples)//count:(i+1)*len(samples)//count]) / 32768, 4) for i in range(count)] if count else []


def export_snapshot(app, con, project):
    result = []
    from .editorial import cut_scenes
    video_duration = sum(s['trim_end'] - s['trim_start'] for s in cut_scenes(project))
    for clip in project['audio_clips']:
        if clip['muted']:
            continue
        row = con.execute('SELECT * FROM audio_assets WHERE id=? AND project_id=? AND clip_id=?',
                          (clip['asset_id'], project['id'], clip['id'])).fetchone()
        if not row or row['text'] != clip['text'] or row['voice_id'] != clip['voice_id'] or row['language'] != clip['language']:
            raise ValueError('请先生成所有未静音的对白，修改文本或音色后需重新生成')
        if not Path(row['path']).is_file():
            raise ValueError('对白音频文件缺失')
        if clip['start'] >= video_duration or clip['start'] + clip['trim_end'] - clip['trim_start'] > video_duration + .05:
            raise ValueError('对白超出视频时间线，请移动或裁切对白后导出')
        result.append(dict(path=row['path'], start=clip['start'], trim_start=clip['trim_start'], trim_end=clip['trim_end'], volume=clip['volume']))
    return result


def upload_voice(handler, app):
    origin = handler.headers.get('Origin')
    if (origin and origin != 'http://' + handler.headers.get('Host', '')) or handler.headers.get('Sec-Fetch-Site') == 'cross-site':
        raise app.APIError(403, '请从工作台上传')
    if handler.headers.get('Content-Type') != 'application/octet-stream':
        raise ValueError('音色上传需要 application/octet-stream')
    size = int(handler.headers.get('Content-Length', 0))
    if not 0 < size <= 30 * 1024**2:
        raise ValueError('参考音色最多 30MB')
    identity = app.uid()
    dest = app.DATA / 'voices' / f'{identity}.wav'
    try:
        with tempfile.TemporaryDirectory(dir=app.DATA / 'voices') as temp:
            raw = Path(temp) / 'reference'
            handler.connection.settimeout(120)
            with raw.open('wb') as output:
                remaining = size
                while remaining:
                    block = handler.rfile.read(min(remaining, 1024**2))
                    if not block:
                        raise ValueError('音色上传中断')
                    output.write(block)
                    remaining -= len(block)
            info = app.inspect(raw)
            duration = float(info['format']['duration'])
            if not math.isfinite(duration) or not 1 <= duration <= 60 or not any(s['codec_type'] == 'audio' for s in info['streams']):
                raise ValueError('请上传 1～60 秒的参考人声')
            subprocess.run(['ffmpeg', '-n', '-v', 'error', '-i', str(raw), '-vn', '-ac', '1', '-ar', '24000', str(dest)], check=True, capture_output=True, timeout=60)
        title = Path(urllib.parse.unquote(handler.headers.get('X-File-Name', '参考音色'))).stem[:100]
        with app.db() as con:
            con.execute('INSERT INTO voices VALUES(?,?,?,?)', (identity, title or '参考音色', str(dest), duration))
        return dict(id=identity, name=title, duration=duration)
    except (subprocess.SubprocessError, KeyError, TypeError) as exc:
        dest.unlink(missing_ok=True)
        raise ValueError('无法解码参考音频，请上传有效的人声文件') from exc
    except BaseException:
        dest.unlink(missing_ok=True)
        raise
