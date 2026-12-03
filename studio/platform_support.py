"""OS boundaries shared by the service and isolated model workers.

File locks use only the standard library, so an existing model environment does
not need ShapeMove's desktop dependencies. Process inspection imports psutil
only in the supervising application, never inside model inference.
"""
import os
from pathlib import Path
import signal
import subprocess
import sys
import threading


class FileLock:
    def __init__(self, path, *, blocking=True):
        self.path = Path(path)
        self.blocking = blocking
        self.file = None

    def acquire(self):
        self.file = self.path.open('a+b')
        try:
            if os.name == 'nt':
                import msvcrt
                self.file.seek(0, os.SEEK_END)
                if self.file.tell() == 0:
                    self.file.write(b'\0')
                    self.file.flush()
                self.file.seek(0)
                # LK_LOCK retries for only ten seconds. Poll explicitly because
                # a GPU job can hold this lock for considerably longer.
                while True:
                    try:
                        msvcrt.locking(self.file.fileno(), msvcrt.LK_NBLCK, 1)
                        break
                    except OSError:
                        if not self.blocking:
                            raise
                        import time
                        time.sleep(.2)
            else:
                import fcntl
                flags = fcntl.LOCK_EX | (0 if self.blocking else fcntl.LOCK_NB)
                fcntl.flock(self.file, flags)
        except BaseException:
            self.file.close()
            self.file = None
            raise
        return self

    def release(self):
        if self.file:
            # Closing the file releases its OS lock, including on process exit.
            self.file.close()
            self.file = None

    __enter__ = acquire

    def __exit__(self, *_):
        self.release()


def matching_process(pid, required_args):
    """Verify exact argv before recovering or terminating a persisted process.

    A private, per-task request/output path acts as the identity token. Never
    terminate by PID alone: the OS may have reused it after a restart.
    """
    import psutil
    try:
        candidates = [psutil.Process(pid)] if pid else psutil.process_iter()
    except psutil.NoSuchProcess:
        return None
    for process in candidates:
        try:
            if process.status() != psutil.STATUS_ZOMBIE and all(
                str(argument) in process.cmdline() for argument in required_args
            ):
                return process.pid
        except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
            pass
    return None


def stop_tree(pid):
    """Stop a verified managed process and its children on every desktop OS."""
    import psutil
    try:
        parent = psutil.Process(pid)
        children = parent.children(recursive=True)
        if os.name != 'nt':
            # Every managed process starts a new session. A group kill also
            # catches children created while the process tree was inspected.
            try:
                os.killpg(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        else:
            parent.kill()
        for child in children:
            try:
                child.kill()
            except psutil.NoSuchProcess:
                pass
        psutil.wait_procs([parent, *children], timeout=5)
    except psutil.NoSuchProcess:
        pass


_children = set()
_mutex = threading.Lock()
_stopping = False


def spawn(args, **kwargs):
    """Register service-owned children so desktop shutdown can stop them."""
    if os.name == 'nt':
        kwargs.setdefault('creationflags', subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW)
    else:
        kwargs.setdefault('start_new_session', True)
    with _mutex:
        if _stopping:
            raise RuntimeError('Workspace is shutting down')
        process = subprocess.Popen(args, **kwargs)
        _children.add(process)
    def reap():
        process.wait()
        with _mutex:
            _children.discard(process)
    threading.Thread(target=reap, daemon=True).start()
    return process


def stop_children():
    global _stopping
    with _mutex:
        # Atomic with spawn: a task cannot slip past the shutdown snapshot.
        _stopping = True
        children = list(_children)
    for process in children:
        if process.poll() is None:
            stop_tree(process.pid)


def external_environment():
    """Do not inject PyInstaller's shared libraries into a model Python venv."""
    env = dict(os.environ, PYTHONUNBUFFERED='1', PYTHONUTF8='1')
    if getattr(sys, 'frozen', False):
        for name in ('LD_LIBRARY_PATH', 'LIBPATH'):
            original = env.pop(name + '_ORIG', None)
            env.pop(name, None)
            if original:
                env[name] = original
        bundle = str(getattr(sys, '_MEIPASS', ''))
        env['PATH'] = os.pathsep.join(p for p in env.get('PATH', '').split(os.pathsep) if not bundle or not p.startswith(bundle))
        # Preserve an explicitly provided FFmpeg directory for external workers.
        if env.get('SHAPEMOVE_FFMPEG_DIR'):
            env['PATH'] = env['SHAPEMOVE_FFMPEG_DIR'] + os.pathsep + env['PATH']
    return env
