"""OpenAI-compatible model service using the administrator's saved providers."""
import json
from .. import model_config
NAME = 'compatible-models'
DESCRIPTION = '文本 API 与本机 GGUF 推理、角色模型选择'
REQUIRES = ()

def resolve(con, role):
    settings = json.loads(con.execute('SELECT config FROM agent_model_settings WHERE id=1').fetchone()[0])
    choice = settings.get('roles', {}).get(role) or settings.get('default')
    if choice is None:
        raise ValueError('请先在“模型配置”中设置默认模型或当前角色模型')
    model_config.valid_selection(con, choice, kind='text')
    row = model_config.get_provider(con, choice['provider_id'])
    config = json.loads(row['config'])
    model = next(m for m in config['models'] if m['alias'] == choice['model_alias'])
    return row, model, config['name'] + ' / ' + model['alias']



class Models:
    def __init__(self, app):
        self.app = app

    def resolve(self, con, role):
        from .. import local_runtime
        profile = local_runtime.selection(self.app, con, 'text')
        if profile:
            return {'local_profile': profile}, {'model_name': profile['id'], 'max_output_tokens': profile['options'].get('max_tokens', 4096)}, profile['name'] + ' / 本机直接推理'
        return resolve(con, role)

    def request(self, row, model, messages, tools, on_delta=None):
        if 'local_profile' in row:
            from .. import local_runtime
            return local_runtime.request_text(self.app, row['local_profile'], messages, tools, model['max_output_tokens'])
        return model_config.remote(self.app.DATA, row, '/chat/completions', {
            'model': model['model_name'], 'messages': messages, 'tools': tools,
            'tool_choice': 'auto', 'stream': bool(on_delta), 'max_tokens': model['max_output_tokens'],
            **({'stream_options': {'include_usage': True}} if on_delta else {}),
        }, timeout=120, on_delta=on_delta)


def setup(ctx):
    ctx.provide('models', Models(ctx.host))
