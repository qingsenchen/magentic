"""OpenAI-compatible model service using the administrator's saved providers."""
import json
from .. import model_config
NAME = 'compatible-models'
DESCRIPTION = '供应商配置、角色选模与 Chat Completions 适配'
REQUIRES = ()

def resolve(con, role):
    settings = json.loads(con.execute('SELECT config FROM agent_model_settings WHERE id=1').fetchone()[0])
    choice = settings.get('roles', {}).get(role) or settings.get('default')
    if choice is None:
        raise ValueError('请先在“模型配置”中设置默认模型或当前角色模型')
    model_config.valid_selection(con, choice)
    row = model_config.get_provider(con, choice['provider_id'])
    config = json.loads(row['config'])
    model = next(m for m in config['models'] if m['alias'] == choice['model_alias'])
    return row, model, config['name'] + ' / ' + model['alias']



class Models:
    def __init__(self, app):
        self.app = app

    def resolve(self, con, role):
        return resolve(con, role)

    def request(self, row, model, messages, tools):
        return model_config.remote(self.app.DATA, row, '/chat/completions', {
            'model': model['model_name'], 'messages': messages, 'tools': tools,
            'tool_choice': 'auto', 'stream': False, 'max_tokens': model['max_output_tokens'],
        }, timeout=120)


def setup(ctx):
    ctx.provide('models', Models(ctx.host))
