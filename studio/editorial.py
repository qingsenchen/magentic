"""Narrative intent and cut order are separate from immutable media takes.

The first cut contains every shot for compatibility. Users can subsequently
remove shots from the cut or reorder it without deleting/reordering the story.
"""
import json

STORY_FIELDS = ('summary', 'hook', 'setup', 'twist', 'payoff')


def initialize(con):
    columns = {row[1] for row in con.execute('PRAGMA table_info(projects)')}
    if 'story_json' not in columns:
        con.execute("ALTER TABLE projects ADD COLUMN story_json TEXT NOT NULL DEFAULT '{}'")
    if 'timeline_json' not in columns:
        con.execute('ALTER TABLE projects ADD COLUMN timeline_json TEXT')


def hydrate(project):
    project['story'] = json.loads(project.pop('story_json', '{}'))
    stored = project.pop('timeline_json', None)
    project['timeline_order'] = (json.loads(stored) if stored is not None
                                 else [s['id'] for s in project['scenes']])


def validate_story(value):
    if not isinstance(value, dict) or set(value) - set(STORY_FIELDS):
        raise ValueError('故事结构格式错误')
    result = {}
    for key in STORY_FIELDS:
        text = value.get(key, '')
        if not isinstance(text, str) or len(text) > 2000:
            raise ValueError('故事结构的每项说明最多 2000 字')
        result[key] = text.strip()
    return result


def validate_order(value, scenes):
    if (not isinstance(value, list) or any(not isinstance(sid, str) for sid in value)
            or len(set(value)) != len(value) or set(value) - {s['id'] for s in scenes}):
        raise ValueError('时间线需要当前项目的镜头 ID，每个镜头至多出现一次')
    return list(value)


def cut_scenes(project):
    index = {s['id']: s for s in project['scenes']}
    return [index[sid] for sid in project['timeline_order'] if sid in index]
