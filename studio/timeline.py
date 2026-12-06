"""Non-destructive clip splitting and extraction of independently editable sound."""
import json
import math
from pathlib import Path
import re
import subprocess
import time

from . import audio, editorial, finishing
from .render import inspect


def initialize(con):
    con.execute('''CREATE TABLE IF NOT EXISTS timeline_clipboards(
        project_id TEXT PRIMARY KEY, payload TEXT NOT NULL, updated REAL NOT NULL)''')


def clipboard_state(app, identity):
    with app.db() as con:
        app.project(con, identity)
        row = con.execute('SELECT payload FROM timeline_clipboards WHERE project_id=?', (identity,)).fetchone()
        value = json.loads(row['payload']) if row else None
        return dict(available=bool(value), kind=value['kind'] if value else None)


def clipboard_action(app, identity, body):
    """Project-local clipboard; snapshots retain cuts and owned immutable media."""
    operation, kind = body.get('operation'), body.get('kind')
    if operation not in ('copy', 'cut', 'paste', 'delete'):
        raise ValueError('片段操作无效')
    with app.db() as con:
        project = project_for_edit(app, con, identity, body)
        value = None
        if operation == 'paste':
            row = con.execute('SELECT payload FROM timeline_clipboards WHERE project_id=?', (identity,)).fetchone()
            if not row:
                raise ValueError('请先复制或剪切片段')
            value = json.loads(row['payload'])
            kind, source = value['kind'], value['clip']
        else:
            if kind not in ('video', 'sound', 'dialogue', 'subtitle'):
                raise ValueError('片段类型无效')
            collection = (project['scenes'] if kind == 'video' else project['audio_clips']
                          if kind == 'dialogue' else project['finishing']['sounds' if kind == 'sound' else 'subtitles'])
            source = next((c for c in collection if c['id'] == body.get('clip_id')), None)
            if not source or (kind == 'video' and source['id'] not in project['timeline_order']):
                raise ValueError('时间线片段不存在')
        if operation in ('copy', 'cut'):
            value = dict(kind=kind, clip=source, cut=operation == 'cut')
            con.execute('INSERT OR REPLACE INTO timeline_clipboards VALUES(?,?,?)',
                        (identity, json.dumps(value, ensure_ascii=False), time.time()))
        clip_id = None
        if operation in ('cut', 'delete'):
            if kind == 'video':
                project['timeline_order'].remove(source['id'])
            else:
                collection.remove(source)
        elif operation == 'paste':
            collection = (project['scenes'] if kind == 'video' else project['audio_clips']
                          if kind == 'dialogue' else project['finishing']['sounds' if kind == 'sound' else 'subtitles'])
            present = source['id'] in project['timeline_order'] if kind == 'video' else any(c['id'] == source['id'] for c in collection)
            reusing = bool(value.get('cut')) and not present
            if kind == 'video':
                reusing = reusing and any(c['id'] == source['id'] for c in collection)
            clip_id = source['id'] if reusing else app.uid()
            clip = dict(source, id=clip_id)
            if kind == 'video':
                before = body.get('before_scene_id')
                if before is not None and before not in project['timeline_order']:
                    raise ValueError('插入位置已变化，请重试')
                if not reusing:
                    if len(collection) >= 100:
                        raise ValueError('每个项目最多 100 个分镜')
                    if clip.get('media_id'):
                        media = con.execute('SELECT * FROM media WHERE id=? AND project_id=? AND scene_id=?',
                                            (source['media_id'], identity, source['id'])).fetchone()
                        if not media:
                            raise ValueError('视频素材不存在')
                        clip['media_id'] = app.uid()
                        con.execute('INSERT INTO media VALUES(?,?,?,?,?,?,?,?)',
                                    (clip['media_id'], identity, clip_id, media['path'], media['thumb'], media['duration'], media['prompt'], media['seed']))
                    collection.append(clip)
                else:
                    index = next(i for i, item in enumerate(collection) if item['id'] == clip_id)
                    collection[index] = clip
                index = project['timeline_order'].index(before) if before else len(project['timeline_order'])
                project['timeline_order'].insert(index, clip_id)
            else:
                at = body.get('time', 0)
                if type(at) not in (int, float) or not math.isfinite(at) or not 0 <= at <= 3600:
                    raise ValueError('粘贴位置无效')
                clip['start'] = round(at * 24) / 24
                if kind == 'subtitle':
                    clip['end'] = clip['start'] + source['end'] - source['start']
                elif kind == 'dialogue' and clip.get('asset_id') and not reusing:
                    asset = con.execute('SELECT * FROM audio_assets WHERE id=? AND project_id=? AND clip_id=?',
                                        (source['asset_id'], identity, source['id'])).fetchone()
                    if not asset:
                        raise ValueError('音频素材不存在')
                    clip['asset_id'] = app.uid()
                    con.execute('INSERT INTO audio_assets VALUES(?,?,?,?,?,?,?,?,?)',
                                (clip['asset_id'], identity, clip_id, asset['path'], asset['duration'], asset['waveform'], asset['text'], asset['voice_id'], asset['language']))
                collection.append(clip)
            value['cut'] = False
            con.execute('UPDATE timeline_clipboards SET payload=?,updated=? WHERE project_id=?',
                        (json.dumps(value, ensure_ascii=False), time.time(), identity))
        if operation != 'copy':
            if kind in ('sound', 'subtitle'):
                finishing.save(app, con, identity, dict(revision=project['revision'], finishing=project['finishing']))
            elif kind == 'dialogue':
                audio.save(app, con, identity, project['revision'], project['audio_clips'])
            else:
                app.save_project(con, project)
        row = con.execute('SELECT payload FROM timeline_clipboards WHERE project_id=?', (identity,)).fetchone()
        saved = json.loads(row['payload']) if row else None
    return dict(clip_id=clip_id, kind=kind, clipboard=dict(available=bool(saved), kind=saved['kind'] if saved else None))


