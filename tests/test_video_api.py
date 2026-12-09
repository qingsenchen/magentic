"""Real HTTP/FFmpeg tests for async H3, including ambiguous submits and restart."""
import contextlib
import json
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from studio import model_config, video_api, usage, api_models


class MoarkVideoTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.media_dir = tempfile.TemporaryDirectory(prefix='magentic-moark-media-')
        path = Path(cls.media_dir.name) / 'six-seconds.mp4'
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x96:r=24',
                        '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000', '-t', '6.184',
                        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', str(path)], check=True)
        cls.video = path.read_bytes()

    @classmethod
    def tearDownClass(cls):
        cls.media_dir.cleanup()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='magentic-moark-test-')
        self.data = Path(self.temp.name)
        (self.data / 'jobs').mkdir()
        (self.data / 'media').mkdir()
        @contextlib.contextmanager
        def db():
            con = sqlite3.connect(self.data / 'studio.sqlite3', timeout=10)
            con.row_factory = sqlite3.Row
            try:
                with con:
                    yield con
            finally:
                con.close()
        self.app = SimpleNamespace(DATA=self.data, db=db, STOP=threading.Event(), WAKE=threading.Event(), APIError=ValueError)
        with db() as con:
            con.executescript('''CREATE TABLE jobs(id TEXT PRIMARY KEY, started REAL,status TEXT,
                project_id TEXT DEFAULT 'project',scene_id TEXT DEFAULT 'scene',error TEXT,finished REAL);
                CREATE TABLE chat_runs(status TEXT);
                CREATE TABLE local_bindings(kind TEXT PRIMARY KEY, model_id TEXT);''')
            model_config.initialize(con)
            video_api.initialize(con)
            usage.initialize(con)
        test = self
        self.posts = 0
        self.mode = 'success'
        self.download_auth = None
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_): pass
            def json(self, value):
                body = json.dumps(value).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def do_POST(self):
                test.posts += 1
                test.assertEqual(self.path, '/v1/async/videos/generations')
                test.assertEqual(self.headers.get('Authorization'), 'Bearer test-private-key')
                test.assertEqual(self.headers.get('X-Failover-Enabled'), 'true')
                payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                test.assertEqual(payload, dict(model='MiniMax-H3', prompt='Synthetic test only', duration_seconds=6,
                                               num_steps=20, task='t2va', aspect_ratio='16:9', seed=0))
                if test.mode == 'lost-response':
                    self.close_connection = True
                    return
                # Real Moark responses use a different host for urls.get.
                self.json({'task_id': 'remote-1', 'urls': {'get': 'https://moark.com/api/v1/task/remote-1'}})
            def do_GET(self):
                if self.path == '/video.mp4':
                    test.download_auth = self.headers.get('Authorization')
                    self.send_response(200)
                    self.send_header('Content-Length', str(len(test.video)))
                    self.end_headers()
                    self.wfile.write(test.video)
                    return
                test.assertEqual(self.headers.get('Authorization'), 'Bearer test-private-key')
                if test.mode == 'pause':
                    test.app.STOP.set()
                    self.json({'status': 'in_progress'})
                elif test.mode == 'failure':
                    self.json({'status': 'failure', 'error': 'test-private-key https://secret.example/signed?token=private'})
                else:
                    self.json({'status': 'success', 'price': '0.12', 'currency': 'CNY',
                               'output': {'file_url': test.base.removesuffix('/v1') + '/video.mp4'}})
        self.http = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.base = 'http://127.0.0.1:' + str(self.http.server_port) + '/v1'
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.api_base = patch.object(video_api, 'API_BASE', self.base)
        self.api_base.start()
        video_api.save(self.app, dict(enabled=True, api_key='test-private-key', updated=None, duration_seconds=6))
        with db() as con:
            self.profile = video_api.snapshot(con)
        self.recipe = dict(prompt='Synthetic test only', seed='0', steps=20, remote_video=self.profile)
        self.job = dict(id='test-job', path=str(self.data / 'media/test-job.mp4'))
        with db() as con:
            con.execute("INSERT INTO jobs(id,started,status) VALUES('test-job',NULL,'running')")

    def tearDown(self):
        self.api_base.stop()
        self.http.shutdown()
        self.http.server_close()
        self.thread.join()
        self.temp.cleanup()

    def test_generated_audio_download_and_restart_do_not_resubmit(self):
        self.mode = 'pause'
        with self.assertRaises(video_api.Paused):
            video_api.generate(self.app, self.job, self.recipe)
        self.assertEqual(self.posts, 1)
        self.app.STOP.clear()
        self.mode = 'success'
        video_api.generate(self.app, self.job, self.recipe)
        self.assertEqual(self.posts, 1)
        self.assertIsNone(self.download_auth, 'API key must not be sent to result storage')
        info = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_format', '-show_streams',
                                                  '-of', 'json', self.job['path']]))
        self.assertGreater(float(info['format']['duration']), 6.12, 'Preserve the provider duration without trimming')
        self.assertEqual({s['codec_name'] for s in info['streams']}, {'h264', 'aac'})
        with self.app.db() as con:
            row = con.execute('SELECT price,currency FROM video_api_tasks WHERE job_id=?', (self.job['id'],)).fetchone()
            self.assertEqual(tuple(row), (.12, 'CNY'))

    def test_unknown_submit_is_never_automatically_retried(self):
        self.mode = 'lost-response'
        with self.assertRaisesRegex(ValueError, '连接失败|超时'):
            video_api.generate(self.app, self.job, self.recipe)
        with self.assertRaisesRegex(ValueError, '提交状态不明'):
            video_api.generate(self.app, self.job, self.recipe)
        self.assertEqual(self.posts, 1)

    def test_resume_reuses_known_task_without_new_generation(self):
        with self.app.db() as con:
            con.execute("UPDATE jobs SET status='failed' WHERE id='test-job'")
            con.execute('INSERT INTO video_api_tasks(job_id,task_id,query_url,phase,created) VALUES(?,?,?,?,?)',
                        ('test-job','remote-1',self.base+'/task/remote-1','in_progress',time.time()-2000))
        record = usage.begin(self.data,source='api',kind='video',provider_name='Moark',job_id='test-job')
        usage.finish(self.data,record,'failed')
        video_api.resume(self.app,'test-job')
        self.assertTrue(self.app.WAKE.is_set())
        video_api.generate(self.app,self.job,self.recipe)
        self.assertEqual(self.posts,0)
        with self.app.db() as con:
            self.assertEqual(con.execute('SELECT COUNT(*) FROM inference_usage').fetchone()[0],1)
            self.assertEqual(con.execute('SELECT status FROM inference_usage').fetchone()[0],'running')

    def test_remote_error_body_and_credentials_are_not_logged(self):
        self.mode = 'failure'
        with self.assertRaises(ValueError) as error:
            video_api.generate(self.app, self.job, self.recipe)
        log = (self.data / 'jobs/test-job.log').read_text()
        self.assertNotIn('test-private-key', str(error.exception) + log)
        self.assertNotIn('secret.example', str(error.exception) + log)

    def test_private_credentials_survive_text_provider_cleanup(self):
        with self.app.db() as con:
            value = video_api.public(con)
            model_config.cleanup_keys(con, self.data)
        self.assertTrue(value['has_api_key'])
        self.assertNotIn('key_ref', value)
        self.assertNotIn('test-private-key', json.dumps(value) + json.dumps(self.recipe))
        secret = self.data / 'credentials' / self.profile['key_ref']
        self.assertEqual(secret.stat().st_mode & 0o777, 0o600)
        self.assertEqual(secret.read_text(), 'test-private-key')

    def test_shared_provider_connection_uses_its_address_and_key(self):
        with self.app.db() as con:
            api_models.initialize(con)
            provider=model_config.save(con,self.data,dict(name='Shared Moark',preset='moark',
                base_url=self.base,api_key='test-private-key'))
            identity=api_models.identity(provider,'moark-h3')
            con.execute('INSERT INTO api_model_options VALUES(?,?,?)',
                        (provider,'moark-h3',json.dumps(dict(duration_seconds=6,aspect_ratio='16:9'))))
            profile=api_models.video(con,identity)['remote']
        video_api.generate(self.app,self.job,dict(self.recipe,remote_video=profile))
        self.assertEqual(self.posts,1)
        self.assertTrue(Path(self.job['path']).is_file())
        self.assertIsNone(self.download_auth)

    def test_authentication_is_never_forwarded_to_other_query_origins(self):
        self.assertEqual(video_api._query_url(self.base, 'remote-1', 'https://other.example/v1/task/remote-1'),
                         self.base + '/task/remote-1')
