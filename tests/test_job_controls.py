"""Pause/resume real owned processes and prevent paused queue dispatch."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from studio import job_controls, platform_support, production, server


class GenerationControlsTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.old_data = server.DATA
        server.DATA = Path(self.temp.name)
        server.initialize()
        with server.db() as con:
            production.initialize(con)
            self.project = server.project(con, con.execute('SELECT id FROM projects LIMIT 1').fetchone()['id'])
        self.children = []

    def tearDown(self):
        for process in self.children:
            if process.poll() is None:
                platform_support.stop_tree(process.pid)
        server.DATA = self.old_data
        self.temp.cleanup()

    def enqueue(self):
        return server.enqueue(self.project['id'], [self.project['scenes'][0]['id']])[0]

    def test_local_process_suspends_resumes_and_cancel_preserves_scenes(self):
        import psutil
        identity = self.enqueue()
        with server.db() as con:
            job = dict(con.execute('SELECT * FROM jobs WHERE id=?',(identity,)).fetchone())
        process = platform_support.spawn([sys.executable,'-c','import time;time.sleep(60)',job['path']])
        self.children.append(process)
        with server.db() as con:
            con.execute("UPDATE jobs SET status='running',pid=?,started=? WHERE id=?",(process.pid,time.time(),identity))
            con.execute('''INSERT INTO local_runs(id,model_id,kind,operation,status,pid,request_path,result_path,job_id,created)
                VALUES(?,?,?,?,?,?,?,?,?,?)''',('pause-test','test','video','infer','running',process.pid,job['path'],job['path']+'.json',identity,time.time()-1000))
        job_controls.set_paused(server,self.project['id'],True)
        self.assertTrue(job_controls.paused(server,self.project['id']))
        self.assertEqual(psutil.Process(process.pid).status(),psutil.STATUS_STOPPED)
        with server.db() as con:
            con.execute('UPDATE generation_controls SET updated=updated-120 WHERE project_id=?',(self.project['id'],))
        job_controls.set_paused(server,self.project['id'],False)
        self.assertNotEqual(psutil.Process(process.pid).status(),psutil.STATUS_STOPPED)
        with server.db() as con:
            self.assertGreaterEqual(con.execute("SELECT paused_seconds FROM local_runs WHERE id='pause-test'").fetchone()['paused_seconds'],120)
        job_controls.set_paused(server,self.project['id'],True)
        self.assertEqual(job_controls.cancel(server,self.project['id']),1)
        process.wait(timeout=5)
        with server.db() as con:
            self.assertEqual(con.execute('SELECT status FROM jobs WHERE id=?',(identity,)).fetchone()['status'],'cancelled')
            self.assertEqual(len(server.project(con,self.project['id'])['scenes']),len(self.project['scenes']))

    def test_paused_project_never_dispatches_until_explicit_resume(self):
        identity = self.enqueue()
        job_controls.set_paused(server,self.project['id'],True)
        stop = threading.Event()
        wake = threading.Event()
        idle = threading.Event()
        called = threading.Event()
        original_wait = wake.wait
        def waiting(timeout):
            idle.set()
            return original_wait(timeout)
        wake.wait = waiting
        def run(job):
            with server.db() as con:
                con.execute("UPDATE jobs SET status='complete' WHERE id=?",(job['id'],))
            called.set()
            stop.set()
        with patch.object(server,'STOP',stop),patch.object(server,'WAKE',wake),patch.object(server,'HARNESS',SimpleNamespace(services={}),create=True),patch.object(server,'run_job',side_effect=run),patch.object(server.usage,'begin_job'),patch.object(server.usage,'finish_job'):
            thread = threading.Thread(target=server.worker,daemon=True)
            thread.start()
            try:
                self.assertTrue(idle.wait(3))
                self.assertFalse(called.is_set())
                with server.db() as con:
                    self.assertEqual(con.execute('SELECT status FROM jobs WHERE id=?',(identity,)).fetchone()['status'],'queued')
                job_controls.set_paused(server,self.project['id'],False)
                self.assertTrue(called.wait(3))
            finally:
                stop.set();wake.set();thread.join(3)

    def test_remote_cancel_preserves_task_id_and_checkpoint_does_not_resubmit(self):
        identity = self.enqueue()
        with server.db() as con:
            con.execute("INSERT INTO video_api_tasks(job_id,task_id,phase,created) VALUES(?,?,?,?)",(identity,'original-task','in_progress',time.time()))
            con.execute("UPDATE jobs SET status='running' WHERE id=?",(identity,))
            job = dict(con.execute('SELECT * FROM jobs WHERE id=?',(identity,)).fetchone())
        job_controls.cancel(server,self.project['id'])
        with self.assertRaises(job_controls.Cancelled):
            job_controls.wait(server,job)
        with server.db() as con:
            self.assertEqual(con.execute('SELECT task_id FROM video_api_tasks WHERE job_id=?',(identity,)).fetchone()['task_id'],'original-task')
            self.assertEqual(con.execute('SELECT status FROM jobs WHERE id=?',(identity,)).fetchone()['status'],'cancelled')

    def test_platform_success_with_extra_duration_is_registered_without_resubmission(self):
        identity = self.enqueue()
        with server.db() as con:
            job = dict(con.execute('SELECT * FROM jobs WHERE id=?',(identity,)).fetchone())
            recipe = json.loads(job['snapshot'])
            recipe['remote_video'] = {'duration_seconds':5}
            con.execute("UPDATE jobs SET status='running',snapshot=? WHERE id=?",(json.dumps(recipe),identity))
            job['snapshot'] = json.dumps(recipe)
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','color=c=red:s=160x96:r=24','-t','5.184','-c:v','libx264',job['path']],check=True)
        with patch.object(server.video_api,'generate') as generate:
            server.run_job(job)
            generate.assert_not_called()
        with server.db() as con:
            self.assertEqual(con.execute('SELECT status FROM jobs WHERE id=?',(identity,)).fetchone()['status'],'complete')
            self.assertGreater(con.execute('SELECT duration FROM media WHERE id=?',(identity,)).fetchone()['duration'],5.12)
