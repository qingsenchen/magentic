"""Read-only extension catalog. Listing files never loads or executes skills."""
import json
from pathlib import Path
import re


MAX_SKILL_BYTES = 65536
MAX_SKILLS = 200


def _skills_root(data):
    root = Path(data) / 'skills'
    if root.is_symlink():
        raise ValueError('技能目录不能是符号链接')
    return root


def _read_skill(data, identity):
    # A catalog entry is one immediate subdirectory, never an arbitrary path.
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}', identity):
        raise ValueError('技能编号无效')
    root = _skills_root(data)
    folder = root / identity
    path = folder / 'SKILL.md'
    if folder.is_symlink() or path.is_symlink() or not path.is_file():
        raise ValueError('技能文件不存在')
    if path.resolve().parent.parent != root.resolve():
        raise ValueError('技能文件路径无效')
    with path.open('rb') as source:
        raw = source.read(MAX_SKILL_BYTES + 1)
    if len(raw) > MAX_SKILL_BYTES:
        raise ValueError('技能文件不能超过 64 KB')
    return raw.decode('utf-8-sig')


def _metadata(content, fallback):
    """Read the name/description scalar subset without adding a YAML runtime."""
    lines = content.splitlines()
    values = {}
    if lines and lines[0].strip() == '---':
        for index in range(1, len(lines)):
            line = lines[index]
            if line.strip() in ('---', '...'):
                break
            match = re.match(r'^(name|description):\s*(.*?)\s*$', line)
            if not match:
                continue
            key, value = match.groups()
            if value in ('', '>', '>-', '>+', '|', '|-', '|+'):
                parts = []
                for continuation in lines[index + 1:]:
                    if continuation and not continuation[0].isspace():
                        break
                    parts.append(continuation.strip())
                value = ' '.join(parts).strip()
            elif value.startswith('"'):
                try:
                    value = json.loads(value)
                except ValueError:
                    value = value.strip('"')
            elif value.startswith("'") and value.endswith("'"):
                value = value[1:-1].replace("''", "'")
            if isinstance(value, str):
                values[key] = value[:4000]
    return dict(name=values.get('name') or fallback, description=values.get('description', ''))


def skills_catalog(data):
    root = Path(data) / 'skills'
    result = dict(items=[], directory=str(root.absolute()), error='', truncated=False)
    try:
        root = _skills_root(data)
        if not root.exists():
            return result
        for folder in sorted(root.iterdir(), key=lambda item: item.name.casefold()):
            if (folder.is_symlink() or not folder.is_dir()
                    or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}', folder.name)
                    or not (folder / 'SKILL.md').exists()):
                continue
            if len(result['items']) >= MAX_SKILLS:
                result['truncated'] = True
                break
            item = dict(id=folder.name, name=folder.name, description='', error='')
            try:
                item.update(_metadata(_read_skill(data, folder.name), folder.name))
            except (OSError, UnicodeError, ValueError):
                item['error'] = '技能文件无法读取，请检查 UTF-8 编码、文件大小和路径'
            result['items'].append(item)
    except (OSError, ValueError):
        result['error'] = '技能目录无法读取'
    return result


def skill_detail(data, identity):
    content = _read_skill(data, identity)
    return dict(id=identity, content=content, **_metadata(content, identity))


def inventory(host, con):
    harness = host.HARNESS
    agents = []
    if 'creative_team' in harness.services:
        catalog = harness.service('creative_team').catalog()
        for kind in ('agents', 'styles'):
            for entry in catalog[kind]:
                item = dict(entry, kind='agent' if kind == 'agents' else 'style', model='')
                if kind == 'agents' and 'models' in harness.services:
                    try:
                        _, _, item['model'] = harness.service('models').resolve(con, entry['id'])
                    except ValueError:
                        pass
                agents.append(item)
    plugins = harness.inventory()
    schemas = {schema['function']['name']: schema['function'] for schema in harness.schemas()}
    for plugin in plugins:
        plugin['tools'] = [dict(name=name, description=schemas.get(name, {}).get('description', ''))
                           for name in plugin['tools']]
    return dict(agents=agents, plugins=plugins, skills=skills_catalog(host.DATA))
