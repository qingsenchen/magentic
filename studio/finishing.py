"""Independent subtitles, soundtrack clips and output settings.

All edits share project revisions. Renderers receive immutable, resolved snapshots;
HTTP and agent adapters never accept filesystem paths from the client.
"""
import json
import math
from pathlib import Path
import re
import subprocess
import tempfile
import time
import urllib.parse

DEFAULT_OUTPUT = dict(width=864, height=480, fps=24, fit='contain', burn_subtitles=False)


def initialize(con):
    if 'finishing_json' not in {r[1] for r in con.execute('PRAGMA table_info(projects)')}:
        con.execute("ALTER TABLE projects ADD COLUMN finishing_json TEXT NOT NULL DEFAULT '{}'")
    con.execute('''CREATE TABLE IF NOT EXISTS sound_assets(
        id TEXT PRIMARY KEY,project_id TEXT NOT NULL,name TEXT NOT NULL,path TEXT NOT NULL,
        duration REAL NOT NULL,waveform TEXT NOT NULL)''')


def hydrate(project):
    raw = json.loads(project.pop('finishing_json', '{}'))
    project['finishing'] = dict(output={**DEFAULT_OUTPUT, **raw.get('output', {})},
                                subtitles=raw.get('subtitles', []), sounds=raw.get('sounds', []))


def numeric(value, low, high):
    return type(value) in (int, float) and math.isfinite(value) and low <= value <= high


def output_settings(value):
    if not isinstance(value, dict) or set(value) - set(DEFAULT_OUTPUT):
        raise ValueError('导出设置格式错误')
    out = {**DEFAULT_OUTPUT, **value}
    if any(type(out[k]) is not int or not 64 <= out[k] <= 3840 or out[k] % 2 for k in ('width', 'height')):
        raise ValueError('宽高需要为 64～3840 的偶数')
    if out['width'] * out['height'] > 3840 * 2160 or out['fps'] not in (24, 25, 30, 50, 60) or type(out['fps']) is not int:
        raise ValueError('导出分辨率或帧率无效')
    if out['fit'] not in ('contain', 'cover') or type(out['burn_subtitles']) is not bool:
        raise ValueError('画面适配或字幕设置无效')
    return out


def validate(con, identity, value):
    if not isinstance(value, dict) or set(value) - {'output', 'subtitles', 'sounds'}:
        raise ValueError('项目制作属性格式错误')
    subtitles, sounds = value.get('subtitles', []), value.get('sounds', [])
    if not isinstance(subtitles, list) or len(subtitles) > 5000:
        raise ValueError('每个项目最多 5000 条字幕')
    if not isinstance(sounds, list) or len(sounds) > 100:
        raise ValueError('每个项目最多 100 段配乐或音效')
    clean_subtitles, clean_sounds = [], []
    for collection, target, is_subtitle in ((subtitles, clean_subtitles, True), (sounds, clean_sounds, False)):
        seen = set()
        for item in collection:
            allowed = {'id', 'start', 'end', 'text'} if is_subtitle else {'id', 'asset_id', 'start', 'trim_start', 'trim_end', 'volume', 'fade_in', 'fade_out', 'muted'}
            if not isinstance(item, dict) or set(item) - allowed:
                raise ValueError('字幕或配乐格式错误')
            cid = item.get('id')
            if not isinstance(cid, str) or not re.fullmatch(r'[A-Za-z0-9-]{1,64}', cid) or cid in seen:
                raise ValueError('字幕或配乐编号无效或重复')
            seen.add(cid)
            if not numeric(item.get('start'), 0, 3600):
                raise ValueError('时间起点需要为 0～3600 秒')
            if is_subtitle:
                text, end = item.get('text'), item.get('end')
                if not isinstance(text, str) or not text.strip() or len(text) > 2000 or '\x00' in text:
                    raise ValueError('每条字幕需要 1～2000 字')
                if not numeric(end, item['start'] + .001, 3600):
                    raise ValueError('字幕出点需要大于入点，且不超过 3600 秒')
                target.append(dict(id=cid, start=item['start'], end=end, text=text))
            else:
                aid = item.get('asset_id')
                row = con.execute('SELECT duration FROM sound_assets WHERE id=? AND project_id=?', (aid, identity)).fetchone() if isinstance(aid, str) else None
                if not row:
                    raise ValueError('配乐素材不存在或不属于当前项目')
                vals = {k: item.get(k, default) for k, default in [('trim_start', 0), ('trim_end', row['duration']), ('volume', 1), ('fade_in', 0), ('fade_out', 0)]}
                if not numeric(vals['trim_start'], 0, row['duration']) or not numeric(vals['trim_end'], vals['trim_start'] + .001, row['duration'] + .001) or not numeric(vals['volume'], 0, 4):
                    raise ValueError('配乐裁切或音量无效')
                duration = vals['trim_end'] - vals['trim_start']
                if any(not numeric(vals[k], 0, duration) for k in ('fade_in', 'fade_out')) or type(item.get('muted', False)) is not bool:
                    raise ValueError('淡入淡出或静音参数无效')
                target.append(dict(id=cid, asset_id=aid, start=item['start'], muted=item.get('muted', False), **vals))
    return dict(output=output_settings(value.get('output', {})), subtitles=sorted(clean_subtitles, key=lambda s: s['start']), sounds=clean_sounds)


