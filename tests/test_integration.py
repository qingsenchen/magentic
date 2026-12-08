"""Real HTTP, SQLite and FFmpeg integration; no GPU/model downloads."""
import http.client
import contextlib
import json
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class StudioTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix='story-studio-test-')
        cls.data = Path(cls.temp.name)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            cls.port = sock.getsockname()[1]
        cls.log = (cls.data / 'server.log').open('wb')
        cls.proc = subprocess.Popen([sys.executable, '-m', 'studio.server', '--provider', 'demo',
                                     '--data-dir', str(cls.data), '--port', str(cls.port)],
                                    cwd=ROOT, stdout=cls.log, stderr=cls.log)
        for _ in range(100):
            try:
                if cls.request('GET', '/api/health')[0] == 200:
                    break
            except OSError:
                time.sleep(.1)
        else:
            raise RuntimeError('server did not start')

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        cls.proc.wait(timeout=10)
        cls.log.close()
        cls.temp.cleanup()

    @classmethod
    def request(cls, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', cls.port, timeout=60)
        request_headers = headers or {}
        if isinstance(body, dict):
            body = json.dumps(body).encode()
            request_headers = {'Content-Type': 'application/json', **request_headers}
        conn.request(method, path, body, request_headers)
        response = conn.getresponse()
        data = response.read()
        content = response.getheader('Content-Type', '')
        result = json.loads(data) if 'application/json' in content else data
        status = response.status
        conn.close()
        return status, result

    def new_project(self, name='测试项目'):
        code, data = self.request('POST', '/api/projects', {'name': name})
        self.assertEqual(code, 201, data)
        return data['project']

    def save(self, p, expected=200):
        code, data = self.request('PUT', '/api/projects/' + p['id'], p)
        self.assertEqual(code, expected, data)
        return data.get('project')

    def wait_jobs(self, identity, ids):
        for _ in range(200):
            code, data = self.request('GET', '/api/state?project=' + identity)
            self.assertEqual(code, 200)
            selected = [j for j in data['jobs'] if j['id'] in ids]
            if len(selected) == len(ids) and all(j['status'] in ('complete', 'failed') for j in selected):
                for job in selected:
                    self.assertEqual(job['status'], 'complete', job.get('error'))
                return data
            time.sleep(.15)
        self.fail('jobs did not finish')

    def test_01_generation_trim_mute_export(self):
        p = self.new_project()
        s = p['scenes'][0]
        s.update(prompt='中文提示词，包含 $() `literal` "引号"', seed='42')
        p = self.save(p)
        code, data = self.request('POST', f'/api/projects/{p["id"]}/generate', {'scene_ids': [s['id']]})
        self.assertEqual(code, 202, data)
        ready = self.wait_jobs(p['id'], data['job_ids'])
        p = ready['project']
        self.assertEqual(p['scenes'][0]['media']['seed'], '42')
        # Duplicate enqueue is deduplicated while queued/running (covered by DB unique index).
        s = p['scenes'][0]
        s.update(trim_start=1, trim_end=3, muted=True)
        second = dict(s, id='second-clip', trim_start=0, trim_end=1)
        # Media belongs to original scene: cannot spoof reference in another scene.
        bad = dict(p, scenes=[s, second])
        self.save(bad, 400)
        p = self.save(p)
        code, data = self.request('POST', f'/api/projects/{p["id"]}/export', {})
        self.assertEqual(code, 202, data)
        exported = self.wait_jobs(p['id'], data['job_ids'])
        export = next(j for j in exported['jobs'] if j['id'] == data['job_ids'][0])
        code, video = self.request('GET', '/media/' + export['media_id'])
        self.assertEqual(code, 200)
        output = self.data / 'export-check.mp4'
        output.write_bytes(video)
        info = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_streams', '-show_format', '-of', 'json', str(output)]))
        self.assertAlmostEqual(float(info['format']['duration']), 2, delta=.1)
        self.assertTrue(any(s['codec_type'] == 'audio' for s in info['streams']))
        subprocess.run(['ffmpeg', '-v', 'error', '-i', str(output), '-f', 'null', '-'], check=True)
        code, part = self.request('GET', '/media/' + export['media_id'], headers={'Range': 'bytes=0-99'})
        self.assertEqual(code, 206)
        self.assertEqual(part, video[:100])
        self.assertEqual(self.request('GET', '/media/' + export['media_id'], headers={'Range': 'bytes=999999999-'})[0], 416)

    def test_02_upload_video_without_audio_and_export(self):
        raw = self.data / 'silent.mp4'
        subprocess.run(['ffmpeg', '-n', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x120:r=24',
                        '-t', '1.5', '-c:v', 'libx264', str(raw)], check=True)
        p = self.new_project('素材导入')
        code, data = self.request('POST', f'/api/projects/{p["id"]}/upload', raw.read_bytes(),
                                  {'Content-Type': 'application/octet-stream', 'X-Project-Revision': str(p['revision']),
                                   'X-File-Name': 'silent.mp4'})
        self.assertEqual(code, 201, data)
        p = data['project']
        imported = p['scenes'][-1]
        self.assertEqual(imported['media']['prompt'], '__import__')
        p['scenes'] = [imported]
        p = self.save(p)
        code, result = self.request('POST', f'/api/projects/{p["id"]}/export', {})
        self.assertEqual(code, 202, result)
        data = self.wait_jobs(p['id'], result['job_ids'])
        job = next(j for j in data['jobs'] if j['id'] == result['job_ids'][0])
        with contextlib.closing(__import__('sqlite3').connect(self.data / 'studio.sqlite3')) as con:
            path = con.execute('SELECT path FROM media WHERE id=?', (job['media_id'],)).fetchone()[0]
        info = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_streams', '-of', 'json', path]))
        self.assertTrue(any(s['codec_type'] == 'audio' for s in info['streams']))
        self.assertAlmostEqual(float(next(s for s in info['streams'] if s['codec_type'] == 'video')['duration']), 1.5, delta=.05)

    def test_03_revision_validation_and_same_origin(self):
        p = self.new_project()
        self.save(p)
        self.save(p, 409)
        self.assertEqual(self.request('POST', '/api/projects', {'name': 'attack'}, {'Origin': 'http://other.example'})[0], 403)
        self.assertEqual(self.request('GET', '/api/health', headers={'Host': 'other.example'})[0], 403)
        p = self.new_project()
        p['scenes'][0].update(trim_start=3, trim_end=1)
        self.save(p, 400)
        p['scenes'][0].update(trim_start=0, trim_end=5, seed='18446744073709551616')
        self.save(p, 400)

    def test_05_multiple_clip_order_audio_and_mute(self):
        from studio.render import inspect, render_clips
        import array
        red, blue = self.data / 'red.mp4', self.data / 'blue.mp4'
        for path, color in ((red, 'red'), (blue, 'blue')):
            subprocess.run(['ffmpeg', '-n', '-v', 'error', '-f', 'lavfi', '-i', f'color=c={color}:s=160x120:r=24',
                            '-f', 'lavfi', '-i', 'sine=frequency=600:sample_rate=48000', '-t', '2',
                            '-c:v', 'libx264', '-c:a', 'aac', str(path)], check=True)
        work = self.data / 'render-work'
        work.mkdir()
        output = self.data / 'two-clips.mp4'
        with (self.data / 'render.log').open('w') as log:
            render_clips([dict(path=str(red), trim_start=.5, trim_end=1.5, muted=True),
                          dict(path=str(blue), trim_start=0, trim_end=1.5, muted=False)], output, work, log)
        self.assertAlmostEqual(float(inspect(output)['format']['duration']), 2.5, delta=.1)
        for timestamp, dominant in ((.5, 0), (1.5, 2)):
            frame = subprocess.check_output(['ffmpeg', '-v', 'error', '-ss', str(timestamp), '-i', str(output),
                                             '-vf', 'crop=100:100:300:180,scale=1:1', '-frames:v', '1',
                                             '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
            self.assertEqual(max(range(3), key=lambda i: frame[i]), dominant)
        for timestamp, muted in ((.25, True), (1.5, False)):
            samples = array.array('h', subprocess.check_output(['ffmpeg', '-v', 'error', '-ss', str(timestamp),
                                   '-i', str(output), '-t', '0.2', '-f', 's16le', '-ac', '1', '-']))
            amplitude = max(abs(n) for n in samples)
            self.assertLess(amplitude, 20) if muted else self.assertGreater(amplitude, 500)

    def test_06_model_provider_configuration_and_agent_bindings(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        import threading
        import sqlite3
        seen = []
        secret = 'test-private-key-no-reflection'
        class Mock(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass
            def reply(self, value, code=200):
                self.send_response(code)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps(value).encode())
            def do_GET(self):
                seen.append((self.path, self.headers.get('Authorization')))
                self.reply({'data': [{'id': 'mock/chat'}, {'id': 'mock/reasoner'}]})
            def do_POST(self):
                value = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                seen.append((self.path, self.headers.get('Authorization')))
                if value['model'] == 'broken':
                    return self.reply({'error': secret}, 401)
                self.reply({'choices': [{'message': {'role': 'assistant', 'content': 'OK'}}]})
        mock = ThreadingHTTPServer(('127.0.0.1', 0), Mock)
        threading.Thread(target=mock.serve_forever, daemon=True).start()
        try:
            url = f'http://127.0.0.1:{mock.server_port}/v1'
            payload = dict(name='本地供应商', preset='custom', base_url=url, api_key=secret,
                           models=[dict(alias='chat', model_name='mock/chat', max_output_tokens=4096)])
            code, data = self.request('POST', '/api/model-providers', payload)
            self.assertEqual(code, 200, data)
            provider = data['providers'][-1]
            identity = provider['id']
            self.assertTrue(provider['has_api_key'])
            self.assertNotIn(secret, json.dumps(data))
            with contextlib.closing(sqlite3.connect(self.data / 'studio.sqlite3')) as con:
                row = con.execute('SELECT config,key_ref FROM model_providers WHERE id=?', (identity,)).fetchone()
                self.assertNotIn(secret, row[0])
                key_file = self.data / 'credentials' / row[1]
            self.assertEqual(key_file.stat().st_mode & 0o777, 0o600)
            self.assertEqual(key_file.parent.stat().st_mode & 0o777, 0o700)
            self.assertEqual(key_file.read_text(), secret)
            code, result = self.request('POST', f'/api/model-providers/{identity}/models', {})
            self.assertEqual(code, 200, result)
            self.assertEqual(result['models'], ['mock/chat', 'mock/reasoner'])
            code, result = self.request('POST', f'/api/model-providers/{identity}/test', {'model_alias': 'chat'})
            self.assertEqual(code, 200, result)
            self.assertTrue(result['ok'])
            self.assertTrue(all(key == 'Bearer ' + secret for _, key in seen))
            choice = dict(provider_id=identity, model_alias='chat')
            self.assertEqual(data['settings']['default'], choice, 'first provider should be ready for chat without a separate binding step')
            code, bound = self.request('PUT', '/api/agent-models', {'default': choice, 'roles': {'planner': choice}})
            self.assertEqual(code, 200, bound)
            self.assertEqual(bound['settings']['roles']['planner'], choice)
            # Leaving the key blank retains it; editing URL requires explicit replacement or removal.
            update = dict(provider, api_key='', name='改名')
            code, result = self.request('PUT', f'/api/model-providers/{identity}', update)
            self.assertEqual(code, 200, result)
            provider = next(p for p in result['providers'] if p['id'] == identity)
            self.assertTrue(provider['has_api_key'])
            code, result = self.request('PUT', f'/api/model-providers/{identity}', dict(provider, base_url=url+'/other'))
            self.assertEqual(code, 400, result)
            update = dict(provider, models=[dict(alias='chat', model_name='broken')])
            code, result = self.request('PUT', f'/api/model-providers/{identity}', update)
            self.assertEqual(code, 200, result)
            provider = next(p for p in result['providers'] if p['id'] == identity)
            code, result = self.request('POST', f'/api/model-providers/{identity}/test', {'model_alias': 'chat'})
            self.assertEqual(code, 400, result)
            self.assertNotIn(secret, json.dumps(result))
            self.assertIn('401', result['error'])
            # Disable provider clears references; clear key removes private credential file.
            code, result = self.request('PUT', f'/api/model-providers/{identity}', dict(provider, enabled=False, clear_api_key=True))
            self.assertEqual(code, 200, result)
            self.assertIsNone(result['settings']['default'])
            self.assertIsNone(result['settings']['roles']['planner'])
            self.assertFalse(key_file.exists())
            code, result = self.request('DELETE', f'/api/model-providers/{identity}', {})
            self.assertEqual(code, 200, result)
            self.assertFalse(any(p['id'] == identity for p in result['providers']))
        finally:
            mock.shutdown()
            mock.server_close()

    def test_07_agent_tool_loop_persistence_scope_and_errors(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        import threading
        import re
        p = self.new_project('AI 工作区')
        other = self.new_project('其他项目')
        calls = []
        class Mock(BaseHTTPRequestHandler):
            def log_message(self,*args):
                pass
            def do_POST(self):
                body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                calls.append(body)
                history=body['messages']
                tool_messages=[m for m in history if m['role']=='tool']
                context=next(m for m in reversed(history) if m['role']=='system' and '当前项目与选中分镜' in m['content'])
                initial=json.loads(context['content'].split('：',1)[1])['project']
                if not tool_messages:
                    name='add_scene'
                    args={'title':'AI 新分镜','prompt':'海浪轻轻拍打礁石，固定镜头。','revision':initial['revision']}
                elif len(tool_messages)==1:
                    latest=json.loads(tool_messages[-1]['content'])['result']
                    name='update_scene'
                    # Attempt to target another project must fail.
                    args={'scene_id':other['scenes'][0]['id'],'title':'不应被改写','revision':latest['revision']}
                elif len(tool_messages)==2:
                    name='get_project';args={}
                elif len(tool_messages)==3:
                    latest=json.loads(tool_messages[-1]['content'])['result']
                    name='update_scene';args={'scene_id':latest['scenes'][-1]['id'],'muted':True,'trim_start':1,'trim_end':4,'revision':latest['revision']}
                elif len(tool_messages)==4:
                    latest=json.loads(tool_messages[-1]['content'])['result']
                    name='preview_scene';args={'scene_id':latest['scenes'][-1]['id']}
                elif len(tool_messages)==5:
                    name='generate_scenes';args={'scene_ids':[json.loads(tool_messages[3]['content'])['result']['scenes'][-1]['id']],
                                                 'revision':json.loads(tool_messages[3]['content'])['result']['revision']}
                else:
                    self.send_response(200);self.end_headers()
                    self.wfile.write(json.dumps({'choices':[{'finish_reason':'stop','message':{'content':'已新增分镜、裁切并静音，生成已排队。'}}]},ensure_ascii=False).encode());return
                tool={'id':'call-'+str(len(tool_messages)),'type':'function','function':{'name':name,'arguments':json.dumps(args)}}
                self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers()
                self.wfile.write(json.dumps({'choices':[{'finish_reason':'tool_calls','message':{'role':'assistant','content':None,'tool_calls':[tool]}}]}).encode())
        mock=ThreadingHTTPServer(('127.0.0.1',0),Mock)
        threading.Thread(target=mock.serve_forever,daemon=True).start()
        try:
            code,data=self.request('POST','/api/model-providers',dict(name='Agent mock',preset='custom',base_url=f'http://127.0.0.1:{mock.server_port}/v1',models=[dict(alias='agent',model_name='mock-chat')]))
            self.assertEqual(code,200,data)
            provider=data['providers'][-1]
            self.request('PUT','/api/agent-models',{'default':dict(provider_id=provider['id'],model_alias='agent'),'roles':{}})
            code,data=self.request('POST',f'/api/projects/{p["id"]}/chat',{'message':'添加一个海浪镜头，裁成三秒并静音，再生成。','role':'editor','revision':p['revision'],'selected_scene':None})
            self.assertEqual(code,202,data)
            for _ in range(200):
                code,chat=self.request('GET',f'/api/projects/{p["id"]}/chat')
                run=chat['runs'][-1]
                if run['status']!='running':break
                time.sleep(.05)
            self.assertEqual(run['status'],'complete',run.get('error'))
            results=[e['content'] for e in run['events'] if e['kind']=='tool_result']
            self.assertEqual(len(results),6)
            self.assertFalse(results[1]['ok'])
            self.assertTrue(results[-1]['ok'])
            self.assertEqual(results[-1]['result']['status'],'awaiting_confirmation')
            _, review = self.request('GET', f'/api/projects/{p["id"]}/production')
            card = review['approvals'][0]
            _, current = self.request('GET', '/api/state?project='+p['id'])
            code, decision = self.request('POST', f'/api/projects/{p["id"]}/approvals/{card["id"]}',
                                          {'decision':'approve','revision':current['project']['revision']})
            self.assertEqual(code,200,decision)
            self.wait_jobs(p['id'],decision['result']['job_ids'])
            code,state=self.request('GET','/api/state?project='+p['id'])
            self.assertEqual(len(state['project']['scenes']),2)
            self.assertTrue(state['project']['scenes'][-1]['muted'])
            code,state=self.request('GET','/api/state?project='+other['id'])
            self.assertEqual(state['project']['scenes'][0]['title'],'新分镜')
            self.assertTrue(all('tools' in call for call in calls))
            self.assertEqual(len(calls),6)
            code,plugins=self.request('GET','/api/agent/plugins')
            self.assertEqual(code,200)
            self.assertIn('shot-candidates', {p['id'] for p in plugins['plugins']})
            self.assertIn('image-workspace', {p['id'] for p in plugins['plugins']})
            self.assertEqual(len(plugins['plugins']),12)
        finally:
            mock.shutdown();mock.server_close()

    def test_04_provider_does_not_use_shell(self):
        from studio.providers import generate_command
        path = self.data / 'adapter.sh'
        path.write_text('#!/bin/sh\nexit 0\n')
        path.chmod(0o755)
        prompt = 'literal $(echo do-not-run) `test`'
        command = generate_command({'provider': 'command', 'generator_script': str(path)},
                                   {'prompt': prompt, 'seed': '0', 'steps': 20}, self.data / 'out.mp4')
        self.assertEqual(command[2], prompt)
        with self.assertRaises(RuntimeError):
            generate_command({'provider': 'command', 'generator_script': ''}, {}, 'out.mp4')


if __name__ == '__main__':
    unittest.main()
