"""HTTP and real filesystem checks for pinned assets and generator contracts."""
import contextlib
import json
import sqlite3
import subprocess
import sys
import unittest
from pathlib import Path

import test_integration
from studio.providers import generate_command
from studio import assets
from studio.harness.kernel import boot
from types import SimpleNamespace


class AssetTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = test_integration.StudioTest
        cls.server.setUpClass()
        image = cls.server.data / 'face.png'
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=purple:s=160x160', '-frames:v', '1', '-threads', '1', str(image)], check=True)
        cls.image = image.read_bytes()

    @classmethod
    def tearDownClass(cls):
        cls.server.tearDownClass()

    def request(self, *args, **kwargs):
        return self.server.request(*args, **kwargs)

    def project(self):
        return self.request('POST', '/api/projects', {'name': '角色资产测试'})[1]['project']

    def create(self, pid, **values):
        code, result = self.request('POST', f'/api/projects/{pid}/assets', values)
        self.assertEqual(code, 201, result)
        return result

    def upload(self, pid, scope='project'):
        code, result = self.request('POST', f'/api/projects/{pid}/asset-upload', self.image,
                                    {'Content-Type': 'application/octet-stream', 'X-File-Name': 'face.png', 'X-Asset-Scope': scope})
        self.assertEqual(code, 201, result)
        return result

    def test_pins_reviews_scope_and_capability_gate(self):
        p = self.project(); pid = p['id']; sid = p['scenes'][0]['id']
        image = self.upload(pid)
        other = self.project()
        route = f'/api/projects/{pid}/assets'
        biography = '# 小林\n\n修理店学徒，习惯**先观察再行动**。\n'
        char = self.create(pid, kind='character', name='小林', description='原始角色', metadata={'reference_version_ids': [image['version_id']], 'biography': biography})
        look = self.create(pid, kind='look', name='工作装', metadata={'character_version_id': char['version_id']})
        binding = {'characters': [{'version_id': char['version_id'], 'look_version_id': look['version_id']}], 'frame_version_id': image['version_id'], 'mode': 'first_frame'}
        bind_route = f'/api/projects/{pid}/scenes/{sid}/bindings'
        code, result = self.request('PUT', bind_route, {'revision': p['revision'], 'binding': binding})
        self.assertEqual(code, 200, result)
        self.assertEqual(self.request('PUT', bind_route, {'revision': p['revision'], 'binding': binding})[0], 409)
        code, result = self.request('PUT', route + '/' + char['asset_id'], {'revision': 1, 'name': '小林新版', 'description': '更新脸部参考', 'metadata': {'biography': '独立开设了修理店。'}})
        self.assertEqual(code, 200, result)
        code, detail = self.request('GET', route + '/' + char['asset_id'])
        self.assertEqual(len(detail['versions']), 2)
        self.assertEqual(detail['versions'][1]['name'], '小林')
        self.assertEqual(detail['versions'][1]['description'], '原始角色')
        self.assertEqual(detail['versions'][1]['metadata']['biography'], biography)
        self.assertEqual(detail['versions'][0]['metadata']['biography'], '独立开设了修理店。')
        self.assertEqual(self.request('PUT', route + '/' + char['asset_id'], {'revision': 1, 'name': '过期编辑'})[0], 409)
        for kind, value in [('character', 12), ('character', '长'*20001), ('location', '不应属于场景')]:
            self.assertEqual(self.request('POST', route, {'kind': kind, 'name': '无效小传', 'metadata': {'biography': value}})[0], 400)
        self.assertTrue(any(u['kind'] == 'shot' for u in detail['usages']))
        state = self.request('GET', '/api/state?project=' + pid)[1]
        self.assertEqual(state['project']['shot_bindings'][sid]['characters'][0]['version_id'], char['version_id'])
        p = state['project']; p['scenes'][0]['prompt'] = '人物走向窗边'
        self.assertEqual(self.request('PUT', f'/api/projects/{pid}', p)[0], 200)
        code, result = self.request('POST', f'/api/projects/{pid}/generate', {'scene_ids': [sid]})
        self.assertEqual(code, 400, result)
        self.assertIn('首帧能力', result['error'])
        self.assertEqual(self.request('POST', f'/api/projects/{pid}/asset-versions/{image["version_id"]}/confirm', {'revision': 1})[0], 200)
        # Another project cannot read or bind this project's assets.
        self.assertEqual(self.request('GET', f'/api/projects/{other["id"]}/asset-files/{image["version_id"]}')[0], 400)
        self.assertEqual(self.request('PUT', f'/api/projects/{other["id"]}/scenes/{other["scenes"][0]["id"]}/bindings', {'revision': other['revision'], 'binding': binding})[0], 400)
        self.assertEqual(self.request('POST', route, {'kind': 'character', 'scope': 'library', 'name': '错误公共角色', 'metadata': {'reference_version_ids': [image['version_id']]}})[0], 400)
        # Explicit text mode records the reference snapshot but sends no image.
        p = self.request('GET', '/api/state?project=' + pid)[1]['project']
        binding['mode'] = 'text'
        self.assertEqual(self.request('PUT', bind_route, {'revision': p['revision'], 'binding': binding})[0], 200)
        code, queued = self.request('POST', f'/api/projects/{pid}/generate', {'scene_ids': [sid]})
        self.assertEqual(code, 202, queued)
        state = self.server.wait_jobs(self, pid, queued['job_ids'])
        with contextlib.closing(sqlite3.connect(self.server.data / 'studio.sqlite3')) as con:
            recipe = json.loads(con.execute('SELECT snapshot FROM jobs WHERE id=?', (queued['job_ids'][0],)).fetchone()[0])
        self.assertEqual(recipe['asset_inputs']['applied'], [])
        pinned = next(v for v in recipe['asset_inputs']['versions'] if v['id'] == char['version_id'])
        self.assertEqual(pinned['name'], '小林')
        self.assertEqual(pinned['metadata']['biography'], biography)
        self.assertEqual(next(a for a in state['project']['assets'] if a['kind'] == 'video')['versions'][0]['metadata']['inputs']['binding']['mode'], 'text')
        self.assertNotIn('first_frame_path', str(state['project']['assets']))

    def test_upload_dedup_shared_scope_archive_and_agent_tools(self):
        p = self.project(); pid = p['id']
        first, second = self.upload(pid, 'library'), self.upload(pid)
        shared = self.create(pid, kind='character', name='公共角色', scope='library', metadata={'reference_version_ids': [first['version_id']]})
        other = self.project()
        self.assertEqual(self.request('GET', f'/api/projects/{other["id"]}/assets/{shared["asset_id"]}')[0], 200)
        code, file_bytes = self.request('GET', f'/api/projects/{pid}/asset-files/{first["version_id"]}')
        self.assertEqual(code, 200); self.assertTrue(file_bytes.startswith(b'\x89PNG'))
        with contextlib.closing(sqlite3.connect(self.server.data / 'studio.sqlite3')) as con:
            fids = [con.execute('SELECT file_id FROM library_versions WHERE id=?', (v['version_id'],)).fetchone()[0] for v in [first, second]]
        self.assertEqual(fids[0], fids[1])
        self.assertEqual(self.request('POST', f'/api/projects/{pid}/assets/{second["asset_id"]}/archive', {'revision': 0})[0], 409)
        self.assertEqual(self.request('POST', f'/api/projects/{pid}/assets/{second["asset_id"]}/archive', {'revision': 1})[0], 200)
        self.assertEqual(self.request('POST', f'/api/projects/{pid}/asset-upload', b'not an image', {'Content-Type': 'application/octet-stream'})[0], 400)
        _, plugins = self.request('GET', '/api/agent/plugins')
        self.assertEqual(set(next(p for p in plugins['plugins'] if p['id'] == 'asset-library')['tools']), {'list_assets', 'get_asset', 'create_asset', 'update_asset', 'bind_shot_assets'})

    def test_command_adapter_passes_actual_frame_as_argv(self):
        recipe = {'prompt': '人物', 'seed': '42', 'steps': 20, 'asset_inputs': {'first_frame_path': '/tmp/a frame.png'}}
        args = generate_command({'provider': 'command', 'generator_script': sys.executable}, recipe, Path('/tmp/out.mp4'))
        self.assertEqual(args[-2:], ['--first-frame', '/tmp/a frame.png'])


