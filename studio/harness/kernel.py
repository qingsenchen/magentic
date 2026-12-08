"""Scoped service, tool, prompt and event effects with reverse-order disposal."""
import copy
import importlib
import json
import re
from dataclasses import dataclass


@dataclass(frozen=True)
class PluginContext:
    harness: object
    owner: str
    config: dict

    @property
    def host(self):
        return self.harness.host

    def require(self, name):
        return self.harness.service(name)

    def provide(self, name, value):
        self.harness._register(self.owner, 'services', name, value)

    def tool(self, schema, handler):
        name = schema['function']['name']
        if not re.fullmatch(r'[A-Za-z0-9_-]{1,64}', name):
            raise ValueError('工具名称无效')
        self.harness._register(self.owner, 'tools', name, (copy.deepcopy(schema), handler))

    def prompt(self, name, text):
        self.harness._register(self.owner, 'prompts', name, text)

    def on(self, topic, handler):
        token = object()
        self.harness._register(self.owner, 'listeners', token, (topic, handler))

    def defer(self, callback):
        self.harness._effects[self.owner].append(callback)


class Harness:
    """Load trusted server-side plugins; registrations cannot outlive their owner."""
    def __init__(self, host):
        self.host = host
        self.services, self.tools, self.prompts, self.listeners = {}, {}, {}, {}
        self._effects, self._mounted = {}, {}
        self.frozen = False

    def service(self, name):
        try:
            return self.services[name][1]
        except KeyError:
            raise ValueError(f'缺少插件服务：{name}') from None

    def _register(self, owner, kind, name, value):
        bucket = getattr(self, kind)
        if name in bucket:
            raise ValueError(f'重复注册 {kind}: {name}')
        bucket[name] = (owner, value)
        self._effects[owner].append(lambda: bucket.pop(name, None))

    def mount(self, module, config=None):
        if self.frozen:
            raise ValueError('运行中的插件组合不可修改，请修改 profile 并重启')
        identity = module.NAME
        if identity in self._mounted:
            raise ValueError('重复插件：' + identity)
        for dependency in getattr(module, 'REQUIRES', ()):
            self.service(dependency)
        self._effects[identity] = []
        try:
            module.setup(PluginContext(self, identity, copy.deepcopy(config or {})))
        except BaseException:
            for undo in reversed(self._effects.pop(identity)):
                undo()
            raise
        self._mounted[identity] = module

    def unmount(self, identity):
        if self.frozen:
            raise ValueError('运行中的插件组合不可修改')
        module = self._mounted[identity]
        provided = {name for name, (owner, _) in self.services.items() if owner == identity}
        for name, other in self._mounted.items():
            if name != identity and provided.intersection(getattr(other, 'REQUIRES', ())):
                raise ValueError(f'插件 {identity} 仍被 {name} 依赖')
        errors = []
        for undo in reversed(self._effects.pop(identity)):
            try:
                undo()
            except Exception as exc:
                errors.append(exc)
        del self._mounted[identity]
        if errors:
            raise RuntimeError(f'插件释放失败：{identity}') from errors[0]

    def close(self):
        self.frozen = False
        errors = []
        for name in list(self._mounted)[::-1]:
            try:
                self.unmount(name)
            except Exception as exc:
                errors.append(exc)
        if errors:
            raise RuntimeError('部分插件未能正常释放') from errors[0]

    def emit(self, topic, payload):
        # Ordered hooks may intercept by raising; no hooks are swallowed silently.
        for _, (event, listener) in tuple(self.listeners.values()):
            if topic == event:
                listener(payload)

    def schemas(self):
        return [copy.deepcopy(value[0]) for _, value in self.tools.values()]

    def system_prompt(self):
        return '\n\n'.join(text for _, text in self.prompts.values())

    def execute(self, name, args, context):
        if name not in self.tools:
            raise ValueError('未知或未启用的工具：' + name)
        schema, handler = self.tools[name][1]
        parameters = schema['function']['parameters']
        validate(args, parameters)
        payload = dict(name=name, arguments=args, context=context)
        self.emit('tools/pre-execute', payload)
        # Workflow plugins may prepare a review card instead of executing a tool.
        if 'production' in self.services:
            pending = self.service('production').gate(name, args, context)
            if pending is not None:
                self.emit('tools/post-execute', dict(payload, result=pending))
                return pending
        result = handler(context, **args)
        self.emit('tools/post-execute', dict(payload, result=result))
        return result

    def inventory(self):
        return [dict(id=name, description=getattr(module, 'DESCRIPTION', ''),
                     services=[n for n, (owner, _) in self.services.items() if owner == name],
                     tools=[n for n, (owner, _) in self.tools.items() if owner == name],
                     requires=list(getattr(module, 'REQUIRES', ()))) for name, module in self._mounted.items()]


def validate(value, schema):
    """Supported schema subset shared by built-in and extension tools."""
    kind = schema.get('type')
    valid = {'object': lambda: isinstance(value, dict), 'string': lambda: isinstance(value, str),
             'integer': lambda: type(value) is int, 'number': lambda: type(value) in (int, float),
             'boolean': lambda: type(value) is bool, 'array': lambda: isinstance(value, list)}
    if kind not in valid or not valid[kind]():
        raise ValueError('工具参数类型错误')
    if kind == 'object':
        props = schema.get('properties', {})
        if set(schema.get('required', [])) - set(value):
            raise ValueError('缺少工具参数')
        if schema.get('additionalProperties') is False and set(value) - set(props):
            raise ValueError('工具包含未支持的参数')
        for key, item in value.items():
            if key in props:
                validate(item, props[key])
    if kind == 'array':
        if len(value) > 100:
            raise ValueError('工具数组最多 100 项')
        for item in value:
            validate(item, schema['items'])
    if kind == 'number':
        import math
        if not math.isfinite(value):
            raise ValueError('工具数字必须有限')
    if kind == 'string' and len(value) > 12000:
        raise ValueError('工具文本过长')
    if 'enum' in schema and value not in schema['enum']:
        raise ValueError('工具参数取值无效')


DEFAULT_PLUGINS = ['studio.plugins.sessions', 'studio.plugins.models', 'studio.plugins.video',
                   'studio.plugins.assets', 'studio.plugins.candidates', 'studio.plugins.dialogue', 'studio.plugins.finishing', 'studio.plugins.production', 'studio.plugins.image', 'studio.plugins.prompts', 'studio.plugins.creative_team', 'studio.plugins.loop']


def boot(host, profile=None):
    entries = [{'module': path} for path in DEFAULT_PLUGINS]
    if profile:
        from pathlib import Path
        config = json.loads(Path(profile).read_text())
        entries = config.get('plugins')
        if not isinstance(entries, list) or len(entries) > 50:
            raise ValueError('profile 需要 plugins 数组，最多 50 项')
    harness = Harness(host)
    try:
        for entry in entries:
            if not isinstance(entry, dict) or not isinstance(entry.get('module'), str) or not isinstance(entry.get('config', {}), dict):
                raise ValueError('profile 插件项格式无效')
            if entry.get('enabled', True):
                harness.mount(importlib.import_module(entry['module']), entry.get('config', {}))
        for required in ('sessions', 'models', 'agent_loop'):
            harness.service(required)
        harness.frozen = True
        return harness
    except BaseException:
        harness.close()
        raise
