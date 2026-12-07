"""Versioned creative assets and shot bindings, shared by HTTP and agent tools.

Asset revisions are append-only snapshots. Shot bindings pin version IDs, never
"latest"; confirming a frame records a review without changing its content.
Legacy media remains in place and is indexed once by its stable origin key.
"""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile
import time
import urllib.parse
import uuid

KINDS = ('character', 'look', 'location', 'prop', 'style', 'image', 'video', 'audio', 'voice')
EDITABLE = ('character', 'look', 'location', 'prop', 'style', 'image')


def initialize(con):
    con.executescript('''
    CREATE TABLE IF NOT EXISTS library_files(
      id TEXT PRIMARY KEY,sha256 TEXT NOT NULL UNIQUE,path TEXT NOT NULL,
      media_type TEXT NOT NULL,size INTEGER NOT NULL,width INTEGER,height INTEGER,duration REAL);
    CREATE TABLE IF NOT EXISTS library_assets(
      id TEXT PRIMARY KEY,project_id TEXT,kind TEXT NOT NULL,name TEXT NOT NULL,
      description TEXT NOT NULL,tags_json TEXT NOT NULL,revision INTEGER NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,origin_key TEXT UNIQUE,created REAL NOT NULL,updated REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS library_versions(
      id TEXT PRIMARY KEY,asset_id TEXT NOT NULL,number INTEGER NOT NULL,
      metadata_json TEXT NOT NULL,file_id TEXT,confirmed_at REAL,created REAL NOT NULL,
      UNIQUE(asset_id,number));
    CREATE TABLE IF NOT EXISTS shot_bindings(
      project_id TEXT NOT NULL,scene_id TEXT NOT NULL,binding_json TEXT NOT NULL,
      PRIMARY KEY(project_id,scene_id));
    CREATE INDEX IF NOT EXISTS library_scope ON library_assets(project_id,kind);
    ''')


def token():
    return uuid.uuid4().hex


def file_path(app, row):
    path = Path(row['path'])
    return path if path.is_absolute() else app.DATA / path


def register_file(app, con, path, media_type, **info):
    path = Path(path).resolve()
    digest = hashlib.sha256()
    with path.open('rb') as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            digest.update(chunk)
    sha = digest.hexdigest()
    existing = con.execute('SELECT id FROM library_files WHERE sha256=?', (sha,)).fetchone()
    if existing:
        row = con.execute('SELECT * FROM library_files WHERE id=?', (existing['id'],)).fetchone()
        if not file_path(app, row).is_file():
            stored = str(path.relative_to(app.DATA.resolve())) if path.is_relative_to(app.DATA.resolve()) else str(path)
            con.execute('UPDATE library_files SET path=? WHERE id=?', (stored, existing['id']))
        return existing['id']
    identity = token()
    stored = str(path.relative_to(app.DATA.resolve())) if path.is_relative_to(app.DATA.resolve()) else str(path)
    con.execute('INSERT INTO library_files VALUES(?,?,?,?,?,?,?,?)',
                (identity, sha, stored, media_type, path.stat().st_size, info.get('width'), info.get('height'), info.get('duration')))
    return identity


def _insert(con, project_id, kind, name, description='', tags=None, metadata=None, file_id=None, origin=None):
    aid, vid, now = token(), token(), time.time()
    con.execute('INSERT INTO library_assets VALUES(?,?,?,?,?,?,1,0,?,?,?)',
                (aid, project_id, kind, name, description, json.dumps(tags or [], ensure_ascii=False), origin, now, now))
    con.execute('INSERT INTO library_versions VALUES(?,?,1,?,?,NULL,?)',
                (vid, aid, json.dumps(metadata or {}, ensure_ascii=False), file_id, now))
    return aid, vid


