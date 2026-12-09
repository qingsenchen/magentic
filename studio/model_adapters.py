"""Implemented provider/model contracts, independent of saved connections.

A provider URL is not a capability declaration. New media models must register
an exact vendor/model pair here and supply a tested request/response contract.
"""
from dataclasses import dataclass


@dataclass(frozen=True)
class Adapter:
    id: str
    vendor: str
    model: str
    kind: str
    capabilities: tuple
    operations: tuple = ()
    endpoint: str = ''
    transport: str = ''


ADAPTERS = (
    Adapter('moark-h3', 'moark', 'MiniMax-H3', 'video',
            ('text_to_video', 'generated_audio'), endpoint='/async/videos/generations', transport='moark-video'),
    Adapter('moark-z-image-turbo', 'moark', 'z-image-turbo', 'image',
            ('text_to_image',), ('generate',), '/images/generations', 'images-json'),
    Adapter('moark-qwen-image-edit', 'moark', 'Qwen-Image-Edit', 'image',
            ('image_edit',), ('edit',), '/images/edits', 'images-multipart'),
    Adapter('moark-qwen-image-layered', 'moark', 'qwen-image-layered', 'image',
            ('image_layers',), ('layers',), '/images/layers', 'moark-layers'),
    Adapter('openai-gpt-image-1', 'openai', 'gpt-image-1', 'image',
            ('text_to_image', 'image_edit', 'inpaint'), ('generate', 'edit', 'inpaint'), transport='openai-images'),
)


def get(identity):
    spec = next((item for item in ADAPTERS if item.id == identity), None)
    if spec is None:
        raise ValueError('模型尚未适配')
    return spec


def for_provider(config, kind=None):
    vendor = config.get('preset')
    return [item for item in ADAPTERS if item.vendor == vendor and (kind is None or item.kind == kind)]


def require(config, model, kind):
    spec = next((item for item in for_provider(config, kind) if item.model == model), None)
    if spec is None:
        raise ValueError('此供应商的模型尚未适配')
    return spec


def image_request(spec, operation, prompt, layers):
    """Return the contract, rather than inferring a protocol from a model name."""
    if operation not in spec.operations:
        raise ValueError('此模型不支持所选图像操作')
    if spec.transport == 'moark-layers':
        return spec.endpoint, dict(model=spec.model, layers=layers), True
    endpoint = '/images/generations' if operation == 'generate' else '/images/edits'
    fields = dict(model=spec.model, prompt=prompt, n=1)
    if spec.transport == 'openai-images':
        fields.update(size='auto', output_format='png')
    elif spec.transport in ('images-json', 'images-multipart'):
        fields.update(size='1024x1024', response_format='b64_json')
        endpoint = spec.endpoint
    else:
        raise ValueError('图像适配器未实现请求格式')
    return endpoint, fields, False


def card(spec):
    return dict(id=spec.id, adapter_id=spec.id, name=spec.model, variant=spec.model,
                kind=spec.kind, source='api', provider={'moark':'Moark','openai':'OpenAI'}.get(spec.vendor,spec.vendor), vendor=spec.vendor,
                capabilities=list(spec.capabilities), operations=list(spec.operations))
