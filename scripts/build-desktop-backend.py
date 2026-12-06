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
parser.add_argument('--require-ffmpeg', action='store_true', help='Require redistributable ffmpeg/ffprobe in MAGENTIC_FFMPEG_DIR')
args = parser.parse_args()
media = Path(os.environ.get('MAGENTIC_FFMPEG_DIR') or root / 'packaging/ffmpeg')
media_versions = {}
for name in ('ffmpeg', 'ffprobe'):
    binary = media / (name + ('.exe' if sys.platform == 'win32' else ''))
    if not binary.is_file():
        if args.require_ffmpeg:
            parser.error('Provide a reviewed FFmpeg pair via MAGENTIC_FFMPEG_DIR')
        continue
    try:
        result = subprocess.run([str(binary), '-version'], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired) as error:
        parser.error(f'Cannot run {binary}: {error}')
    if result.returncode:
        parser.error(f'Cannot run {binary}; check its architecture and shared libraries:\n{result.stderr.strip()}')
    media_versions[name] = result.stdout
if args.require_ffmpeg:
    # Probe encoding as well: a runnable binary may still lack libx264/AAC.
    result = subprocess.run([str(media / ('ffmpeg.exe' if sys.platform == 'win32' else 'ffmpeg')),
                             '-v', 'error', '-f', 'lavfi', '-i', 'color=s=16x16:r=1',
                             '-f', 'lavfi', '-i', 'anullsrc', '-t', '1',
                             '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
                             '-f', 'null', '-'], capture_output=True, text=True, timeout=30)
    if result.returncode:
        parser.error(f'FFmpeg must support libx264 and AAC:\n{result.stderr.strip()}')
subprocess.run([sys.executable, '-m', 'PyInstaller', '--noconfirm', '--clean',
                '--workpath', str(root / 'packaging/build'), '--distpath', str(root / 'packaging/dist'),
                str(root / 'packaging/backend.spec')], check=True, cwd=root)
source = root / 'packaging/dist/magentic-backend'
target = root / 'desktop/src-tauri/resources/backend'
if target.exists():
    shutil.rmtree(target)
# PyInstaller uses relative symlinks for Python.framework and shared libraries
# on macOS. Preserve the signed bundle layout rather than duplicating targets.
shutil.copytree(source, target, symlinks=True)
# Keep build provenance next to the executable. FFmpeg can carry GPL components
# (including libx264); this manifest is evidence, not a relicensing statement.
manifest = {'python': sys.version, 'platform': sys.platform, 'packages': {
    name: importlib.metadata.version(name) for name in ('magentic', 'psutil', 'pyinstaller')},
    'media': {}, 'source_media': media_versions}
for name in ('ffmpeg', 'ffprobe'):
    binary = target / '_internal/bin' / (name + ('.exe' if sys.platform == 'win32' else ''))
    if binary.is_file():
        # macOS validates the newly copied executable and all nested dylibs on
        # first launch; this can take longer than probing an installed binary.
        result = subprocess.run([str(binary), '-version'], capture_output=True, text=True, check=True, timeout=120)
        manifest['media'][name] = result.stdout
(target / 'build-manifest.json').write_text(json.dumps(manifest, indent=2), encoding='utf-8')
shutil.copy2(root / 'LICENSE', target / 'magentic-LICENSE.txt')
(target / 'THIRD-PARTY.txt').write_text(
    'magentic: MIT; see magentic-LICENSE.txt.\n'
    'Python: PSF License (https://docs.python.org/3/license.html).\n'
    'psutil: BSD-3-Clause (https://github.com/giampaolo/psutil/blob/master/LICENSE).\n'
    'PyInstaller: GPL-2.0 with bootloader exception (https://pyinstaller.org/en/stable/license.html).\n'
    'FFmpeg/ffprobe: see build-manifest.json for inclusion and actual configuration.\n'
    'FFmpeg licenses/source: https://ffmpeg.org/legal.html and https://ffmpeg.org/download.html.\n'
    'Distributors must review the full dependency licenses and supply corresponding\n'
    'source where required. The application MIT license does not cover FFmpeg,\n'
    'system WebViews, model weights, or other third-party components.\n', encoding='utf-8')
print('Staged backend:', target)
