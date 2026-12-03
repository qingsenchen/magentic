"""Local Diffusers image directory; no model downloads or remote Python code."""

def run(profile, request):
    import torch
    from diffusers import DiffusionPipeline
    options = profile['options']
    dtype = getattr(torch, options.get('dtype', 'float16'))
    pipe = DiffusionPipeline.from_pretrained(profile['model_path'], torch_dtype=dtype, local_files_only=True)
    if options.get('offload', True):
        pipe.enable_model_cpu_offload()
    else:
        pipe.to(options.get('device', 'cuda'))
    if hasattr(pipe, 'enable_vae_tiling'):
        pipe.enable_vae_tiling()
    generator = torch.Generator(device='cpu').manual_seed(int(request['seed']))
    image = pipe(prompt=request['prompt'], num_inference_steps=request['steps'],
                 width=options.get('width', 768), height=options.get('height', 512),
                 generator=generator).images[0]
    image.save(request['output'], format='PNG')
    return {'output': request['output']}
