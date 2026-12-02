"""Optional sample plugin: workspace style guidance without changing the loop."""
NAME = 'style-guide'
DESCRIPTION = '示例扩展：为创作过程提供统一风格指南'
REQUIRES = ()


def setup(ctx):
    guide = ctx.config.get('guide', '写实电影风格，镜头平稳，光线自然，声音简洁。')
    if not isinstance(guide, str) or not 1 <= len(guide) <= 4000:
        raise ValueError('style-guide.guide 需要 1～4000 字')
    ctx.prompt('style-guide', '当前工作室风格指南（用户有明确要求时优先采用用户要求）：' + guide)
    ctx.tool({'type': 'function', 'function': {
        'name': 'get_style_guide', 'description': '读取当前工作室风格指南。',
        'parameters': {'type': 'object', 'properties': {}, 'required': [], 'additionalProperties': False},
    }}, lambda context: {'guide': guide})
