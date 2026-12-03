"""Stable resources and executable entry points in source and frozen installs."""
import os
from pathlib import Path
import sys


def helper_command(name):
    if name not in ('demo', 'render', 'speech_worker'):
        raise ValueError('Unknown bundled helper')
    if getattr(sys, 'frozen', False):
        return [sys.executable, '--helper', name]
    return [sys.executable, str(Path(__file__).with_name(name + '.py'))]


def configure_media():
    """Prefer the operator override, then the packaged FFmpeg pair, then PATH."""
    directory = os.environ.get('SHAPEMOVE_FFMPEG_DIR')
    bundled = Path(getattr(sys, '_MEIPASS', Path(__file__).parent.parent)) / 'bin'
    if not directory and bundled.is_dir():
        directory = str(bundled)
    if directory:
        os.environ['PATH'] = str(Path(directory).resolve()) + os.pathsep + os.environ.get('PATH', '')


def default_desktop_data():
    if sys.platform == 'win32':
        base = Path(os.environ.get('LOCALAPPDATA', Path.home() / 'AppData/Local'))
    elif sys.platform == 'darwin':
        base = Path.home() / 'Library/Application Support'
    else:
        base = Path(os.environ.get('XDG_DATA_HOME', Path.home() / '.local/share'))
    return base / 'ShapeMove'
