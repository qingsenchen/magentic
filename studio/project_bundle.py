"""Portable single-project bundles. Credentials, workers and executable config excluded.

Only an explicit table/column allowlist crosses the boundary. Import always creates
new IDs and managed paths; it never overwrites a workspace or extracts zip paths.
"""
import json
import hashlib
from pathlib import Path
import re
import shutil
import sqlite3
import tempfile
import time
import zipfile

TABLES = {
    'media': ('id','project_id','scene_id','path','thumb','duration','prompt','seed'),
    'voices': ('id','name','path','duration'),
    'audio_assets': ('id','project_id','clip_id','path','duration','waveform','text','voice_id','language'),
    'sound_assets': ('id','project_id','name','path','duration','waveform'),
    'library_files': ('id','sha256','path','media_type','size','width','height','duration'),
    'library_assets': ('id','project_id','kind','name','description','tags_json','revision','archived','origin_key','created','updated'),
    'library_versions': ('id','asset_id','number','metadata_json','file_id','confirmed_at','created'),
    'shot_bindings': ('project_id','scene_id','binding_json'),
}
PATH_FIELDS = {'path', 'thumb'}
JSON_FIELDS = {'tags_json', 'metadata_json', 'binding_json'}
MAX_BYTES = 1024**3


def export_bundle(app, identity, destination):
    from . import assets
    with app.db() as con:
        project = app.project(con, identity)
        assets.sync_legacy(app, con, identity)
        tables = {table: [] for table in TABLES}
        for table in ('media','audio_assets','sound_assets','shot_bindings'):
            tables[table] = [dict(row) for row in con.execute('SELECT '+','.join(TABLES[table])+' FROM '+table+' WHERE project_id=?', (identity,))]
        # Include project assets and the transitive closure of shared references.
        # Unrelated shared characters and voices belong to other projects.
        pending = {vid for row in tables['shot_bindings'] for vid in assets._version_ids(json.loads(row['binding_json']))}
        asset_ids = {r['id'] for r in con.execute('SELECT id FROM library_assets WHERE project_id=?', (identity,))}
        loaded = set()
        while asset_ids or pending:
            for vid in pending:
                asset_ids.add(assets.version(con, identity, vid)['asset_id'])
            pending = set()
            for aid in asset_ids - loaded:
                tables['library_assets'].append(assets.asset_row(con, identity, aid))
                versions = [dict(r) for r in con.execute('SELECT * FROM library_versions WHERE asset_id=?', (aid,))]
                tables['library_versions'].extend(versions)
                for version in versions:
                    meta = json.loads(version['metadata_json'])
                    pending.update(meta.get('reference_version_ids', []))
                    if meta.get('character_version_id'):
                        pending.add(meta['character_version_id'])
                loaded.add(aid)
            asset_ids = set()
            pending = {vid for vid in pending if assets.version(con, identity, vid)['asset_id'] not in loaded}
        voice_ids = {c['voice_id'] for c in project['audio_clips'] if c['voice_id']}
        voice_ids.update(r['voice_id'] for r in tables['audio_assets'] if r['voice_id'])
        for version in tables['library_versions']:
            meta = json.loads(version['metadata_json'])
            if meta.get('voice_id'): voice_ids.add(meta['voice_id'])
        for aid in voice_ids:
            row = con.execute('SELECT * FROM voices WHERE id=?', (aid,)).fetchone()
            if row: tables['voices'].append(dict(row))
        for fid in {r['file_id'] for r in tables['library_versions'] if r['file_id']}:
            tables['library_files'].append(dict(con.execute('SELECT * FROM library_files WHERE id=?', (fid,)).fetchone()))
        total, mapped = 0, {}
        with zipfile.ZipFile(destination, 'w', compression=zipfile.ZIP_STORED) as archive:
            for table, rows in tables.items():
                for row in rows:
                    for key in PATH_FIELDS & row.keys():
                        if not row[key]: continue
                        path = Path(row[key]); path = path if path.is_absolute() else app.DATA / path
                        path = path.resolve()
                        if not path.is_file(): raise ValueError('项目存在缺失素材，请先修复再备份')
                        if path not in mapped:
                            total += path.stat().st_size
                            if total > MAX_BYTES: raise ValueError('项目备份素材最多 1GB')
                            suffix = path.suffix.lower() if re.fullmatch(r'\.[a-z0-9]{1,8}', path.suffix.lower()) else '.bin'
                            name = f'files/{len(mapped)}{suffix}'
                            mapped[path] = name; archive.write(path, name)
                        row[key] = mapped[path]
            portable = {key: project[key] for key in ('id','name','story','timeline_order','finishing')}
            portable['project_type'] = project.get('project_type','video')
            portable['scenes'] = [{k:v for k,v in scene.items() if k not in ('media','candidates')} for scene in project['scenes']]
            portable['audio_clips'] = [{k:v for k,v in clip.items() if k != 'asset'} for clip in project['audio_clips']]
            manifest = dict(format='magentic-project', version=1, project=portable, tables=tables)
            if portable['project_type']=='image':
                row=con.execute('SELECT document FROM image_documents WHERE project_id=?',(identity,)).fetchone()
                document=json.loads(row['document'])
                image_files=[]
                library_ids={r['file_id'] for r in con.execute('SELECT file_id FROM image_library WHERE project_id=?',(identity,))}
                for fid in {l['file_id'] for l in document['layers'] if l['type']=='image'} | library_ids:
                    item=dict(con.execute('SELECT * FROM image_files WHERE id=? AND project_id=?',(fid,identity)).fetchone())
                    path=Path(item['path'])
                    if not path.is_file():raise ValueError('图像项目存在缺失图片')
                    total+=path.stat().st_size
                    if total>MAX_BYTES:raise ValueError('项目备份素材最多 1GB')
                    entry=f'files/{len(mapped)}.png';mapped[path]=entry;archive.write(path,entry)
                    image_files.append(dict(id=fid,path=entry,name=item['name'],in_library=fid in library_ids))
                manifest['image']=dict(document=document,files=image_files)
            archive.writestr('project.json', json.dumps(manifest, ensure_ascii=False))