def save(app, con, identity, body):
    p = app.project(con, identity)
    if body.get('revision') != p['revision']:
        raise app.APIError(409, '项目已更新，请刷新后重试')
    value = validate(con, identity, body.get('finishing'))
    con.execute('UPDATE projects SET finishing_json=?,revision=revision+1,updated=? WHERE id=?', (json.dumps(value, ensure_ascii=False), time.time(), identity))
    return value


_TIMESTAMP = re.compile(r'^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})$')


def parse_subtitles(text, make_id):
    """Accept plain SRT/VTT cue text; timing settings are ignored, markup stays text."""
    if not isinstance(text, str) or len(text) > 2_000_000:
        raise ValueError('字幕文件过大')
    blocks = re.split(r'\n[ \t]*\n', text.lstrip('\ufeff').replace('\r\n', '\n').replace('\r', '\n').strip())
    result = []
    def stamp(raw):
        # WebVTT permits MM:SS.mmm as well as HH:MM:SS.mmm.
        if raw.count(':') == 1: raw = '00:' + raw
        match = _TIMESTAMP.fullmatch(raw)
        if not match: raise ValueError('字幕时间码无效')
        h, m, s, ms = map(int, match.groups())
        if m > 59 or s > 59: raise ValueError('字幕时间码无效')
        return h * 3600 + m * 60 + s + ms / 1000
    for block in blocks:
        lines = block.split('\n')
        if lines[0].startswith(('WEBVTT', 'NOTE', 'STYLE', 'REGION')): continue
        index = next((i for i, line in enumerate(lines[:2]) if '-->' in line), None)
        if index is None: raise ValueError('字幕需要为 SRT 或 WebVTT 格式')
        times = lines[index].split('-->')
        if len(times) != 2: raise ValueError('字幕时间码无效')
        result.append(dict(id=make_id(), start=stamp(times[0].strip()), end=stamp(times[1].strip().split()[0]), text='\n'.join(lines[index + 1:])))
    if not result: raise ValueError('字幕文件没有有效内容')
    return result


def subtitle_text(cues, fmt='srt'):
    def stamp(value):
        value = round(value * 1000)
        h, value = divmod(value, 3600000); m, value = divmod(value, 60000); s, ms = divmod(value, 1000)
        return f'{h:02}:{m:02}:{s:02}{"." if fmt == "vtt" else ","}{ms:03}'
    blocks = []
    for index, cue in enumerate(cues, 1):
        blocks.append(f'{index}\n{stamp(cue["start"])} --> {stamp(cue["end"])}\n{cue["text"]}')
    return ('WEBVTT\n\n' if fmt == 'vtt' else '') + '\n\n'.join(blocks) + ('\n' if blocks else '')


def export_snapshot(app, con, project):
    from .editorial import cut_scenes
    duration = sum(s['trim_end'] - s['trim_start'] for s in cut_scenes(project))
    value = validate(con, project['id'], project['finishing'])
    if value['output']['burn_subtitles'] and any(c['end'] > duration + .05 for c in value['subtitles']):
        raise ValueError('字幕超出时间线，请调整后导出')
    sounds = []
    for clip in value['sounds']:
        if clip['muted']: continue
        if clip['start'] >= duration or clip['start'] + clip['trim_end'] - clip['trim_start'] > duration + .05:
            raise ValueError('配乐或音效超出时间线，请裁切或静音后导出')
        row = con.execute('SELECT path FROM sound_assets WHERE id=? AND project_id=?', (clip['asset_id'], project['id'])).fetchone()
        if not row or not Path(row['path']).is_file(): raise ValueError('配乐文件缺失')
        sounds.append(dict(clip, path=row['path']))
    return dict(output=value['output'], subtitles=value['subtitles'], sounds=sounds)