def sync_legacy(app, con, project_id):
    """Idempotently index existing generated/imported media, speech and voices."""
    sources = [
        ('media', 'video', 'SELECT * FROM media WHERE project_id=?', (project_id,)),
        ('speech', 'audio', 'SELECT * FROM audio_assets WHERE project_id=?', (project_id,)),
        ('voice', 'voice', 'SELECT * FROM voices', ()),
        ('sound', 'audio', 'SELECT * FROM sound_assets WHERE project_id=?', (project_id,)),
    ]
    p = con.execute('SELECT scenes_json,audio_json FROM projects WHERE id=?', (project_id,)).fetchone()
    names = {s['id']: s['title'] for s in json.loads(p['scenes_json'])}
    names.update({s['id']: s['title'] for s in json.loads(p['audio_json'])})
    for prefix, kind, sql, params in sources:
        for row in con.execute(sql, params).fetchall():
            item = dict(row)
            origin = f'{prefix}:{item["id"]}'
            if con.execute('SELECT 1 FROM library_assets WHERE origin_key=?', (origin,)).fetchone():
                continue
            path = Path(item['path'])
            if not path.is_file():
                continue
            fid = register_file(app, con, path, 'video' if kind == 'video' else 'audio', duration=item['duration'])
            metadata = {'source': prefix, 'source_id': item['id']}
            if kind == 'video':
                metadata.update(scene_id=item['scene_id'], prompt=item['prompt'] or '', seed=item['seed'] or '')
                job = con.execute('SELECT snapshot FROM jobs WHERE id=?', (item['id'],)).fetchone()
                if job:
                    recipe = json.loads(job['snapshot'])
                    if isinstance(recipe, dict):
                        if recipe.get('model_selection'):
                            metadata['model_selection'] = recipe['model_selection']
                        metadata['inputs'] = {key: value for key, value in recipe.get('asset_inputs', {}).items() if key != 'first_frame_path'}
                        if recipe.get('local_model'):
                            metadata['model'] = {key: recipe['local_model'][key] for key in ('id', 'name', 'engine', 'options')}
                        if recipe.get('remote_video'):
                            remote = recipe['remote_video']
                            metadata['model'] = {key: remote[key] for key in ('provider', 'model', 'duration_seconds', 'aspect_ratio', 'task')}
            elif prefix == 'speech':
                job = con.execute('SELECT snapshot FROM jobs WHERE id=?', (item['id'],)).fetchone()
                recipe = json.loads(job['snapshot']) if job else {}
                if recipe.get('local_model'):
                    metadata['model'] = {key: recipe['local_model'][key] for key in ('id', 'name', 'engine', 'options')}
                metadata.update(scene_id=item['clip_id'], text=item['text'], voice_id=item['voice_id'])
            elif kind == 'voice':
                metadata['voice_id'] = item['id']
            name = item.get('name') or names.get(item.get('scene_id') or item.get('clip_id'), '导出整片')
            _insert(con, None if kind == 'voice' else project_id, kind, name,
                    metadata=metadata, file_id=fid, origin=origin)


def asset_row(con, project_id, aid):
    row = con.execute('SELECT * FROM library_assets WHERE id=? AND (project_id=? OR project_id IS NULL)', (aid, project_id)).fetchone()
    if not row:
        raise ValueError('素材不存在或不属于当前项目')
    return dict(row)


def version(con, project_id, vid, kind=None):
    row = con.execute('''SELECT v.*,a.kind,a.name,a.description,a.archived,a.project_id
      FROM library_versions v JOIN library_assets a ON a.id=v.asset_id
      WHERE v.id=? AND (a.project_id=? OR a.project_id IS NULL)''', (vid, project_id)).fetchone()
    if not row or (kind and row['kind'] != kind):
        raise ValueError('素材版本不存在、类型不符或不属于当前项目')
    item = dict(row)
    metadata = json.loads(item.pop('metadata_json'))
    # Identity fields live in each snapshot, so editing the asset cannot rewrite history.
    item.update(name=metadata.pop('_name', item['name']), description=metadata.pop('_description', item['description']), metadata=metadata)
    return item


def public_version(app, con, project_id, item):
    result = {key: item[key] for key in ('id', 'asset_id', 'number', 'name', 'description', 'metadata', 'confirmed_at', 'created')}
    if item['file_id']:
        row = con.execute('SELECT * FROM library_files WHERE id=?', (item['file_id'],)).fetchone()
        result['file'] = {key: row[key] for key in ('sha256', 'media_type', 'size', 'width', 'height', 'duration')}
        result['file']['missing'] = not file_path(app, row).is_file()
        result['file']['url'] = f'/api/projects/{project_id}/asset-files/{item["id"]}'
    return result


