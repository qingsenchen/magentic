"""Pause dispatch and owned local processes; never pretend to pause a remote provider."""
import json
import threading
import time
import re

from . import platform_support

LOCK = threading.RLock()


class Cancelled(Exception):
    pass


def initialize(con):
    con.execute('CREATE TABLE IF NOT EXISTS generation_controls(project_id TEXT PRIMARY KEY,paused INTEGER NOT NULL DEFAULT 0,updated REAL NOT NULL)')


def paused(app, project_id):
    with app.db() as con:
        row = con.execute('SELECT paused FROM generation_controls WHERE project_id=?', (project_id,)).fetchone()
        return bool(row and row['paused'])


def verified_pid(app, con, job):
    if not job['pid'] or json.loads(job['snapshot']).get('remote_video'):
        return None
    run = con.execute('SELECT request_path FROM local_runs WHERE job_id=? ORDER BY created DESC LIMIT 1', (job['id'],)).fetchone()
    return platform_support.matching_process(job['pid'], [run['request_path'] if run else job['path']])


def signal_process(pid, suspend):
    import psutil
    try:
        parent = psutil.Process(pid)
        if suspend:
            parent.suspend()
        children = parent.children(recursive=True)
        for child in children:
            try:
                child.suspend() if suspend else child.resume()
            except psutil.NoSuchProcess:
                pass
        if not suspend:
            parent.resume()
    except psutil.NoSuchProcess:
        pass


def set_paused(app, identity, value):
    with LOCK, app.db() as con:
        app.project(con, identity)
        prior = con.execute('SELECT paused,updated FROM generation_controls WHERE project_id=?',(identity,)).fetchone()
        if prior and bool(prior['paused']) == value:
            return
        now = time.time()
        jobs = con.execute("SELECT * FROM jobs WHERE project_id=? AND kind='generate' AND status='running'", (identity,)).fetchall()
        changed = []
        try:
            for job in jobs:
                pid = verified_pid(app, con, job)
                if pid:
                    signal_process(pid, value)
                    changed.append(pid)
            if prior and prior['paused'] and not value:
                con.execute('''UPDATE local_runs SET paused_seconds=paused_seconds+max(0,?-max(created,?))
                    WHERE job_id IN (SELECT id FROM jobs WHERE project_id=? AND kind='generate') AND status IN ('starting','running')''',(now,prior['updated'],identity))
            con.execute('INSERT INTO generation_controls VALUES(?,?,?) ON CONFLICT(project_id) DO UPDATE SET paused=excluded.paused,updated=excluded.updated', (identity, int(value), now))
        except Exception:
            for pid in changed:
                signal_process(pid, not value)
            raise
    app.WAKE.set()


def started(app, job):
    """Close the race between pausing the queue and recording a new child PID."""
    with LOCK, app.db() as con:
        current = con.execute('SELECT * FROM jobs WHERE id=?', (job['id'],)).fetchone()
        pid = verified_pid(app, con, current)
        if current['status'] == 'cancelled':
            if pid:
                platform_support.stop_tree(pid)
            raise Cancelled()
        row = con.execute('SELECT paused FROM generation_controls WHERE project_id=?', (job['project_id'],)).fetchone()
        if row and row['paused'] and pid:
            signal_process(pid, True)


def wait(app, job):
    """Return paused wall time so it does not consume generation timeouts."""
    start = time.monotonic()
    while True:
        with app.db() as con:
            current = con.execute('SELECT status FROM jobs WHERE id=?', (job['id'],)).fetchone()
            if not current or current['status'] == 'cancelled':
                raise Cancelled()
            row = con.execute('SELECT paused FROM generation_controls WHERE project_id=?', (job['project_id'],)).fetchone()
        if not row or not row['paused']:
            return time.monotonic() - start
        if app.STOP.wait(.2):
            return time.monotonic() - start


def cancel(app, identity):
    with LOCK, app.db() as con:
        app.project(con, identity)
        jobs = con.execute("""SELECT j.* FROM jobs j LEFT JOIN video_api_tasks t ON t.job_id=j.id
            WHERE j.project_id=? AND j.kind='generate' AND (j.status IN ('queued','running')
            OR (j.status='failed' AND t.task_id IS NOT NULL AND t.phase IN ('waiting','in_progress','success')))""", (identity,)).fetchall()
        processes = [pid for job in jobs if (pid := verified_pid(app, con, job))]
        for job in jobs:
            con.execute("UPDATE jobs SET status='cancelled',finished=?,error='用户取消生成' WHERE id=?", (time.time(),job['id']))
        con.execute("UPDATE productions SET status='cancelled',updated=? WHERE project_id=? AND status IN ('generating','review')", (time.time(),identity))
        con.execute("UPDATE approvals SET status='rejected',decided=? WHERE project_id=? AND status='pending' AND (kind='plan' OR (kind='tool' AND json_extract(payload,'$.tool')='generate_scenes'))", (time.time(),identity))
        con.execute('DELETE FROM generation_controls WHERE project_id=?', (identity,))
    for pid in processes:
        platform_support.stop_tree(pid)
    app.WAKE.set()
    return len(jobs)


def dispatch(handler, app, method, path):
    match = re.fullmatch(r'/api/projects/([a-f0-9]{32})/generation/(pause|resume|cancel)', path)
    if method != 'POST' or not match:
        return False
    identity, action = match.groups()
    if action == 'cancel':
        cancel(app, identity)
    else:
        set_paused(app, identity, action == 'pause')
    handler.json_response(app.state(identity))
    return True