def project_for_edit(app, con, identity, body):
    project = app.project(con, identity)
    if body.get('revision') != project['revision']:
        raise app.APIError(409, '项目已更新，请刷新后重试')
    if app.HARNESS.service('sessions').active(con,identity):
        raise app.APIError(409, 'AI 正在处理，请稍后操作')
    return project


def split_point(value, start, end):
    if type(value) not in (int,float) or not math.isfinite(value):
        raise ValueError('分割位置无效')
    point = round(value * 24) / 24
    if point - start < 1/24 - .000001 or end - point < 1/24 - .000001:
        raise ValueError('请将播放指针放在片段内部，分割后两侧至少保留一帧')
    return point


def insert_media(app, identity, body):
    """Insert an independent cut of an owned take without duplicating its file."""
    with app.db() as con:
        project = project_for_edit(app, con, identity, body)
        source = next((s for s in project['scenes'] if s['id'] == body.get('scene_id')), None)
        if not source:
            raise ValueError('素材镜头不存在')
        if not isinstance(body.get('media_id'), str):
            raise ValueError('请选择视频素材')
        if len(project['scenes']) >= 100:
            raise ValueError('每个项目最多 100 个分镜')
        before = body.get('before_scene_id')
        if before is not None and before not in project['timeline_order']:
            raise ValueError('插入位置已变化，请重试')
        media = con.execute('SELECT * FROM media WHERE id=? AND project_id=? AND scene_id=?',
                            (body.get('media_id'), identity, source['id'])).fetchone()
        if not media or not Path(media['path']).is_file():
            raise ValueError('视频素材不存在或不属于当前镜头')
        clip_id, media_id = app.uid(), app.uid()
        con.execute('INSERT INTO media VALUES(?,?,?,?,?,?,?,?)',
                    (media_id, identity, clip_id, media['path'], media['thumb'],
                     media['duration'], media['prompt'], media['seed']))
        end = math.floor(media['duration'] * 24 + .000001) / 24
        clip = dict(source, id=clip_id, media_id=media_id, trim_start=0,
                    trim_end=max(1/24, end), muted=False)
        project['scenes'].append(clip)
        index = project['timeline_order'].index(before) if before else len(project['timeline_order'])
        project['timeline_order'].insert(index, clip_id)
        app.save_project(con, project)
    return clip_id


