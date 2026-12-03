"""Import IndexTTS 2.5 directly, without launching its web service."""
import os
import sys
from pathlib import Path


def run(profile, request):
    repo = profile.get('repo_path')
    if repo:
        sys.path.insert(0, repo)
        os.chdir(repo)
    from indextts.infer_v2_5 import IndexTTS2
    model = IndexTTS2(cfg_path=str(Path(profile['model_path']) / 'config.yaml'), model_dir=profile['model_path'],
                      use_bf16=profile['options'].get('dtype', 'bfloat16') == 'bfloat16')
    model.infer(spk_audio_prompt=request['voice_path'], text=request['text'], lang=request.get('language', 'ZH'),
                output_path=request['output'], verbose=True)
    return {'output': request['output']}
