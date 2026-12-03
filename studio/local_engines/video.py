"""Direct Wan 2.1 Diffusers pipelines, distinct T2V and I2V checkpoints.

This does not load a ComfyUI MiniMax checkpoint, quantized UNET or workflow.
"""
import subprocess
from pathlib import Path
import tempfile


def run(profile, request):
    import torch
    from diffusers import WanPipeline, WanImageToVideoPipeline, AutoencoderKLWan
    from diffusers.utils import export_to_video, load_image
    options = profile['options']
    directory = profile['model_path']
    vae = AutoencoderKLWan.from_pretrained(directory, subfolder='vae', torch_dtype=torch.float32, local_files_only=True)
    cls = WanImageToVideoPipeline if profile['engine'] == 'wan_i2v' else WanPipeline
    pipe = cls.from_pretrained(directory, vae=vae, torch_dtype=getattr(torch, options.get('dtype', 'bfloat16')), local_files_only=True)
    if options.get('offload', True):
        pipe.enable_model_cpu_offload()
    else:
        pipe.to(options.get('device', 'cuda'))
    pipe.vae.enable_tiling()
    kwargs = dict(prompt=request['prompt'], width=options.get('width', 832), height=options.get('height', 480),
                  num_frames=81, num_inference_steps=request['steps'], guidance_scale=options.get('guidance_scale', 5.0),
                  generator=torch.Generator(device='cpu').manual_seed(int(request['seed'])))
    if profile['engine'] == 'wan_i2v':
        frame = request.get('first_frame_path')
        if not frame:
            raise ValueError('Wan I2V 需要已确认的首帧')
        kwargs['image'] = load_image(frame)
    frames = pipe(**kwargs).frames[0]
    # Wan2.1's 81 frames @16fps cover five seconds. Normalize to the editor's 24fps.
    with tempfile.TemporaryDirectory(dir=Path(request['output']).parent) as temp:
        raw = str(Path(temp) / 'raw.mp4')
        export_to_video(frames, raw, fps=16)
        subprocess.run(['ffmpeg', '-n', '-v', 'error', '-i', raw, '-t', '5', '-vf', 'fps=24',
                        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', '-movflags', '+faststart', request['output']], check=True)
    return {'output': request['output']}