def import_bundle(app, source):
    from . import assets, finishing
    created = []
    try:
        with zipfile.ZipFile(source) as archive:
            infos = archive.infolist(); names = [i.filename for i in infos]
            if len(infos) > 6000 or len(names) != len(set(names)) or sum(i.file_size for i in infos) > MAX_BYTES:
                raise ValueError('项目包文件数量或解压体积超限')
            if any(n != 'project.json' and not re.fullmatch(r'files/\d+\.[a-z0-9]{1,8}', n) for n in names):
                raise ValueError('项目包包含无效路径')
            info = archive.getinfo('project.json')
            if info.file_size > 16 * 1024**2: raise ValueError('项目清单过大')
            data = json.loads(archive.read(info))
            if data.get('format') != 'magentic-project' or data.get('version') != 1 or set(data.get('tables', {})) != set(TABLES):
                raise ValueError('不支持的项目包格式')
            p = data['project']; tables = data['tables']; ids = {}
            project_type=p.get('project_type','video')
            if project_type not in ('video','image'):raise ValueError('项目类型无效')
            image_data=data.get('image')
            if project_type=='video' and image_data is not None:raise ValueError('视频项目包包含图像文档')
            if project_type=='image' and (not isinstance(image_data,dict) or not isinstance(image_data.get('files'),list) or len(image_data['files'])>5999):
                raise ValueError('图像项目清单无效')
            def identity(value):
                if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9-]{1,64}', value): raise ValueError('项目包编号无效')
                if value not in ids: ids[value] = app.uid()
                return ids[value]
            identity(p['id'])
            for scene in p['scenes']: identity(scene['id'])
            for clip in p['audio_clips']: identity(clip['id'])
            for section in ('subtitles','sounds'):
                for item in p.get('finishing', {}).get(section, []): identity(item['id'])
            for table, columns in TABLES.items():
                rows = tables[table]
                if not isinstance(rows, list) or len(rows) > 10000: raise ValueError('项目包记录过多')
                for row in rows:
                    if not isinstance(row, dict) or set(row) != set(columns): raise ValueError('项目包记录格式错误')
                    if 'id' in row: identity(row['id'])
                if len({row['id'] for row in rows if 'id' in row}) != sum('id' in row for row in rows):
                    raise ValueError('项目包包含重复编号')
            if image_data:
                for item in image_data['files']:identity(item['id'])
                for layer in image_data['document']['layers']:identity(layer['id'])
            def remap(value):
                if isinstance(value, str): return ids.get(value, value)
                if isinstance(value, list): return [remap(v) for v in value]
                if isinstance(value, dict): return {ids.get(k,k):remap(v) for k,v in value.items()}
                return value
            files = {}
            for table, rows in tables.items():
                for row in rows:
                    for key in PATH_FIELDS & row.keys():
                        if not row[key]: continue
                        entry = row[key]
                        if entry not in names or not re.fullmatch(r'files/\d+\.[a-z0-9]{1,8}', entry): raise ValueError('项目包素材缺失')
                        if entry not in files:
                            directory = app.DATA / 'bundled-media'; directory.mkdir(exist_ok=True)
                            dest = directory / (app.uid() + Path(entry).suffix); created.append(dest)
                            with archive.open(entry) as raw, dest.open('wb') as out: shutil.copyfileobj(raw, out, 1024**2)
                            files[entry] = str(dest)
                        row[key] = files[entry]
                    for key in JSON_FIELDS & row.keys(): row[key] = json.dumps(remap(json.loads(row[key])), ensure_ascii=False)
                    if table == 'library_assets' and row['origin_key']:
                        parts = row['origin_key'].split(':', 1)
                        row['origin_key'] = parts[0] + ':' + ids.get(parts[-1], app.uid())
            if image_data:
                from . import image_editor
                for item in image_data['files']:
                    entry=item['path']
                    if not isinstance(entry,str) or not re.fullmatch(r'files/\d+\.png',entry) or entry not in names:
                        raise ValueError('图像项目素材路径无效')
                    dest=app.DATA/'bundled-media'/(app.uid()+'.png');dest.parent.mkdir(exist_ok=True);created.append(dest)
                    with archive.open(entry) as raw,dest.open('wb') as out:shutil.copyfileobj(raw,out,1024**2)
                    normalized=dest.with_suffix('.validate.png')
                    try:
                        item['width'],item['height']=image_editor.canonical(dest,normalized);normalized.replace(dest)
                    finally:normalized.unlink(missing_ok=True)
                    item['path']=str(dest)
                image_data=remap(image_data)
            p = remap(p); tables = remap(tables); pid = p['id']
            def belongs(value, table, optional=False):
                if optional and value is None:
                    return
                if not isinstance(value, str) or value not in {r['id'] for r in tables[table]}:
                    raise ValueError('项目包素材引用缺失')
            for scene in p['scenes']:
                belongs(scene.get('media_id'), 'media', optional=True)
            for clip in p['audio_clips']:
                belongs(clip.get('asset_id'), 'audio_assets', optional=True)
                belongs(clip.get('voice_id'), 'voices', optional=True)
            for row in tables['audio_assets']:
                belongs(row['voice_id'], 'voices')
            # Hash imported bytes before content-addressed deduplication. Never
            # let a manifest claim the identity of an unrelated local file.
            for row in tables['library_files']:
                path = Path(row['path'])
                with path.open('rb') as stream:
                    digest = hashlib.sha256()
                    for block in iter(lambda: stream.read(1024**2), b''):
                        digest.update(block)
                if digest.hexdigest() != row['sha256'] or path.stat().st_size != row['size']:
                    raise ValueError('项目包素材校验失败')
                if row['media_type'] not in ('image', 'video', 'audio'):
                    raise ValueError('项目包素材类型无效')
            for table in ('media', 'voices', 'audio_assets', 'sound_assets'):
                for row in tables[table]:
                    if not finishing.numeric(row['duration'], .001, 36000):
                        raise ValueError('项目包素材时长无效')
            for row in tables['library_assets']:
                if row['kind'] not in assets.KINDS or not isinstance(row['name'], str) or not 1 <= len(row['name']) <= 100:
                    raise ValueError('项目包创作素材无效')
                if not isinstance(json.loads(row['tags_json']), list):
                    raise ValueError('项目包素材标签无效')
            imported_assets = {row['id'] for row in tables['library_assets']}
            imported_versions = {row['id'] for row in tables['library_versions']}
            for row in tables['library_versions']:
                meta = json.loads(row['metadata_json'])
                if row['asset_id'] not in imported_assets or not isinstance(meta, dict):
                    raise ValueError('项目包素材版本无效')
                if meta.get('voice_id'):
                    belongs(meta['voice_id'], 'voices')
                refs = meta.get('reference_version_ids', [])
                if not isinstance(refs, list) or any(not isinstance(v, str) or v not in imported_versions for v in refs):
                    raise ValueError('项目包参考素材缺失')
                if meta.get('character_version_id') and meta['character_version_id'] not in imported_versions:
                    raise ValueError('项目包角色素材缺失')
            with app.db() as con:
                for table, columns in TABLES.items():
                    for row in tables[table]:
                        if 'project_id' in row and row['project_id'] not in (None, pid): raise ValueError('项目包素材范围无效')
                        if table == 'library_files':
                            existing = con.execute('SELECT id,path FROM library_files WHERE sha256=?', (row['sha256'],)).fetchone()
                            if existing:
                                # Reuse only verified existing files; preserve imported bytes if old file is missing.
                                if not assets.file_path(app, existing).is_file():
                                    con.execute('UPDATE library_files SET path=? WHERE id=?', (row['path'], existing['id']))
                                for version in tables['library_versions']:
                                    if version['file_id'] == row['id']: version['file_id'] = existing['id']
                                continue
                        con.execute('INSERT INTO '+table+' ('+','.join(columns)+') VALUES('+','.join('?' for _ in columns)+')', tuple(row[k] for k in columns))
                con.execute('INSERT INTO projects(id,name,scenes_json,revision,updated,project_type) VALUES(?,?,?,0,?,?)', (pid, str(p['name'])[:80], '[]', time.time(),project_type))
                if image_data:
                    for item in image_data['files']:
                        con.execute('INSERT INTO image_files VALUES(?,?,?,?,?,?,?)',(item['id'],pid,item['path'],item['width'],item['height'],str(item['name'])[:100],time.time()))
                        if item.get('in_library',True) is True:
                            con.execute('INSERT INTO image_library VALUES(?,?,?)',(item['id'],pid,time.time()))
                    value=image_editor.validate(con,pid,image_data['document'])
                    con.execute('INSERT INTO image_documents VALUES(?,0,?)',(pid,json.dumps(value,ensure_ascii=False)))
                p['revision'] = 0
                app.update_project(con, pid, p)
                # Project update validates all normal editing invariants; extras use the same service.
                finishing.save(app, con, pid, dict(revision=1, finishing=p.get('finishing', {})))
                scene_ids = {s['id'] for s in p['scenes']}
                for row in tables['shot_bindings']:
                    binding = json.loads(row['binding_json'])
                    if row['scene_id'] not in scene_ids or not isinstance(binding, dict) or any(v not in imported_versions for v in assets._version_ids(binding)):
                        raise ValueError('项目包镜头参考无效')
                for row in tables['library_versions']:
                    if row['file_id'] and not con.execute('SELECT 1 FROM library_files WHERE id=?', (row['file_id'],)).fetchone(): raise ValueError('素材版本文件缺失')
            return pid
    except (KeyError, TypeError, AttributeError, sqlite3.IntegrityError, zipfile.BadZipFile, json.JSONDecodeError) as exc:
        for path in created: path.unlink(missing_ok=True)
        raise ValueError('无法读取项目包') from exc
    except BaseException:
        for path in created: path.unlink(missing_ok=True)
        raise


def dispatch(handler, app, method, path):
    match = re.fullmatch(r'/api/projects/([a-f0-9]{32})/bundle', path)
    if method == 'GET' and match:
        with tempfile.TemporaryDirectory(prefix='magentic-backup-') as temp:
            dest = Path(temp) / 'project.magentic.zip'
            export_bundle(app, match[1], dest)
            handler.serve_file(dest, True)
        return True
    if method == 'POST' and path == '/api/projects/import-bundle':
        handler.check_origin()
        size = int(handler.headers.get('Content-Length', 0))
        if handler.headers.get('Content-Type') != 'application/octet-stream' or not 0 < size <= MAX_BYTES:
            raise ValueError('请上传 1GB 以内的项目 ZIP 包')
        with tempfile.TemporaryDirectory(prefix='magentic-import-') as temp:
            source = Path(temp) / 'project.zip'; handler.connection.settimeout(120)
            with source.open('wb') as out:
                remaining = size
                while remaining:
                    block = handler.rfile.read(min(remaining,1024**2))
                    if not block: raise ValueError('项目上传中断')
                    out.write(block); remaining -= len(block)
            pid = import_bundle(app, source)
        handler.json_response(app.state(pid), 201)
        return True
    return False