def _version_ids(binding):
    ids = [binding.get(k) for k in ('location_version_id', 'style_version_id', 'frame_version_id')]
    ids += binding.get('prop_version_ids', [])
    for character in binding.get('characters', []):
        ids += [character.get('version_id'), character.get('look_version_id')]
    return [v for v in ids if v]


def usages(con, project_id, vids):
    """Find bindings, derived asset references, and frozen generation recipes."""
    wanted, result = set(vids), []
    for row in con.execute('SELECT project_id,scene_id,binding_json FROM shot_bindings'):
        p = con.execute('SELECT scenes_json FROM projects WHERE id=?', (row['project_id'],)).fetchone()
        if not p or row['scene_id'] not in {s['id'] for s in json.loads(p['scenes_json'])}:
            continue
        if wanted.intersection(_version_ids(json.loads(row['binding_json']))):
            result.append({'kind': 'shot', 'project_id': row['project_id'], 'scene_id': row['scene_id']})
    for row in con.execute('SELECT id,asset_id,metadata_json FROM library_versions'):
        meta = json.loads(row['metadata_json'])
        if wanted.intersection(meta.get('reference_version_ids', []) + [meta.get('character_version_id')]):
            result.append({'kind': 'asset', 'asset_id': row['asset_id'], 'version_id': row['id']})
    for row in con.execute("SELECT id,project_id,snapshot FROM jobs WHERE kind='generate'"):
        recipe = json.loads(row['snapshot'])
        if wanted.intersection(v['id'] for v in recipe.get('asset_inputs', {}).get('versions', [])):
            result.append({'kind': 'job', 'job_id': row['id'], 'project_id': row['project_id']})
    return result


def catalog(app, con, project_id, archived=False, history=False):
    sync_legacy(app, con, project_id)
    result = []
    for row in con.execute('SELECT * FROM library_assets WHERE (project_id=? OR project_id IS NULL) AND (? OR archived=0) ORDER BY updated DESC', (project_id, int(archived))).fetchall():
        item = dict(row)
        vids = [r['id'] for r in con.execute('SELECT id FROM library_versions WHERE asset_id=? ORDER BY number DESC', (item['id'],))]
        versions = [public_version(app, con, project_id, version(con, project_id, vid)) for vid in (vids if history else vids[:1])]
        result.append(dict(id=item['id'], kind=item['kind'], name=item['name'], description=item['description'],
                           tags=json.loads(item['tags_json']), scope='library' if item['project_id'] is None else 'project',
                           revision=item['revision'], archived=bool(item['archived']), managed=not bool(item['origin_key']),
                           current_version_id=vids[0], versions=versions))
    return result


def attach(app, con, project):
    project['assets'] = catalog(app, con, project['id'])
    project['shot_bindings'] = {row['scene_id']: json.loads(row['binding_json']) for row in con.execute('SELECT * FROM shot_bindings WHERE project_id=?', (project['id'],)) if row['scene_id'] in {s['id'] for s in project['scenes']}}

    ids = {vid for binding in project['shot_bindings'].values() for vid in _version_ids(binding)}
    project['bound_asset_versions'] = [public_version(app, con, project['id'], version(con, project['id'], vid)) for vid in ids]


