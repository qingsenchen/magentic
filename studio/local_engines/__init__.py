"""Direct inference engines, imported only inside an isolated worker process.

Only fixed engine IDs are accepted from the operator's manifest. No HTTP server,
arbitrary import name, remote model code or shell command is accepted here.
"""
ENGINES = {
    'llama_cpp': {'kind': 'text', 'module': 'text', 'packages': ['llama_cpp'], 'format': 'gguf', 'capabilities': ['text', 'tools']},
    'diffusers_image': {'kind': 'image', 'module': 'image', 'packages': ['torch', 'diffusers', 'transformers', 'accelerate', 'PIL'], 'format': 'diffusers', 'capabilities': ['text_to_image']},
    'wan_video': {'kind': 'video', 'module': 'video', 'packages': ['torch', 'diffusers', 'transformers', 'accelerate', 'PIL', 'imageio', 'imageio_ffmpeg'], 'format': 'diffusers', 'capabilities': ['text_to_video']},
    'wan_i2v': {'kind': 'video', 'module': 'video', 'packages': ['torch', 'diffusers', 'transformers', 'accelerate', 'PIL', 'imageio', 'imageio_ffmpeg'], 'format': 'diffusers', 'capabilities': ['first_frame']},
    'indextts25': {'kind': 'speech', 'module': 'speech', 'packages': ['torch', 'indextts'], 'format': 'indextts', 'capabilities': ['reference_voice']},
}
