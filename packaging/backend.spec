# Build from a minimal environment: never collect torch/CUDA/model weights.
import os
import sys
from pathlib import Path
from PyInstaller.utils.hooks import collect_submodules

root = Path(SPECPATH).parent
hidden = collect_submodules('studio.plugins') + collect_submodules('studio.harness')
hidden += ['studio.demo', 'studio.render', 'studio.speech_worker']
# External inference Python executes these source files directly. Include only
# the small adapter modules, independent of the backend's frozen interpreter.
data = [(str(root / 'studio/static'), 'studio/static')]
for file in (root / 'studio').rglob('*.py'):
    data.append((str(file), str(file.parent.relative_to(root))))
media = Path(os.environ.get('SHAPEMOVE_FFMPEG_DIR', root / 'packaging/ffmpeg'))
binaries = []
for name in ('ffmpeg', 'ffprobe'):
    executable = media / (name + ('.exe' if sys.platform == 'win32' else ''))
    if executable.is_file():
        binaries.append((str(executable), 'bin'))

a = Analysis([str(root / 'studio/entrypoint.py')], pathex=[str(root)],
             binaries=binaries, datas=data, hiddenimports=hidden,
             excludes=['torch', 'numpy', 'PIL', 'transformers', 'diffusers', 'comfy'],
             noarchive=False)
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name='shapemove-backend',
          console=True, strip=False, upx=False)
coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=False, name='shapemove-backend')
