"""Direct Wan 2.1 Diffusers pipelines, distinct T2V and I2V checkpoints.

This does not load a ComfyUI MiniMax checkpoint, quantized UNET or workflow.
"""
import gc
import subprocess
from pathlib import Path
import tempfile
import time


def duration(options):
    """Discard Wan's terminal frame, retaining the default five-second contract."""
    return (options.get('num_frames', 81) - 1) / 16


def _run_mps(profile, request):
    """Load text, diffusion and VAE separately on Macs with unified memory.

    The large UMT5 encoder stays on CPU and can use Quanto int8 weights. Only
    the video transformer runs on Metal; VAE decoding uses float32 on CPU to
    avoid unsupported/unstable MPS 3D convolution paths.
    """
    import torch
    from diffusers import AutoencoderKLWan, WanPipeline
    from transformers import QuantoConfig, UMT5EncoderModel
    if not torch.backends.mps.is_available():
        raise RuntimeError('MPS 不可用，需要 Apple Silicon 与支持 MPS 的 PyTorch')
    directory, options = profile['model_path'], profile['options']
    dtype = getattr(torch, options.get('dtype', 'bfloat16'))
    started = time.perf_counter()
    timings = {}
    print('Wan MPS 1/3：CPU 文本编码，之后卸载文本模型', flush=True)
    encoder_options = dict(torch_dtype=torch.bfloat16, local_files_only=True, low_cpu_mem_usage=True)
    if options.get('text_encoder_quantization') == 'int8':
        encoder_options['quantization_config'] = QuantoConfig(weights='int8')
    encoder = UMT5EncoderModel.from_pretrained(str(Path(directory) / 'text_encoder'), **encoder_options)
    text_pipe = WanPipeline.from_pretrained(directory, text_encoder=encoder, transformer=None,
                                             vae=None, torch_dtype=torch.bfloat16, local_files_only=True)
    guidance = options.get('guidance_scale', 5.0)
    with torch.inference_mode():
        prompt, negative = text_pipe.encode_prompt(
            request['prompt'], negative_prompt='', do_classifier_free_guidance=guidance > 1,
            device=torch.device('cpu'), dtype=dtype,
            max_sequence_length=options.get('max_sequence_length', 226))
    if any(value is not None and not torch.isfinite(value).all() for value in (prompt, negative)):
        raise RuntimeError('Wan 文本编码出现非有限值，未开始视频采样')
    del text_pipe, encoder
    gc.collect()
    timings['text_seconds'] = time.perf_counter() - started

    print('Wan MPS 2/3：Metal 视频采样', flush=True)
    pipe = WanPipeline.from_pretrained(directory, text_encoder=None, tokenizer=None, vae=None,
                                       torch_dtype=dtype, local_files_only=True)
    pipe.to('mps')
    processor = pipe.video_processor
    sample_started = time.perf_counter()
    def progress(_pipeline, step, _timestep, values):
        print(f'Wan MPS：{step + 1}/{request["steps"]} 步，采样耗时 {time.perf_counter() - sample_started:.1f}s', flush=True)
        return values
    with torch.inference_mode():
        latents = pipe(
            prompt_embeds=prompt.to('mps'), negative_prompt_embeds=negative.to('mps') if negative is not None else None,
            width=options.get('width', 832), height=options.get('height', 480),
            num_frames=options.get('num_frames', 81), num_inference_steps=request['steps'],
            guidance_scale=guidance, generator=torch.Generator(device='cpu').manual_seed(int(request['seed'])),
            output_type='latent', callback_on_step_end=progress).frames.detach().to('cpu', torch.float32)
    torch.mps.synchronize()
    del pipe, prompt, negative
    gc.collect()
    torch.mps.empty_cache()
    timings['diffusion_seconds'] = time.perf_counter() - sample_started
    if not torch.isfinite(latents).all():
        raise RuntimeError('Wan MPS 采样出现非有限值，未输出视频')

    print('Wan MPS 3/3：CPU float32 视频解码', flush=True)
    decode_started = time.perf_counter()
    vae = AutoencoderKLWan.from_pretrained(directory, subfolder='vae', torch_dtype=torch.float32, local_files_only=True)
    vae.enable_tiling()
    # The same latent normalization used by WanPipeline's standard decode path.
    mean = torch.tensor(vae.config.latents_mean).view(1, vae.config.z_dim, 1, 1, 1)
    std = torch.tensor(vae.config.latents_std).view(1, vae.config.z_dim, 1, 1, 1)
    with torch.inference_mode():
        video = vae.decode(latents * std + mean, return_dict=False)[0]
        if not torch.isfinite(video).all():
            raise RuntimeError('Wan VAE 解码出现非有限值，未输出视频')
        frames = processor.postprocess_video(video, output_type='np')[0]
    timings['decode_seconds'] = time.perf_counter() - decode_started
    return frames, timings


def run(profile, request):
    from diffusers.utils import export_to_video
    options = profile['options']
    if options.get('device') == 'mps':
        frames, timings = _run_mps(profile, request)
    else:
        frames, timings = _run_standard(profile, request)
    with tempfile.TemporaryDirectory(dir=Path(request['output']).parent) as temp:
        raw = str(Path(temp) / 'raw.mp4')
        export_to_video(frames, raw, fps=16)
        subprocess.run(['ffmpeg', '-n', '-v', 'error', '-i', raw, '-t', str(duration(options)), '-vf', 'fps=24',
                        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an', '-movflags', '+faststart', request['output']], check=True)
    return {'output': request['output'], 'duration': duration(options), 'timings': timings}


def _run_standard(profile, request):
    import torch
    from diffusers import WanPipeline, WanImageToVideoPipeline, AutoencoderKLWan
    from diffusers.utils import load_image
    options, directory = profile['options'], profile['model_path']
    vae = AutoencoderKLWan.from_pretrained(directory, subfolder='vae', torch_dtype=torch.float32, local_files_only=True)
    cls = WanImageToVideoPipeline if profile['engine'] == 'wan_i2v' else WanPipeline
    pipe = cls.from_pretrained(directory, vae=vae, torch_dtype=getattr(torch, options.get('dtype', 'bfloat16')), local_files_only=True)
    if options.get('offload', True):
        pipe.enable_model_cpu_offload()
    else:
        pipe.to(options.get('device', 'cuda'))
    pipe.vae.enable_tiling()
    kwargs = dict(prompt=request['prompt'], width=options.get('width', 832), height=options.get('height', 480),
                  num_frames=options.get('num_frames', 81), num_inference_steps=request['steps'], guidance_scale=options.get('guidance_scale', 5.0),
                  max_sequence_length=options.get('max_sequence_length', 226),
                  generator=torch.Generator(device='cpu').manual_seed(int(request['seed'])))
    if profile['engine'] == 'wan_i2v':
        frame = request.get('first_frame_path')
        if not frame:
            raise ValueError('Wan I2V 需要已确认的首帧')
        kwargs['image'] = load_image(frame)
    frames = pipe(**kwargs).frames[0]
    return frames, {}
