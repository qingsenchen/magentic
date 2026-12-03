"""MiniMax H3 NVFP4 audio/video inference without a workflow or HTTP server.

Uses the operator-installed comfy model library for quantized checkpoint loading,
H3 architecture, sampling and dynamic offload. Does not import nodes, execution,
server, or comfy_extras. The GPL-3.0 upstream library is a separate dependency;
no upstream source is vendored here. ShapeMove owns orchestration and encoding.
"""
import logging
from pathlib import Path
import subprocess
import sys
import tempfile

from . import H3_COMPONENTS


def initialize(options):
    """Set inference-library options before importing any CUDA/model modules."""
    from comfy.cli_args import args
    args.enable_dynamic_vram = True
    args.reserve_vram = options.get('reserve_vram_gb', 3.5)
    args.async_offload = options.get('async_offload', 2)
    args.fast_disk = options.get('fast_disk', False)
    args.offline = True
    import comfy_aimdo.control
    comfy_aimdo.control.init(simple_vram_headroom=int(args.reserve_vram * 1024**3), nvml_pressure=True)
    logging.basicConfig(level=logging.INFO, format='%(message)s', stream=sys.stdout)
    from comfy import model_management, model_patcher, memory_management
    devices = model_management.get_all_torch_devices()
    if not comfy_aimdo.control.init_devices((device.index, int(args.vram_headroom * 1024**3)) for device in devices):
        raise ValueError('H3 需要可用的 AimDO 动态显存管理；请检查 CUDA 环境')
    model_patcher.CoreModelPatcher = model_patcher.ModelPatcherDynamic
    memory_management.aimdo_enabled = True
    print('H3：已启用 AimDO 动态显存管理与磁盘 / CPU offload', flush=True)


def conditioning(clip, vae, request, width, height):
    """Encode raw H3 prompt and an optional, explicitly bound first frame."""
    import numpy as np
    from PIL import Image, ImageOps
    import torch
    images = []
    if request.get('first_frame_path'):
        with Image.open(request['first_frame_path']) as image:
            image = ImageOps.exif_transpose(image).convert('RGB').resize((width, height), Image.Resampling.LANCZOS)
            images.append(torch.from_numpy(np.array(image).astype(np.float32) / 255.0).unsqueeze(0))
    positive = clip.encode_from_tokens_scheduled(clip.tokenize(request['prompt'], images=images))
    if images:
        keyframe = {'resolved_frame_index': 0, 'latent': vae.encode(images[0])}
        positive = [[embedding, dict(metadata, minimax_keyframes=[keyframe])] for embedding, metadata in positive]
    return positive


def encode_video(frames, audio, sample_rate, output):
    """Stream decoded RGB frames to FFmpeg and mux generated stereo audio."""
    import wave
    import numpy as np
    with tempfile.TemporaryDirectory(prefix='h3-encode-', dir=Path(output).parent) as temp:
        wav = Path(temp) / 'audio.wav'
        pcm = (audio[0].detach().cpu().clamp(-1, 1).movedim(0, 1).numpy() * 32767).astype('<i2')
        with wave.open(str(wav), 'wb') as file:
            file.setnchannels(pcm.shape[1])
            file.setsampwidth(2)
            file.setframerate(sample_rate)
            file.writeframes(pcm.tobytes())
        height, width = frames.shape[1:3]
        args = ['ffmpeg', '-n', '-hide_banner', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
                '-s', f'{width}x{height}', '-r', '24', '-i', 'pipe:0', '-i', str(wav), '-t', '5',
                '-c:v', 'libx264', '-crf', '18', '-preset', 'fast', '-pix_fmt', 'yuv420p',
                '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', output]
        process = subprocess.Popen(args, stdin=subprocess.PIPE)
        try:
            for frame in frames[:120]:
                rgb = (frame.detach().cpu().clamp(0, 1).numpy() * 255).round().astype(np.uint8)
                process.stdin.write(rgb.tobytes())
            process.stdin.close()
            if process.wait() != 0:
                raise ValueError('H3 音视频编码失败')
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()


def run(profile, request):
    options = profile['options']
    initialize(options)
    import torch
    import comfy.sd as sd
    import comfy.sample as sample
    import comfy.samplers as samplers
    import comfy.utils as utils
    from comfy import model_management as memory
    from comfy.nested_tensor import NestedTensor
    paths = {key: str(Path(profile['model_path']) / relative) for key, relative in H3_COMPONENTS.items()}
    width, height = options.get('width', 864), options.get('height', 480)
    seed = int(request['seed'])
    with torch.inference_mode():
        print('H3：加载视频 VAE 和 NVFP4 文本编码器', flush=True)
        video_vae = sd.VAE(sd=utils.load_torch_file(paths['video_vae'], safe_load=True))
        video_vae.throw_exception_if_invalid()
        clip = sd.load_clip([paths['text']], clip_type=sd.CLIPType.MINIMAX)
        positive = conditioning(clip, video_vae, request, width, height)
        memory.unload_all_models()
        del clip
        print('H3：加载 NVFP4 主模型，动态 offload 采样', flush=True)
        model = sd.load_diffusion_model(paths['diffusion'])
        # H3's frame grid is 17k+5: 124 frames have 37 video tokens and
        # round(124/24*40)=207 audio tokens. The editor retains exactly 120 frames.
        latent = NestedTensor((torch.zeros((1, 24, 37, height // 16, width // 16)),
                               torch.zeros((1, 32, 2, 207))))
        noise = sample.prepare_noise(latent, seed)
        sigmas = samplers.calculate_sigmas(model.get_model_object('model_sampling'), 'simple', request['steps'])
        guider = samplers.CFGGuider(model)
        guider.inner_set_conds({'positive': positive})
        def progress(step, denoised, current, total):
            print(f'H3 采样 {step + 1}/{total}', flush=True)
        result = guider.sample(noise, latent, samplers.sampler_object('res_multistep'), sigmas,
                               callback=progress, seed=seed).to(memory.intermediate_device())
        video_latent, audio_latent = result.unbind()
        memory.unload_all_models()
        del model, guider, noise, latent, positive, result
        print('H3：解码生成音频', flush=True)
        audio_vae = sd.VAE(sd=utils.load_torch_file(paths['audio_vae'], safe_load=True))
        audio_vae.throw_exception_if_invalid()
        audio = audio_vae.decode(audio_latent).movedim(-1, 1)
        audio = audio / (torch.std(audio, dim=[1, 2], keepdim=True) * 5).clamp(min=1)
        sample_rate = audio_vae.audio_sample_rate
        memory.unload_all_models()
        del audio_vae, audio_latent
        print('H3：解码视频', flush=True)
        frames = video_vae.decode(video_latent)
        if frames.ndim == 5:
            frames = frames.reshape(-1, *frames.shape[-3:])
        if frames.shape[0] < 120:
            raise ValueError('H3 解码不足 120 帧')
        print('H3：合成五秒视频与生成音频', flush=True)
        encode_video(frames, audio, sample_rate, request['output'])
        memory.unload_all_models()
    return {'output': request['output'], 'engine': 'minimax_h3', 'frames': 120, 'fps': 24, 'generated_audio': True}
