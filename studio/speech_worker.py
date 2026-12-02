"""Isolated IndexTTS 2.5 process: releases model memory on exit."""
import argparse
import subprocess
import sys
from pathlib import Path

p = argparse.ArgumentParser()
p.add_argument('--provider', choices=['indextts2.5', 'demo'], default='indextts2.5')
p.add_argument('--repo', required=True)
p.add_argument('--models', required=True)
p.add_argument('--text', required=True)
p.add_argument('--voice', required=True)
p.add_argument('--language', default='ZH')
p.add_argument('-o', '--output', required=True)
a = p.parse_args()
if Path(a.output).exists():
    raise SystemExit('输出已存在')
if a.provider == 'demo':
    duration = min(8, max(1, len(a.text) * .15))
    subprocess.run(['ffmpeg', '-n', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000', '-t', str(duration), a.output], check=True)
else:
    import os
    sys.path.insert(0, str(Path(a.repo).resolve()))
    os.chdir(a.repo)
    from indextts.infer_v2_5 import IndexTTS2
    model = IndexTTS2(cfg_path=str(Path(a.models) / 'config.yaml'), model_dir=a.models, use_bf16=True)
    model.infer(spk_audio_prompt=a.voice, text=a.text, lang=a.language, output_path=a.output, verbose=True)