def _metadata(con, project_id, kind, metadata):
    if not isinstance(metadata, dict) or set(metadata) - {'reference_version_ids', 'character_version_id', 'voice_id', 'view', 'biography'}:
        raise ValueError('素材属性只支持参考图、角色、音色和视角')
    clean = {}
    if 'biography' in metadata:
        biography = metadata['biography']
        if kind != 'character':
            raise ValueError('只有角色素材支持角色小传')
        if not isinstance(biography, str) or len(biography) > 20000:
            raise ValueError('角色小传需要文本，最多 20000 字')
        clean['biography'] = biography
    refs = metadata.get('reference_version_ids', [])
    if not isinstance(refs, list) or len(refs) > 12 or any(not isinstance(v, str) for v in refs) or len(set(refs)) != len(refs):
        raise ValueError('每个素材最多关联 12 个不重复参考图')
    for vid in refs:
        version(con, project_id, vid, 'image')
    clean['reference_version_ids'] = refs
    if kind == 'look':
        vid = metadata.get('character_version_id')
        version(con, project_id, vid, 'character')
        clean['character_version_id'] = vid
    if metadata.get('voice_id'):
        if kind != 'character' or not con.execute('SELECT 1 FROM voices WHERE id=?', (metadata['voice_id'],)).fetchone():
            raise ValueError('音色不存在')
        clean['voice_id'] = metadata['voice_id']
    view = metadata.get('view', '')
    if not isinstance(view, str) or len(view) > 50:
        raise ValueError('视角描述最多 50 字')
    if view:
        clean['view'] = view
    return clean


def save(app, con, project_id, body, aid=None, file_id=None):
    if not con.execute('SELECT 1 FROM projects WHERE id=?', (project_id,)).fetchone():
        raise ValueError('项目不存在')
    old = asset_row(con, project_id, aid) if aid else None
    if old and (old['origin_key'] or old['archived']):
        raise ValueError('归档素材或已登记的生成结果不能修改；可创建新的创作资产')
    if old and body.get('revision') != old['revision']:
        raise app.APIError(409, '素材已更新，请重新打开后修改')
    kind = old['kind'] if old else body.get('kind')
    if kind not in EDITABLE:
        raise ValueError('不支持的创作素材类型')
    name, description, tags = body.get('name', ''), body.get('description', ''), body.get('tags', [])
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 100 or not isinstance(description, str) or len(description) > 4000:
        raise ValueError('名称需要 1～100 字，描述最多 4000 字')
    if not isinstance(tags, list) or len(tags) > 20 or any(not isinstance(t, str) or not 1 <= len(t) <= 40 for t in tags):
        raise ValueError('标签最多 20 个，每个 1～40 字')
    scope = body.get('scope', 'library' if old and old['project_id'] is None else 'project')
    if scope not in ('library', 'project'):
        raise ValueError('素材范围无效')
    if old and scope != ('library' if old['project_id'] is None else 'project'):
        raise ValueError('已有素材不能改变范围，请新建公共素材')
    metadata = _metadata(con, project_id, kind, body.get('metadata', {}))
    # A public asset may only depend on public versions, otherwise another project cannot resolve it.
    linked = metadata['reference_version_ids'] + ([metadata['character_version_id']] if kind == 'look' else [])
    if scope == 'library' and any(version(con, project_id, vid)['project_id'] is not None for vid in linked):
        raise ValueError('公共素材只能引用公共素材，请将参考图建立为公共素材')
    metadata.update(_name=name.strip(), _description=description.strip())
    if old:
        previous = con.execute('SELECT file_id FROM library_versions WHERE asset_id=? ORDER BY number DESC LIMIT 1', (aid,)).fetchone()
        file_id = file_id or previous['file_id']
        number, vid, now = old['revision'] + 1, token(), time.time()
        con.execute('UPDATE library_assets SET name=?,description=?,tags_json=?,revision=?,updated=? WHERE id=?',
                    (name.strip(), description.strip(), json.dumps(tags, ensure_ascii=False), number, now, aid))
        con.execute('INSERT INTO library_versions VALUES(?,?,?,?,?,NULL,?)', (vid, aid, number, json.dumps(metadata, ensure_ascii=False), file_id, now))
    else:
        if kind == 'image' and not file_id:
            raise ValueError('图片素材需要上传图片')
        aid, vid = _insert(con, None if scope == 'library' else project_id, kind, name.strip(), description.strip(), tags, metadata, file_id)
    return {'asset_id': aid, 'version_id': vid}