class FrameContractTest(unittest.TestCase):
    def test_review_required_actual_frame_delivery_and_safe_public_recipe(self):
        import tempfile
        import sys
        from studio import server
        previous = server.DATA
        with tempfile.TemporaryDirectory() as temp:
            try:
                server.DATA = Path(temp)
                server.initialize()
                frame = Path(temp) / 'assets' / 'frame.png'
                frame.parent.mkdir()
                subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=purple:s=160x160', '-frames:v', '1', '-threads', '1', str(frame)], check=True)
                app = SimpleNamespace(DATA=Path(temp), SETTINGS={'generator_capabilities': ['first_frame']}, APIError=server.APIError)
                with server.db() as con:
                    pid = con.execute('SELECT id FROM projects').fetchone()[0]
                    project = server.project(con, pid)
                    sid = project['scenes'][0]['id']
                    fid = assets.register_file(app, con, frame, 'image', width=160, height=160)
                    image = assets.save(app, con, pid, {'kind': 'image', 'name': '首帧'}, file_id=fid)
                    assets.bind(app, con, pid, sid, {'revision': project['revision'], 'binding': {'mode': 'first_frame', 'frame_version_id': image['version_id']}})
                    with self.assertRaisesRegex(ValueError, '先确认'):
                        assets.snapshot(app, con, pid, sid)
                    assets.confirm(app, con, pid, image['version_id'], 1)
                    inputs = assets.snapshot(app, con, pid, sid)
                    self.assertEqual(inputs['applied'], ['first_frame'])
                    self.assertEqual(inputs['first_frame_path'], str(frame))
                    # A new image revision loses confirmation, while the old binding remains valid.
                    updated = assets.save(app, con, pid, {'revision': 1, 'name': '首帧新版', 'metadata': {}}, image['asset_id'])
                    self.assertIsNone(assets.version(con, pid, updated['version_id'])['confirmed_at'])
                    self.assertEqual(assets.snapshot(app, con, pid, sid)['binding']['frame_version_id'], image['version_id'])
                adapter = Path(temp) / 'adapter.py'
                adapter.write_text('#!' + sys.executable + "\nimport sys,json\nfrom pathlib import Path\na=sys.argv\nf=Path(a[a.index('--first-frame')+1])\nassert f.read_bytes().startswith(b'\\x89PNG')\nPath(a[a.index('-o')+1]).write_text(json.dumps({'received_frame':f.name}))\n")
                adapter.chmod(0o755)
                output = Path(temp) / 'receipt.json'
                subprocess.run(generate_command({'provider': 'command', 'generator_script': str(adapter)}, {'prompt': 'test', 'seed': '42', 'steps': 20, 'asset_inputs': inputs}, output), check=True)
                self.assertEqual(json.loads(output.read_text())['received_frame'], 'frame.png')
                with server.db() as con:
                    snapshot = {'prompt': 'test', 'seed': '42', 'asset_inputs': inputs}
                    media_path = Path(temp) / 'media' / 'result.mp4'
                    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=160x120:r=24', '-t', '0.1', '-c:v', 'libx264', str(media_path)], check=True)
                    con.execute('INSERT INTO media VALUES(?,?,?,?,?,?,?,?)', ('f'*32, pid, sid, str(media_path), None, .1, 'test', '42'))
                    con.execute('INSERT INTO jobs(id,project_id,scene_id,kind,status,snapshot,path,created) VALUES(?,?,?,?,?,?,?,0)', ('f'*32, pid, sid, 'generate', 'complete', json.dumps(snapshot), str(media_path)))
                    result = assets.catalog(app, con, pid)
                    generated = next(a for a in result if a['kind'] == 'video')
                    self.assertNotIn('first_frame_path', json.dumps(generated))
                    self.assertEqual(generated['versions'][0]['metadata']['inputs']['applied'], ['first_frame'])
                # Plugin startup must happen outside an existing write transaction.
                app.db, app.project, app.state = server.db, server.project, server.state
                harness = boot(app)
                try:
                    tools = harness.execute('list_assets', {}, {'project_id': pid})
                    with server.db() as con:
                        p = server.project(con, pid)
                    p['assets'] = tools['assets']
                    refs = harness.service('references').resolve(p, [{'kind': 'asset', 'id': image['asset_id']}])
                    self.assertEqual(refs[0]['snapshot']['kind'], 'image')
                    self.assertNotIn(str(temp), json.dumps(refs))
                    character = harness.execute('create_asset', {'kind': 'character', 'name': '小林',
                        'description': '短发', 'biography': '# 小林\n\n修理店学徒。',
                        'reference_version_ids': [image['version_id']]}, {'project_id': pid})
                    updated = harness.execute('update_asset', {'asset_id': character['asset_id'], 'revision': 1,
                        'biography': '## 近况\n\n开了一家修理店。'}, {'project_id': pid})
                    detail = harness.execute('get_asset', {'asset_id': character['asset_id']}, {'project_id': pid})
                    self.assertEqual(detail['versions'][0]['metadata']['biography'], '## 近况\n\n开了一家修理店。')
                    self.assertEqual(detail['versions'][0]['metadata']['reference_version_ids'], [image['version_id']])
                    self.assertEqual(detail['description'], '短发')
                    with self.assertRaises(server.APIError):
                        harness.execute('update_asset', {'asset_id': character['asset_id'], 'revision': 1, 'name': '过期'}, {'project_id': pid})
                    with server.db() as con:
                        p = server.project(con, pid)
                        assets.attach(app, con, p)
                    refs = harness.service('references').resolve(p, [{'kind': 'asset', 'id': character['asset_id']}])
                    self.assertEqual(refs[0]['snapshot']['versions'][0]['id'], updated['version_id'])
                    self.assertIn('开了一家修理店', refs[0]['snapshot']['versions'][0]['metadata']['biography'])
                    self.assertNotIn(str(temp), json.dumps(refs))
                finally:
                    harness.close()
            finally:
                server.DATA = previous
