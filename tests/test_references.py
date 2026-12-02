"""Reference isolation, persistence and end-to-end model/tool context."""
import json
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import test_integration
from studio.references import ReferenceRegistry, ReferenceType, user_content, workspace_registry


class ReferenceRegistryTest(unittest.TestCase):
    def setUp(self):
        self.project = dict(id='project', name='Story', revision=3, scenes=[dict(
            id='scene', title='Shot', prompt='sunlight', seed='', steps=20,
            trim_start=0, trim_end=5, muted=False, media_id=None)], audio_clips=[])
        self.registry = workspace_registry()

    def test_resolve_deduplicate_and_reject_untrusted_context(self):
        refs = self.registry.resolve(self.project, [dict(kind='scene', id='scene')]*2)
        self.assertEqual(len(refs), 1)
        self.assertEqual(refs[0]['snapshot']['prompt'], 'sunlight')
        for bad in ([dict(kind='scene', id='other')], [dict(kind='unknown', id='scene')],
                    [dict(kind='project', id='other')], [dict(kind='scene', id='scene', snapshot={})],
                    [dict(kind='scene', id=[])], [dict(kind='scene', id='scene')]*13):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.registry.resolve(self.project, bad)

    def test_extension_whitelist_disposal_and_history(self):
        self.project['titles'] = [dict(id='caption', title='字幕', text='你好', path='/private')]
        dispose = self.registry.register('caption', ReferenceType('titles', ('title', 'text')))
        refs = self.registry.resolve(self.project, [dict(kind='caption', id='caption')])
        self.assertNotIn('path', refs[0]['snapshot'])
        with self.assertRaises(ValueError):
            self.registry.register('caption', ReferenceType('titles', ('text',)))
        content = user_content(dict(user_text='修改它', references_json=json.dumps(refs)))
        self.assertIn('caption', content)
        self.assertEqual(user_content(dict(user_text='普通消息')), '普通消息')
        dispose()
        with self.assertRaises(ValueError):
            self.registry.resolve(self.project, [dict(kind='caption', id='caption')])


class ReferenceHTTPTest(unittest.TestCase):
    # Reuse transport/server lifecycle without inheriting unrelated test methods.
    @classmethod
    def setUpClass(cls):
        cls.server = test_integration.StudioTest
        cls.server.setUpClass()

    @classmethod
    def tearDownClass(cls):
        cls.server.tearDownClass()

    def test_referenced_dialogue_reaches_llm_and_updates_only_target(self):
        request = self.server.request
        _, state = request('POST', '/api/projects', {'name':'引用测试'})
        p = state['project']
        p['audio_clips'] = [dict(id='target', title='重复名称', text='你好', voice_id=None,
            language='ZH', start=0, trim_start=0, trim_end=3, volume=1, muted=False, asset_id=None),
            dict(id='untouched', title='重复名称', text='保持原样', voice_id=None,
            language='ZH', start=0, trim_start=0, trim_end=3, volume=1, muted=False, asset_id=None)]
        _, state = request('PUT', '/api/projects/'+p['id'], p)
        p = state['project']
        calls = []

        class Model(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                calls.append(body)
                tools = [m for m in body['messages'] if m['role']=='tool']
                if tools:
                    message = dict(role='assistant', content='已调整引用对白的音量。')
                else:
                    user = next(m['content'] for m in body['messages'] if m['role']=='user')
                    refs = json.loads(user.split('：\n', 1)[1])
                    context = next(m['content'] for m in body['messages'] if m['role']=='system' and m['content'].startswith('当前项目与选中分镜'))
                    revision = json.loads(context.split('：',1)[1])['project']['revision']
                    message = dict(role='assistant', content=None, tool_calls=[dict(
                        id='adjust', type='function', function=dict(name='update_dialogue',
                        arguments=json.dumps(dict(clip_id=refs[0]['id'], revision=revision, volume=.5))))])
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps(dict(choices=[dict(finish_reason='stop' if tools else 'tool_calls', message=message)])).encode())

        model = ThreadingHTTPServer(('127.0.0.1',0), Model)
        threading.Thread(target=model.serve_forever, daemon=True).start()
        try:
            _, cfg = request('POST','/api/model-providers',dict(name='Reference mock',preset='custom',
                base_url=f'http://127.0.0.1:{model.server_port}/v1',models=[dict(alias='agent',model_name='mock')]))
            request('PUT','/api/agent-models',dict(default=dict(provider_id=cfg['providers'][-1]['id'],model_alias='agent'),roles={}))
            payload = dict(message='把这个对白音量改为一半', role='editor', revision=p['revision'],
                           references=[dict(kind='dialogue',id='target')])
            for bad in ([dict(kind='dialogue',id='foreign')], [dict(kind='dialogue',id='target',title='伪造')]):
                code, _ = request('POST',f'/api/projects/{p["id"]}/chat',dict(payload,references=bad))
                self.assertEqual(code,400)
            code, _ = request('POST',f'/api/projects/{p["id"]}/chat',payload)
            self.assertEqual(code,202)
            for _ in range(100):
                _, history = request('GET',f'/api/projects/{p["id"]}/chat')
                run = history['runs'][-1]
                if run['status']!='running': break
                time.sleep(.05)
            self.assertEqual(run['status'],'complete',run.get('error'))
            self.assertEqual(run['references'][0]['id'],'target')
            self.assertEqual(run['references'][0]['snapshot']['text'],'你好')
            _, state = request('GET','/api/state?project='+p['id'])
            self.assertEqual([c['volume'] for c in state['project']['audio_clips']], [.5,1])
            # A later turn includes persisted references with the previous user message.
            next_payload=dict(payload,revision=state['project']['revision'],references=[])
            request('POST',f'/api/projects/{p["id"]}/chat',next_payload)
            for _ in range(100):
                _, history=request('GET',f'/api/projects/{p["id"]}/chat')
                if history['runs'][-1]['status']!='running':break
                time.sleep(.05)
            users=[m['content'] for m in calls[-1]['messages'] if m['role']=='user']
            self.assertIn('"id": "target"',users[0])
        finally:
            model.shutdown()
            model.server_close()