def confirm(app, con, project_id, vid, revision):
    item = version(con, project_id, vid, 'image')
    asset = asset_row(con, project_id, item['asset_id'])
    if asset['archived'] or asset['revision'] != revision:
        raise app.APIError(409, '素材已更新或归档，请重新打开后确认')
    if not item['file_id'] or not file_path(app, con.execute('SELECT * FROM library_files WHERE id=?', (item['file_id'],)).fetchone()).is_file():
        raise ValueError('图片文件缺失')
    con.execute('UPDATE library_versions SET confirmed_at=COALESCE(confirmed_at,?) WHERE id=?', (time.time(), vid))
    return {'confirmed_version_id': vid}


def bind(app, con, project_id, sid, body):
    p = con.execute('SELECT revision,scenes_json FROM projects WHERE id=?', (project_id,)).fetchone()
    if not p or sid not in {s['id'] for s in json.loads(p['scenes_json'])}:
        raise ValueError('分镜不存在')
    if body.get('revision') != p['revision']:
        raise app.APIError(409, '项目已更新，请刷新后重新绑定')
    if con.execute("SELECT 1 FROM jobs WHERE project_id=? AND scene_id=? AND status IN ('queued','running')", (project_id, sid)).fetchone():
        raise app.APIError(409, '请等待当前镜头生成完成后修改参考')
    b = body.get('binding')
    if not isinstance(b, dict) or set(b) - {'characters', 'location_version_id', 'style_version_id', 'prop_version_ids', 'frame_version_id', 'mode'}:
        raise ValueError('镜头素材绑定格式错误')
    clean = {'characters': [], 'prop_version_ids': [], 'mode': b.get('mode', 'text')}
    if clean['mode'] not in ('text', 'first_frame'):
        raise ValueError('第一版支持文本生成或首帧生成')
    characters = b.get('characters', [])
    if not isinstance(characters, list) or len(characters) > 8:
        raise ValueError('每镜最多 8 个角色')
    for char in characters:
        if not isinstance(char, dict) or set(char) - {'version_id', 'look_version_id'}:
            raise ValueError('角色绑定格式错误')
        character = version(con, project_id, char.get('version_id'), 'character')
        entry = {'version_id': character['id']}
        if char.get('look_version_id'):
            look = version(con, project_id, char['look_version_id'], 'look')
            parent = version(con, project_id, look['metadata']['character_version_id'], 'character')
            if parent['asset_id'] != character['asset_id']:
                raise ValueError('造型不属于所选角色')
            entry['look_version_id'] = look['id']
        clean['characters'].append(entry)
    for key, kind in [('location_version_id', 'location'), ('style_version_id', 'style'), ('frame_version_id', 'image')]:
        if b.get(key):
            clean[key] = version(con, project_id, b[key], kind)['id']
    props = b.get('prop_version_ids', [])
    if not isinstance(props, list) or len(props) > 12:
        raise ValueError('每镜最多 12 个道具')
    clean['prop_version_ids'] = [version(con, project_id, vid, 'prop')['id'] for vid in props]
    if len(_version_ids(clean)) != len(set(_version_ids(clean))):
        raise ValueError('镜头素材不能重复绑定')
    previous = con.execute('SELECT binding_json FROM shot_bindings WHERE project_id=? AND scene_id=?', (project_id, sid)).fetchone()
    retained = set(_version_ids(json.loads(previous['binding_json']))) if previous else set()
    if any(version(con, project_id, vid)['archived'] and vid not in retained for vid in _version_ids(clean)):
        raise ValueError('不能新增绑定已归档素材')
    if clean['mode'] == 'first_frame' and not clean.get('frame_version_id'):
        raise ValueError('首帧生成需要选择定帧图片')
    con.execute('INSERT INTO shot_bindings VALUES(?,?,?) ON CONFLICT(project_id,scene_id) DO UPDATE SET binding_json=excluded.binding_json',
                (project_id, sid, json.dumps(clean, ensure_ascii=False)))
    con.execute('UPDATE projects SET revision=revision+1,updated=? WHERE id=?', (time.time(), project_id))
    return clean


