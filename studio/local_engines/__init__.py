"""Direct inference engines, imported only inside an isolated worker process.

Only fixed engine IDs are accepted from the operator's manifest. No HTTP server,
arbitrary import name, remote model code or shell command is accepted here.
"""
ENGINES = {
    'minimax_h3': {'kind': 'video', 'module': 'minimax_h3', 'packages': ['torch', 'comfy', 'comfy_kitchen', 'comfy_aimdo', 'safetensors', 'numpy', 'PIL'], 'format': 'minimax_h3', 'capabilities': ['text_to_video', 'first_frame', 'generated_audio']},
    'llama_cpp': {'kind': 'text', 'module': 'text', 'packages': ['llama_cpp'], 'format': 'gguf', 'capabilities': ['text', 'tools']},
    'diffusers_image': {'kind': 'image', 'module': 'image', 'packages': ['torch', 'diffusers', 'transformers', 'accelerate', 'PIL'], 'format': 'diffusers', 'capabilities': ['text_to_image']},
    'wan_video': {'kind': 'video', 'module': 'video', 'packages': ['torch', 'diffusers', 'transformers', 'accelerate', 'PIL', 'imageio', 'imageio_ffmpeg'], 'format': 'diffusers', 'capabilities': ['text_to_video']},
    'wan_i2v': {'kind': 'video', 'module': 'video', 'packages': ['torch', 'diffusers', 'transformers', 'accelerate', 'PIL', 'imageio', 'imageio_ffmpeg'], 'format': 'diffusers', 'capabilities': ['first_frame']},
    'indextts25': {'kind': 'speech', 'module': 'speech', 'packages': ['torch', 'indextts'], 'format': 'indextts', 'capabilities': ['reference_voice']},
}

# Component paths within model_path; the existing FP4 deployment already uses
# this layout. No workflow or node registry is needed to locate weights.
H3_COMPONENTS = {
    'diffusion': 'diffusion_models/MiniMax_H3_FL2VA_pruned_nvfp4.safetensors',
    'text': 'text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
    'video_vae': 'vae/minimax_h3_video_vae_fp16.safetensors',
    'audio_vae': 'vae/minimax_h3_audio_vae_fp32.safetensors',
}