def split(app, identity, body):
    with app.db() as con:
        project = project_for_edit(app,con,identity,body)
        kind, cid, absolute = body.get('kind'), body.get('clip_id'), body.get('time')
        if type(absolute) not in (int,float) or not math.isfinite(absolute):
            raise ValueError('分割位置无效')
        new_id = app.uid()
        if kind == 'video':
            cut = editorial.cut_scenes(project)
            source = next((s for s in cut if s['id'] == cid),None)
            if not source or not source['media_id']:
                raise ValueError('请选择已生成的视频片段')
            if len(project['scenes']) >= 100:
                raise ValueError('每个项目最多 100 个分镜')
            if con.execute("SELECT 1 FROM jobs WHERE project_id=? AND scene_id=? AND status IN ('queued','running')",(identity,cid)).fetchone():
                raise ValueError('请等待当前片段生成完成')
            offset = sum(s['trim_end']-s['trim_start'] for s in cut[:cut.index(source)])
            point = split_point(source['trim_start']+absolute-offset,source['trim_start'],source['trim_end'])
            media = con.execute('SELECT * FROM media WHERE id=? AND project_id=?',(source['media_id'],identity)).fetchone()
            media_id = app.uid()
            # Each cut keeps a take record, both referring to the same immutable file.
            con.execute('INSERT INTO media VALUES(?,?,?,?,?,?,?,?)',(media_id,identity,new_id,media['path'],media['thumb'],media['duration'],media['prompt'],media['seed']))
            right = dict(source,id=new_id,media_id=media_id,trim_start=point,title=source['title'][:94]+' · 2')
            source['trim_end'] = point
            project['scenes'].insert(project['scenes'].index(source)+1,right)
            project['timeline_order'].insert(project['timeline_order'].index(cid)+1,new_id)
            app.save_project(con,project)
        elif kind in ('sound','dialogue'):
            clips = project['finishing']['sounds'] if kind == 'sound' else project['audio_clips']
            source = next((c for c in clips if c['id']==cid),None)
            if not source or not source['asset_id']:
                raise ValueError('请选择已有素材的音频片段')
            if len(clips) >= 100:
                raise ValueError('音频片段数量已达上限')
            point = split_point(source['trim_start']+absolute-source['start'],source['trim_start'],source['trim_end'])
            right = dict(source,id=new_id,start=source['start']+point-source['trim_start'],trim_start=point)
            source['trim_end'] = point
            if kind == 'sound':
                # Preserve only the outer fades; the join itself remains continuous.
                right['fade_in']=0; source['fade_out']=0
                source['fade_in']=min(source['fade_in'],point-source['trim_start'])
                right['fade_out']=min(right['fade_out'],right['trim_end']-point)
            else:
                asset = con.execute('SELECT * FROM audio_assets WHERE id=? AND project_id=? AND clip_id=?',(source['asset_id'],identity,cid)).fetchone()
                aid = app.uid()
                con.execute('INSERT INTO audio_assets VALUES(?,?,?,?,?,?,?,?,?)',(aid,identity,new_id,asset['path'],asset['duration'],asset['waveform'],asset['text'],asset['voice_id'],asset['language']))
                right['asset_id']=aid
                right['title']=source['title'][:94]+' · 2'
            clips.insert(clips.index(source)+1,right)
            if kind == 'sound':
                finishing.save(app,con,identity,dict(revision=project['revision'],finishing=project['finishing']))
            else:
                audio.save(app,con,identity,project['revision'],clips)
        else:
            raise ValueError('片段类型无效')
    return new_id


def detach_audio(app, identity, body):
    with app.db() as con:
        project = project_for_edit(app,con,identity,body)
        cut = editorial.cut_scenes(project)
        scene = next((s for s in cut if s['id']==body.get('scene_id')),None)
        if not scene or not scene['media_id']:
            raise ValueError('请选择已有视频素材的片段')
        if len(project['finishing']['sounds'])>=100:
            raise ValueError('音频片段数量已达上限')
        media = con.execute('SELECT * FROM media WHERE id=? AND project_id=?',(scene['media_id'],identity)).fetchone()
        source = media['path']
        offset = sum(s['trim_end']-s['trim_start'] for s in cut[:cut.index(scene)])
    if not any(stream['codec_type']=='audio' for stream in inspect(source)['streams']):
        raise ValueError('此视频没有原声音轨')
    aid, cid = app.uid(), app.uid()
    target = app.DATA/'sounds'/f'{aid}.wav'
    committed = False
    try:
        subprocess.run(['ffmpeg','-v','error','-i',source,'-map','0:a:0','-vn','-c:a','pcm_s16le','-ar','48000','-ac','2',str(target)],check=True,capture_output=True,timeout=120)
        duration = float(inspect(target)['format']['duration'])
        peaks = audio.waveform(target)
        with app.db() as con:
            project = project_for_edit(app,con,identity,body)
            scene = next(s for s in project['scenes'] if s['id']==body['scene_id'])
            con.execute('INSERT INTO sound_assets VALUES(?,?,?,?,?,?)',(aid,identity,scene['title']+' · 原声',str(target),duration,json.dumps(peaks)))
            clip = dict(id=cid,asset_id=aid,start=offset,trim_start=scene['trim_start'],trim_end=min(scene['trim_end'],duration),volume=1,muted=scene['muted'],fade_in=0,fade_out=0)
            project['finishing']['sounds'].append(clip)
            scene['muted']=True
            # Save both changes in one revision, avoiding duplicated original sound.
            con.execute('UPDATE projects SET finishing_json=? WHERE id=?',(json.dumps(finishing.validate(con,identity,project['finishing']),ensure_ascii=False),identity))
            app.save_project(con,project)
        committed=True
    finally:
        if not committed: target.unlink(missing_ok=True)
    return cid


def dispatch(handler,app,method,path,body):
    match = re.fullmatch(r'/api/projects/([a-f0-9]{32})/edit/(split|detach-audio|insert|clipboard)',path)
    if method!='POST' or not match:
        return False
    identity,action=match.groups()
    if action == 'clipboard':
        result = clipboard_action(app, identity, body)
        handler.json_response(dict(state=app.state(identity), **result))
        return True
    action_fn = {'split':split, 'detach-audio':detach_audio, 'insert':insert_media}[action]
    clip_id = action_fn(app,identity,body)
    handler.json_response(dict(state=app.state(identity),clip_id=clip_id))
    return True
