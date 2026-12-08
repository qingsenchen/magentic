"""Real desktop backend contract, also run against the frozen release executable."""
import http.cookiejar
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parent.parent


class DesktopServiceTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='magentic 桌面 ')
        self.data = Path(self.temp.name)
        self.process = None
        self.start()

    def tearDown(self):
        self.stop()
        self.temp.cleanup()

    def start(self):
        executable = os.environ.get('MAGENTIC_BACKEND')
        args = [executable] if executable else [sys.executable, '-m', 'studio.entrypoint']
        self.log = open(self.data / 'backend-test.log', 'ab')
        self.process = subprocess.Popen(args + ['--desktop', '--port', '0', '--data-dir', str(self.data), '--provider', 'demo',
                                               '--public-origin', 'https://workspace.example'],
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=self.log, cwd=ROOT,
                                        env={**os.environ, 'PYTHONUTF8': '1'})
        line = self.process.stdout.readline()
        self.assertTrue(line, (self.data / 'backend-test.log').read_text(errors='replace'))
        self.ready = json.loads(line)
        self.assertEqual(self.ready['protocol'], 1)
        self.base = 'http://127.0.0.1:' + str(self.ready['port'])
        self.cookie = 'magentic_desktop=' + self.ready['session']

    def stop(self):
        if self.process:
            self.process.stdin.close()
            try:
                self.process.wait(timeout=15)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
                self.fail('Desktop service did not stop on parent EOF')
            self.process.stdout.close()
            self.log.close()
            self.process = None

    def request(self, path, body=None, method=None, headers=None):
        payload = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(self.base + path, data=payload, method=method,
                                         headers={'Cookie': self.cookie, 'Content-Type': 'application/json', **(headers or {})})
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            with error:
                return error.code, error.read()

    def state(self):
        return json.loads(self.request('/api/state')[1])

    def test_auth_preferences_and_restart(self):
        with self.assertRaises(urllib.error.HTTPError) as error:
            urllib.request.urlopen(self.base + '/api/state')
        self.assertEqual(error.exception.code, 401)
        error.exception.close()
        self.assertEqual(self.request('/api/state')[0], 200)
        self.assertEqual(self.request('/api/state', headers={'Host': 'workspace.example'})[0], 200)
        self.assertEqual(self.request('/api/projects', {'name': 'attack'}, headers={'Origin': 'http://evil.example'})[0], 403)
        self.assertEqual(self.request('/api/projects', {'name': 'proxy origin'}, headers={'Origin': 'https://workspace.example'})[0], 201)
        values = {'magentic.locale': 'en', 'magentic-workspaces-v2': '{"version":2}', 'omni-project-tabs': '["' + 'a'*32 + '"]', 'omni-image-chat': '{"visible":true,"width":340}'}
        self.assertEqual(self.request('/api/desktop/preferences', values, 'PUT')[0], 200)
        self.assertEqual(self.request('/api/desktop/preferences', {'api_key': 'never-store'}, 'PUT')[0], 400)
        self.assertIn(b'window.StudioDesktopPreferences=', self.request('/desktop-preferences.js')[1])
        old_cookie = self.cookie
        self.stop()
        self.start()
        self.assertEqual(json.loads((self.data / 'desktop-preferences.json').read_text()), values)
        self.assertNotEqual(self.cookie, old_cookie)
        self.assertEqual(self.request('/api/state', headers={'Cookie': old_cookie})[0], 401)

    def test_external_model_environment_and_parent_exit_cleanup(self):
        # A synthetic llama.cpp module exercises the real external interpreter
        # and source workers carried in the frozen bundle; no model downloads.
        self.stop()
        fixture = self.data / 'fixture'
        fixture.mkdir()
        (fixture / 'llama_cpp.py').write_text(
            'import time\nclass Llama:\n'
            ' def __init__(self, **kwargs): pass\n'
            ' def close(self): pass\n'
            ' def create_chat_completion(self, **kwargs): time.sleep(60)\n', encoding='utf-8')
        weights = fixture / 'test.gguf'
        weights.write_bytes(b'synthetic test boundary')
        (self.data / 'local-models.json').write_text(json.dumps({'version': 1, 'models': [{
            'id': 'fixture', 'engine': 'llama_cpp', 'python': sys.executable,
            'repo_path': str(fixture), 'model_path': str(weights)
        }]}), encoding='utf-8')
        self.start()
        self.assertEqual(self.request('/api/local-models/bind', {'kind': 'text', 'model_id': 'fixture'})[0], 200)
        project = self.state()['project']
        code, raw = self.request(f'/api/projects/{project["id"]}/chat', {
            'revision': project['revision'], 'message': 'Synthetic shutdown test', 'role': 'planner'
        })
        self.assertEqual(code, 202, raw)
        import psutil
        worker = None
        for _ in range(100):
            for child in psutil.Process(self.process.pid).children(recursive=True):
                if any('local_worker.py' in arg for arg in child.cmdline()):
                    worker = child
            if worker:
                break
            time.sleep(.05)
        self.assertIsNotNone(worker, 'External model worker never started')
        self.assertTrue(json.loads(self.request('/api/desktop/status')[1])['busy'])
        self.stop()
        self.assertFalse(worker.is_running(), 'Desktop left an inference worker running')

    def test_frozen_generation_and_export_helpers(self):
        project = self.state()['project']
        pid = project['id']
        code, raw = self.request(f'/api/projects/{pid}/generate', {'revision': project['revision'], 'scene_ids': [project['scenes'][0]['id']]})
        self.assertEqual(code, 202, raw)
        ids = json.loads(raw)['job_ids']
        self.wait_jobs(ids)
        project = self.state()['project']
        # Export only the generated shot. Other demo story shots have no media.
        project['timeline_order'] = [project['scenes'][0]['id']]
        code, raw = self.request(f'/api/projects/{pid}', project, 'PUT')
        self.assertEqual(code, 200, raw)
        code, raw = self.request(f'/api/projects/{pid}/export', {})
        self.assertEqual(code, 202, raw)
        export = json.loads(raw)
        identity = export.get('job_id') or export.get('job_ids', [None])[0]
        self.assertTrue(identity, export)
        self.wait_jobs([identity])
        code, video = self.request('/media/' + identity)
        self.assertEqual(code, 200)
        self.assertGreater(len(video), 1000)

    def wait_jobs(self, identities):
        for _ in range(300):
            jobs = [j for j in self.state()['jobs'] if j['id'] in identities]
            if len(jobs) == len(identities) and all(j['status'] not in ('running', 'queued') for j in jobs):
                self.assertTrue(all(j['status'] == 'complete' for j in jobs), jobs)
                return
            time.sleep(.1)
        self.fail('Job timeout')
