#!/usr/bin/env python3
"""Build the onedir backend, then stage resources for native Tauri packaging."""
import argparse
import importlib.metadata
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

root = Path(__file__).resolve().parent.parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--require-ffmpeg', action='store_true', help='Require redistributable ffmpeg/ffprobe in SHAPEMOVE_FFMPEG_DIR')
args = parser.parse_args()
if args.require_ffmpeg:
    media = Path(os.environ.get('SHAPEMOVE_FFMPEG_DIR', root / 'packaging/ffmpeg'))
    for name in ('ffmpeg', 'ffprobe'):
        if not (media / (name + ('.exe' if sys.platform == 'win32' else ''))).is_file():
            parser.error('Provide a reviewed FFmpeg pair via SHAPEMOVE_FFMPEG_DIR')
subprocess.run([sys.executable, '-m', 'PyInstaller', '--noconfirm', '--clean',
                '--workpath', str(root / 'packaging/build'), '--distpath', str(root / 'packaging/dist'),
                str(root / 'packaging/backend.spec')], check=True, cwd=root)
source = root / 'packaging/dist/shapemove-backend'
target = root / 'desktop/src-tauri/resources/backend'
if target.exists():
    shutil.rmtree(target)
shutil.copytree(source, target)
# Keep build provenance next to the executable. FFmpeg can carry GPL components
# (including libx264); this manifest is evidence, not a relicensing statement.
manifest = {'python': sys.version, 'platform': sys.platform, 'packages': {
    name: importlib.metadata.version(name) for name in ('shapemove', 'psutil', 'pyinstaller')},
    'media': {}}
for name in ('ffmpeg', 'ffprobe'):
    binary = target / '_internal/bin' / (name + ('.exe' if sys.platform == 'win32' else ''))
    if binary.is_file():
        result = subprocess.run([str(binary), '-version'], capture_output=True, text=True, check=True)
        manifest['media'][name] = result.stdout
(target / 'build-manifest.json').write_text(json.dumps(manifest, indent=2), encoding='utf-8')
shutil.copy2(root / 'LICENSE', target / 'ShapeMove-LICENSE.txt')
(target / 'THIRD-PARTY.txt').write_text(
    'ShapeMove: MIT; see ShapeMove-LICENSE.txt.\n'
    'Python: PSF License (https://docs.python.org/3/license.html).\n'
    'psutil: BSD-3-Clause (https://github.com/giampaolo/psutil/blob/master/LICENSE).\n'
    'PyInstaller: GPL-2.0 with bootloader exception (https://pyinstaller.org/en/stable/license.html).\n'
    'FFmpeg/ffprobe: see build-manifest.json for inclusion and actual configuration.\n'
    'FFmpeg licenses/source: https://ffmpeg.org/legal.html and https://ffmpeg.org/download.html.\n'
    'Distributors must review the full dependency licenses and supply corresponding\n'
    'source where required. The application MIT license does not cover FFmpeg,\n'
    'system WebViews, model weights, or other third-party components.\n', encoding='utf-8')
print('Staged backend:', target)