def snapshot(app, con, project_id, sid, capabilities=None):
    row = con.execute('SELECT binding_json FROM shot_bindings WHERE project_id=? AND scene_id=?', (project_id, sid)).fetchone()
    binding = json.loads(row['binding_json']) if row else {'mode': 'text'}
    ids = _version_ids(binding)
    for vid in list(ids):
        item = version(con, project_id, vid)
        ids.extend(item['metadata'].get('reference_version_ids', []))
    versions = [version(con, project_id, vid) for vid in dict.fromkeys(ids)]
    result = {'binding': binding, 'versions': [dict(public_version(app, con, project_id, item), kind=item['kind']) for item in versions], 'applied': []}
    if binding['mode'] == 'first_frame':
        from . import local_runtime
        if 'first_frame' not in (capabilities if capabilities is not None else local_runtime.capabilities(app, con, project_id)):
            raise ValueError('当前视频后端未声明首帧能力；请配置支持 --first-frame 的适配器，或明确选择仅文本生成')
        frame = version(con, project_id, binding['frame_version_id'], 'image')
        if not frame['confirmed_at']:
            raise ValueError('请先确认镜头定帧，再生成视频')
        f = con.execute('SELECT * FROM library_files WHERE id=?', (frame['file_id'],)).fetchone()
        if not f or not file_path(app, f).is_file():
            raise ValueError('定帧文件缺失，请重新上传')
        result['first_frame_path'] = str(file_path(app, f))
        result['applied'] = ['first_frame']
    return result


def upload(handler, app, project_id):
    """Decode raster uploads into canonical PNG; never trust filename/MIME alone."""
    handler.check_origin()
    if handler.headers.get('Content-Type') != 'application/octet-stream':
        raise ValueError('图片上传需要 application/octet-stream')
    size = int(handler.headers.get('Content-Length', '0'))
    if not 0 < size <= 20 * 1024 * 1024:
        raise ValueError('图片需要在 20MB 以内')
    with app.db() as con:
        if not con.execute('SELECT 1 FROM projects WHERE id=?', (project_id,)).fetchone():
            raise ValueError('项目不存在')
    directory = app.DATA / 'assets'
    directory.mkdir(exist_ok=True)
    destination = directory / f'{token()}.png'
    try:
        with tempfile.TemporaryDirectory(dir=directory) as temporary:
            source = Path(temporary) / 'upload'
            handler.connection.settimeout(60)
            with source.open('wb') as target:
                remaining = size
                while remaining:
                    chunk = handler.rfile.read(min(remaining, 1024 * 1024))
                    if not chunk:
                        raise ValueError('图片上传中断')
                    target.write(chunk)
                    remaining -= len(chunk)
            probe = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_streams', '-of', 'json', str(source)], timeout=20))
            stream = next((s for s in probe['streams'] if s['codec_type'] == 'video'), {})
            if stream.get('codec_name') not in ('png', 'mjpeg', 'webp', 'bmp', 'tiff'):
                raise ValueError('请上传 PNG、JPEG、WebP、BMP 或 TIFF 图片')
            width, height = stream.get('width', 0), stream.get('height', 0)
            if not 32 <= width <= 8192 or not 32 <= height <= 8192 or width * height > 32_000_000:
                raise ValueError('图片尺寸需要 32～8192 像素，总像素不超过 3200 万')
            subprocess.run(['ffmpeg', '-n', '-v', 'error', '-i', str(source), '-frames:v', '1', '-map_metadata', '-1', '-threads', '1', str(destination)], check=True, capture_output=True, timeout=30)
        name = urllib.parse.unquote(handler.headers.get('X-File-Name', '参考图'))
        body = {'kind': 'image', 'name': Path(name).stem[:100] or '参考图', 'scope': handler.headers.get('X-Asset-Scope', 'project')}
        with app.db() as con:
            fid = register_file(app, con, destination, 'image', width=width, height=height)
            result = save(app, con, project_id, body, file_id=fid)
            stored = con.execute('SELECT * FROM library_files WHERE id=?', (fid,)).fetchone()
            duplicate = file_path(app, stored) != destination
        if duplicate:
            destination.unlink()
        return result
    except subprocess.SubprocessError as exc:
        destination.unlink(missing_ok=True)
        raise ValueError('无法解码图片，请检查图片格式') from exc
    except BaseException:
        destination.unlink(missing_ok=True)
        raise


