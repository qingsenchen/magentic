"""Real generation keeps takes; adoption and export use the explicit selection."""
import json
import contextlib
import sqlite3
import unittest

import test_integration


class CandidateTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = test_integration.StudioTest
        cls.server.setUpClass()

    @classmethod
    def tearDownClass(cls):
        cls.server.tearDownClass()

    def request(self, *args, **kwargs):
        return self.server.request(*args, **kwargs)

    def test_repeat_generation_adoption_scope_revision_and_export(self):
        request = self.server.request
        code, data = request('POST', '/api/projects', {'name': '选片测试'})
        self.assertEqual(code, 201)
        project = data['project']
        identity = project['id']
        shot = project['scenes'][0]
        shot.update(prompt='狐狸从树林走来', seed='101')
        code, data = request('PUT', f'/api/projects/{identity}', project)
        self.assertEqual(code, 200)

        def generate():
            code, result = request('POST', f'/api/projects/{identity}/generate', {'scene_ids': [shot['id']]})
            self.assertEqual(code, 202, result)
            return self.server.wait_jobs(self, identity, result['job_ids'])['project']

        project = generate()
        first = project['scenes'][0]['media_id']
        shot = project['scenes'][0]
        shot.update(prompt='新描述只用于下一次生成', seed='202', trim_start=1, trim_end=3)
        code, data = request('PUT', f'/api/projects/{identity}', project)
        self.assertEqual(code, 200, data)
        project = generate()
        shot = project['scenes'][0]
        self.assertEqual(shot['media_id'], first)
        self.assertEqual((shot['trim_start'], shot['trim_end']), (1, 3))
        self.assertEqual(len(shot['candidates']), 2)
        second = shot['candidates'][1]
        self.assertEqual(second['version'], 2)
        self.assertEqual(second['seed'], '202')
        self.assertEqual(second['steps'], 20)
        self.assertEqual(shot['candidates'][0]['prompt'], '狐狸从树林走来')
        self.assertNotIn('path', second)
        route = f'/api/projects/{identity}/scenes/{shot["id"]}/adopt'
        body = dict(media_id=second['id'], revision=project['revision'])
        self.assertEqual(request('POST', route, dict(body, revision=body['revision'] - 1))[0], 409)
        self.assertEqual(request('POST', route, dict(body, media_id='unknown'))[0], 400)
        code, data = request('POST', route, body)
        self.assertEqual(code, 200, data)
        project = data['project']
        self.assertEqual(project['scenes'][0]['media_id'], second['id'])
        # Try the older take with a different recipe. Export must use that take.
        code, data = request('POST', route, dict(media_id=first, revision=project['revision']))
        self.assertEqual(code, 200, data)
        self.assertEqual(data['project']['scenes'][0]['prompt'], '新描述只用于下一次生成')
        self.assertEqual(data['project']['scenes'][0]['trim_start'], 1)
        code, result = request('POST', f'/api/projects/{identity}/export', {})
        self.assertEqual(code, 202, result)
        self.server.wait_jobs(self, identity, result['job_ids'])
        with contextlib.closing(sqlite3.connect(self.server.data / 'studio.sqlite3')) as con:
            snapshot = json.loads(con.execute('SELECT snapshot FROM jobs WHERE id=?', (result['job_ids'][0],)).fetchone()[0])
            self.assertTrue(snapshot['video'][0]['path'].endswith(first + '.mp4'))
        _, other = request('POST', '/api/projects', {'name': '另一个项目'})
        other = other['project']
        route = f'/api/projects/{other["id"]}/scenes/{other["scenes"][0]["id"]}/adopt'
        self.assertEqual(request('POST', route, dict(media_id=first, revision=other['revision']))[0], 400)
        _, plugins = request('GET', '/api/agent/plugins')
        candidate_plugin = next(p for p in plugins['plugins'] if p['id'] == 'shot-candidates')
        self.assertEqual(set(candidate_plugin['tools']), {'list_scene_candidates', 'adopt_scene_candidate'})
