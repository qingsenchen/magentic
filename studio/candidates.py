"""Shot takes are immutable media; adoption changes only the editing selection.

Existing media/job rows already contain historical takes. Derive candidates from
them so existing projects gain the library without copying files or rewriting IDs.
"""
import json


def list_for_project(con, identity):
    rows = con.execute(
        'SELECT m.id,m.scene_id,m.duration,m.prompt,m.seed,j.created,j.snapshot '
        'FROM media m LEFT JOIN jobs j ON j.id=m.id '
        'WHERE m.project_id=? AND m.scene_id IS NOT NULL '
        'ORDER BY COALESCE(j.created,0),m.rowid', (identity,))
    grouped = {}
    for row in rows:
        item = dict(row)
        snapshot = json.loads(item.pop('snapshot') or '{}')
        item['model'] = snapshot.get('model_selection') if isinstance(snapshot, dict) else None
        item['steps'] = snapshot.get('steps') if isinstance(snapshot, dict) else None
        item['kind'] = 'import' if item['prompt'] == '__import__' else 'generate'
        takes = grouped.setdefault(item.pop('scene_id'), [])
        item['version'] = len(takes) + 1
        takes.append(item)
    return grouped


def attach(con, project):
    grouped = list_for_project(con, project['id'])
    for scene in project['scenes']:
        scene['candidates'] = grouped.get(scene['id'], [])


def adopt(app, con, identity, scene_id, media_id, revision):
    """Select an owned take atomically; retain valid cuts and the next-run recipe."""
    if not isinstance(media_id, str) or not media_id:
        raise app.APIError(400, '请选择候选素材')
    project = app.project(con, identity)
    if revision != project['revision']:
        raise app.APIError(409, '项目已更新，请同步后重新选择候选版本')
    scene = next((s for s in project['scenes'] if s['id'] == scene_id), None)
    if scene is None:
        raise app.APIError(404, '分镜不存在')
    media = con.execute('SELECT duration FROM media WHERE id=? AND project_id=? AND scene_id=?',
                        (media_id, identity, scene_id)).fetchone()
    if media is None:
        raise app.APIError(400, '候选素材不属于当前分镜')
    if scene['media_id'] == media_id:
        return
    scene['media_id'] = media_id
    if not 0 <= scene['trim_start'] < scene['trim_end'] <= media['duration'] + .001:
        scene.update(trim_start=0, trim_end=round(min(5, media['duration']) * 24) / 24)
    app.save_project(con, project)