def state(app, con, identity):
    p = app.project(con, identity)
    files = [dict(r) for r in con.execute('SELECT id,name,duration,waveform FROM sound_assets WHERE project_id=? ORDER BY rowid DESC', (identity,))]
    for f in files: f['waveform'] = json.loads(f['waveform'])
    return dict(finishing=p['finishing'], revision=p['revision'], sound_assets=files)


def upload_sound(handler, app, identity):
    from . import audio
    handler.check_origin()
    with app.db() as con: app.project(con, identity)
    if handler.headers.get('Content-Type') != 'application/octet-stream': raise ValueError('音频上传需要 application/octet-stream')
    size = int(handler.headers.get('Content-Length', 0))
    if not 0 < size <= 200 * 1024**2: raise ValueError('配乐或音效最多 200MB')
    directory = app.DATA / 'sounds'; directory.mkdir(exist_ok=True)
    aid = app.uid(); dest = directory / (aid + '.wav')
    try:
        with tempfile.TemporaryDirectory(dir=directory) as temp:
            raw = Path(temp) / 'input'; handler.connection.settimeout(120)
            with raw.open('wb') as out:
                remaining = size
                while remaining:
                    block = handler.rfile.read(min(remaining, 1024**2))
                    if not block: raise ValueError('音频上传中断')
                    out.write(block); remaining -= len(block)
            info = app.inspect(raw); duration = float(info['format']['duration'])
            if not numeric(duration, .05, 3600) or not any(s['codec_type'] == 'audio' for s in info['streams']): raise ValueError('音频需要为 0.05～3600 秒')
            subprocess.run(['ffmpeg', '-n', '-v', 'error', '-i', str(raw), '-vn', '-ac', '2', '-ar', '48000', str(dest)], capture_output=True, check=True, timeout=120)
        duration = float(app.inspect(dest)['format']['duration'])
        name = Path(urllib.parse.unquote(handler.headers.get('X-File-Name', '音频'))).stem[:100] or '音频'
        with app.db() as con:
            app.project(con, identity)
            con.execute('INSERT INTO sound_assets VALUES(?,?,?,?,?,?)', (aid, identity, name, str(dest), duration, json.dumps(audio.waveform(dest))))
        return dict(id=aid, name=name, duration=duration)
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, KeyError, TypeError) as exc:
        dest.unlink(missing_ok=True)
        raise ValueError('无法读取音频，请上传有效的音频文件') from exc
    except BaseException:
        dest.unlink(missing_ok=True)
        raise


def dispatch(handler, app, method, path, body=None):
    match = re.fullmatch(r'/api/projects/([a-f0-9]{32})/finishing(?:/(sound-upload|subtitles|parse-subtitles))?', path)
    if not match: return False
    identity, action = match.groups()
    if method == 'GET' and not action:
        with app.db() as con: value = state(app, con, identity)
        handler.json_response(value)
    elif method == 'POST' and action == 'sound-upload':
        handler.json_response(upload_sound(handler, app, identity), 201)
    elif method == 'PUT' and not action:
        with app.db() as con: save(app, con, identity, body)
        handler.json_response(app.state(identity))
    elif method == 'POST' and action == 'subtitles':
        with app.db() as con:
            p = app.project(con, identity)
            value = p['finishing']; value['subtitles'] = parse_subtitles(body.get('text'), app.uid)
            save(app, con, identity, dict(revision=body.get('revision'), finishing=value))
        handler.json_response(app.state(identity))
    elif method == 'POST' and action == 'parse-subtitles':
        with app.db() as con:
            p = app.project(con, identity)
            value = p['finishing']
            value['subtitles'] = parse_subtitles(body.get('text'), app.uid)
            cues = validate(con, identity, value)['subtitles']
        handler.json_response(dict(subtitles=cues))
    else: return False
    return True
