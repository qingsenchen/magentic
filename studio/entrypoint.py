"""Single frozen executable with explicit internal helper subcommands."""
import multiprocessing
import os
import runpy
import sys


def main():
    multiprocessing.freeze_support()
    from studio.runtime_paths import configure_media
    configure_media()
    if getattr(sys, 'frozen', False) and os.name == 'nt':
        # Do not let PyInstaller's DLL directory leak into external model venvs.
        import ctypes
        ctypes.windll.kernel32.SetDllDirectoryW(None)
    if len(sys.argv) >= 3 and sys.argv[1] == '--helper':
        helper = sys.argv[2]
        if helper not in ('demo', 'render', 'speech_worker'):
            raise SystemExit('Unknown helper')
        sys.argv = [helper, *sys.argv[3:]]
        runpy.run_module('studio.' + helper, run_name='__main__')
    else:
        from studio.server import main as serve
        serve()


if __name__ == '__main__':
    main()
