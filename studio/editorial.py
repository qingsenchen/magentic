"""Narrative intent and cut order are separate from immutable media takes.

The first cut contains every shot for compatibility. Users can subsequently
remove shots from the cut or reorder it without deleting/reordering the story.
"""
import json

MAX_SCRIPT_LENGTH = 100000


def initialize(con):
    columns = {row[1] for row in con.execute('PRAGMA table_info(projects)')}
    if 'story_json' not in columns:
        con.execute("ALTER TABLE projects ADD COLUMN story_json TEXT NOT NULL DEFAULT '{}'")
    if 'timeline_json' not in columns:
        con.execute('ALTER TABLE projects ADD COLUMN timeline_json TEXT')


def hydrate(project):
    stored_story = json.loads(project.pop('story_json', '{}'))
    # Preserve existing writing when opening projects created with structured fields.
    project['story'] = stored_story if 'markdown' in stored_story else {
        'markdown': '\n\n'.join(text for text in stored_story.values() if isinstance(text, str) and text)}
    stored = project.pop('timeline_json', None)
    project['timeline_order'] = (json.loads(stored) if stored is not None
                                 else [s['id'] for s in project['scenes']])


def validate_story(value):
    if not isinstance(value, dict) or set(value) - {'markdown'}:
        raise ValueError('剧本需要 Markdown 文本')
    text = value.get('markdown', '')
    if not isinstance(text, str) or len(text) > MAX_SCRIPT_LENGTH:
        raise ValueError('剧本最多 100000 字')
    return {'markdown': text}


def validate_order(value, scenes):
    if (not isinstance(value, list) or any(not isinstance(sid, str) for sid in value)
            or len(set(value)) != len(value) or set(value) - {s['id'] for s in scenes}):
        raise ValueError('时间线需要当前项目的镜头 ID，每个镜头至多出现一次')
    return list(value)


def cut_scenes(project):
    index = {s['id']: s for s in project['scenes']}
    return [index[sid] for sid in project['timeline_order'] if sid in index]