def dispatch(handler, app, method, path, body=None):
    """Return True if this module handled the route; preserve host HTTP behavior."""
    match = re.fullmatch(r'/api/projects/([a-f0-9]{32})/(assets(?:/([a-f0-9]{32})(/archive)?)?|asset-versions/([a-f0-9]{32})/confirm|asset-files/([a-f0-9]{32})|asset-upload|scenes/([a-zA-Z0-9-]{1,64})/bindings)', path)
    if not match:
        return False
    project_id, route, aid, action, vid, file_vid, sid = match.groups()
    if method == 'POST' and route == 'asset-upload':
        handler.json_response(upload(handler, app, project_id), 201)
        return True
    with app.db() as con:
        if not con.execute('SELECT 1 FROM projects WHERE id=?', (project_id,)).fetchone():
            raise app.APIError(404, '项目不存在')
        if method == 'GET' and file_vid:
            item = version(con, project_id, file_vid)
            row = con.execute('SELECT * FROM library_files WHERE id=?', (item['file_id'],)).fetchone()
            if not row:
                raise app.APIError(404, '素材没有文件')
            target = file_path(app, row)
        elif method == 'GET' and route.startswith('assets'):
            listing = catalog(app, con, project_id, archived=True, history=True)
            if aid:
                item = next((a for a in listing if a['id'] == aid), None)
                if not item:
                    raise app.APIError(404, '素材不存在')
                item['usages'] = usages(con, project_id, [v['id'] for v in item['versions']])
                handler.json_response(item)
            else:
                handler.json_response({'assets': listing})
            return True
        elif method == 'POST' and vid:
            handler.json_response(confirm(app, con, project_id, vid, body.get('revision')))
            return True
        elif method == 'PUT' and sid:
            bind(app, con, project_id, sid, body)
            handler.json_response({'ok': True})
            return True
        elif method == 'POST' and action == '/archive':
            item = asset_row(con, project_id, aid)
            if body.get('revision') != item['revision']:
                raise app.APIError(409, '素材已更新，请重新打开')
            # Archiving only hides the asset from new selections; bound versions remain valid.
            archived = body.get('archived', True)
            if type(archived) is not bool:
                raise ValueError('归档状态需要布尔值')
            con.execute('UPDATE library_assets SET archived=?,revision=revision+1,updated=? WHERE id=?', (int(archived), time.time(), aid))
            handler.json_response({'ok': True})
            return True
        elif (method == 'POST' and route == 'assets') or (method == 'PUT' and aid and not action):
            handler.json_response(save(app, con, project_id, body, aid), 201 if not aid else 200)
            return True
        else:
            raise app.APIError(404, '素材接口不存在')
    handler.serve_file(target)
    return True


def complete_image(app, job, snapshot, path):
    """A generated image becomes an unconfirmed asset, never an automatic shot edit."""
    probe = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_streams', '-of', 'json', str(path)], timeout=20))
    stream = next((s for s in probe['streams'] if s['codec_type'] == 'video'), {})
    if stream.get('codec_name') != 'png' or not 32 <= stream.get('width', 0) <= 8192 or not 32 <= stream.get('height', 0) <= 8192:
        raise ValueError('本地图片结果格式或尺寸无效')
    with app.db() as con:
        fid = register_file(app, con, path, 'image', width=stream['width'], height=stream['height'])
        aid, vid = _insert(con, job['project_id'], 'image', snapshot['title'], metadata={
            'source': 'local_image', 'prompt': snapshot['prompt'], 'seed': snapshot['seed'], 'steps': snapshot['steps'],
            'scene_id': job['scene_id'], 'model_id': snapshot['local_model']['id'], 'engine': snapshot['local_model']['engine'],
            'model': {key: snapshot['local_model'][key] for key in ('id', 'name', 'engine', 'options')},
        }, file_id=fid, origin='image:' + job['id'])
        con.execute("UPDATE jobs SET status='complete',finished=?,media_id=? WHERE id=?", (time.time(), aid, job['id']))
