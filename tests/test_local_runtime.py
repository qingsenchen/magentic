"""Managed subprocess IPC and recovery using explicit synthetic engine fixtures.

Fixtures implement the inference-library boundary; no HTTP server, model weight
or GPU is used. They exercise real worker imports, process groups, file locking,
queue materialization and agent tool execution rather than mocking Popen.
"""
import contextlib
import json
import os
from pathlib import Path
import signal
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest

import test_integration
from studio import local_runtime


class ManifestTest(unittest.TestCase):
    def test_wan_mps_short_clip_options_and_duration(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'models.json'
            profile = dict(id='wan-mac', engine='wan_video', python=sys.executable, model_path='/models/wan',
                           options=dict(device='mps', dtype='bfloat16', offload=True, num_frames=17,
                                        max_sequence_length=128, text_encoder_quantization='int8'))
            path.write_text(json.dumps({'version': 1, 'models': [profile]}))
            model = local_runtime.load_manifest(path)['wan-mac']
            self.assertEqual(local_runtime.video_duration(model), 1)
            self.assertEqual(local_runtime.video_duration(dict(model, options={})), 5)
            for options in [dict(num_frames=True), dict(num_frames=18), dict(num_frames=1),
                            dict(max_sequence_length=0), dict(text_encoder_quantization='fp4'),
                            dict(device='cpu'), dict(offload=False)]:
                invalid = dict(profile, options={**profile['options'], **options})
                path.write_text(json.dumps({'version': 1, 'models': [invalid]}))
                with self.subTest(options=options), self.assertRaises(ValueError):
                    local_runtime.load_manifest(path)

    def test_trusted_manifest_rejects_arbitrary_modules_and_invalid_options(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'models.json'
            profile = dict(id='one', engine='llama_cpp', model_path='/missing/model.gguf', python=sys.executable)
            path.write_text(json.dumps({'version': 1, 'models': [profile]}))
            models = local_runtime.load_manifest(path)
            self.assertFalse(local_runtime.configured(models['one'])[0])
            venv_python = Path(temp) / 'venv-python'
            venv_python.symlink_to(sys.executable)
            path.write_text(json.dumps({'version': 1, 'models': [dict(profile, python=str(venv_python))]}))
            self.assertEqual(local_runtime.load_manifest(path)['one']['python'], str(venv_python))
            for bad in [dict(profile, engine='os.system'), dict(profile, python='python3'),
                        dict(profile, options={'shell': 'evil'}), dict(profile, options={'gpu_layers': True}),
                        dict(profile, timeout=0), dict(profile, model_path='/a\x00b')]:
                path.write_text(json.dumps({'version': 1, 'models': [bad]}))
                with self.subTest(bad=bad), self.assertRaises(ValueError):
                    local_runtime.load_manifest(path)


class DirectRuntimeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix='magentic-direct-test-')
        cls.root = Path(cls.temp.name)
        cls.data = cls.root / 'data'
        cls.fixture = cls.root / 'libraries'
        cls.fixture.mkdir()
        image = cls.root / 'fixture.png'
        subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=purple:s=160x160', '-frames:v', '1', '-threads', '1', str(image)], check=True)
        # The GGUF engine returns a real structured tool call on its first turn.
        (cls.fixture / 'llama_cpp.py').write_text('''import json,time
class Llama:
 def __init__(self,**kwargs): pass
 def close(self): pass
 def create_chat_completion(self,messages,**kwargs):
  if any('SLOW_TEST' in str(m.get('content')) for m in messages): time.sleep(60)
  context=next((m['content'] for m in messages if m['role']=='system' and str(m.get('content','')).startswith('当前项目与选中分镜')),None)
  if kwargs.get('tools') and context and not any(m['role']=='tool' for m in messages):
   p=json.loads(context.split('：',1)[1])['project']
   message={'role':'assistant','content':None,'tool_calls':[{'id':'rename-local','type':'function','function':{'name':'rename_project','arguments':json.dumps({'revision':p['revision'],'name':'本机 Agent 已编辑'})}}]}
  else: message={'role':'assistant','content':'这是进程内合成测试回复，未调用外部服务。'}
  return {'choices':[{'finish_reason':'tool_calls' if message.get('tool_calls') else 'stop','message':message}]}
''')
        (cls.fixture / 'torch.py').write_text('''float16='float16'
float32='float32'
bfloat16='bfloat16'
class Generator:
 def __init__(self,**kwargs): pass
 def manual_seed(self,seed): return self
''')
        (cls.fixture / 'diffusers.py').write_text(f'''from pathlib import Path
from types import SimpleNamespace
import shutil
class DiffusionPipeline:
 @classmethod
 def from_pretrained(cls,*a,**k):
  assert k['local_files_only'] is True
  return cls()
 def enable_model_cpu_offload(self): pass
 def to(self,device): return self
 def __call__(self,**kwargs):
  assert kwargs['prompt']
  return SimpleNamespace(images=[SimpleNamespace(save=lambda output,**kw: shutil.copyfile({str(image)!r},output))])
''')
        # Convert the synthetic Diffusers module into a package with video utilities.
        diffusers = cls.fixture / 'diffusers'
        diffusers.mkdir()
        (diffusers / '__init__.py').write_text((cls.fixture / 'diffusers.py').read_text() + '''
class AutoencoderKLWan:
 @classmethod
 def from_pretrained(cls,*a,**k): return cls()
 def enable_tiling(self): pass
class WanPipeline(DiffusionPipeline):
 @classmethod
 def from_pretrained(cls,*a,**k):
  instance=cls(); instance.vae=k['vae']; return instance
 def __call__(self,**kwargs):
  if 'RECOVER_TEST' in kwargs['prompt']:
   import time; time.sleep(4)
  return SimpleNamespace(frames=[[None]])
class WanImageToVideoPipeline(WanPipeline):
 def __call__(self,**kwargs):
  assert kwargs['image']
  return super().__call__(**kwargs)
''')
        (cls.fixture / 'diffusers.py').unlink()
        (diffusers / 'utils.py').write_text('''import subprocess
from pathlib import Path
def load_image(path): return Path(path).read_bytes()
def export_to_video(frames,path,fps):
 subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','color=c=purple:s=160x120:r=16','-t','5.0625','-c:v','libx264',path],check=True)
''')
        indextts = cls.fixture / 'indextts'; indextts.mkdir(); (indextts / '__init__.py').write_text('')
        (indextts / 'infer_v2_5.py').write_text('''import subprocess
class IndexTTS2:
 def __init__(self,**kwargs): pass
 def infer(self,output_path,**kwargs):
  subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','sine=frequency=440:duration=1',output_path],check=True)
''')
        # Dependency probes inspect these names, while fixtures never import them.
        for name in ['transformers', 'accelerate', 'PIL', 'imageio', 'imageio_ffmpeg']:
            (cls.fixture / (name + '.py')).write_text('# synthetic dependency fixture\n')
        cls.python = cls.root / 'python-fixture'
        cls.python.write_text('#!' + sys.executable + '\nimport os,sys\nos.environ["PYTHONPATH"]=' + repr(str(cls.fixture)) + '\nos.execv(sys.executable,[sys.executable]+sys.argv[1:])\n')
        cls.python.chmod(0o755)
        weights = cls.root / 'synthetic.gguf'; weights.write_bytes(b'synthetic test weights, not a model')
        images = cls.root / 'image-model'; images.mkdir(); (images / 'model_index.json').write_text('{"_class_name":"DiffusionPipeline"}')
        video = cls.root / 'video-model'; video.mkdir(); (video / 'model_index.json').write_text('{"_class_name":"WanImageToVideoPipeline"}')
        short_video = cls.root / 'short-video-model'; short_video.mkdir(); (short_video / 'model_index.json').write_text('{"_class_name":"WanPipeline"}')
        speech = cls.root / 'speech-model'; speech.mkdir(); (speech / 'config.yaml').write_text('synthetic: true')
        cls.manifest = cls.root / 'models.json'
        cls.manifest.write_text(json.dumps({'version': 1, 'models': [
            dict(id='fixture-text', name='测试文本（合成）', engine='llama_cpp', python=str(cls.python), model_path=str(weights), timeout=30),
            dict(id='fixture-image', name='测试图片（合成）', engine='diffusers_image', python=str(cls.python), model_path=str(images), timeout=30),
            dict(id='fixture-video', name='测试图生视频（合成）', engine='wan_i2v', python=str(cls.python), model_path=str(video), timeout=30),
            dict(id='fixture-video-short', name='测试一秒短片（合成）', engine='wan_video', python=str(cls.python),
                 model_path=str(short_video), timeout=30, options=dict(device='cpu', offload=False, dtype='float32', num_frames=17)),
            dict(id='fixture-speech', name='测试语音（合成）', engine='indextts25', python=str(cls.python), model_path=str(speech), timeout=30),
            dict(id='missing-video', name='未安装的视频', engine='wan_video', python=sys.executable, model_path='/not-installed'),
        ]}))
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0)); cls.port = sock.getsockname()[1]
        cls.transport = type('Transport', (), {'port': cls.port, 'request': test_integration.StudioTest.__dict__['request']})
        cls.start_server()

    @classmethod
    def start_server(cls):
        cls.log = (cls.root / 'server.log').open('ab')
        cls.proc = subprocess.Popen([sys.executable, '-m', 'studio.server', '--provider', 'demo', '--data-dir', str(cls.data),
                                     '--port', str(cls.port), '--local-models', str(cls.manifest)], cwd=test_integration.ROOT, stdout=cls.log, stderr=cls.log)
        for _ in range(100):
            try:
                if cls.transport.request('GET', '/api/health')[0] == 200:
                    return
            except OSError:
                pass
            time.sleep(.1)
        raise RuntimeError((cls.root / 'server.log').read_text())

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate(); cls.proc.wait(timeout=10); cls.log.close()
        # Clean test workers even if an assertion failed while they were sleeping.
        database = cls.data / 'studio.sqlite3'
        with contextlib.closing(sqlite3.connect(database)) as con:
            con.row_factory = sqlite3.Row
            for row in con.execute("SELECT * FROM local_runs WHERE status IN ('running','starting','stopping')"):
                if local_runtime._active(row):
                    os.killpg(row['pid'], signal.SIGKILL)
        cls.temp.cleanup()

    def request(self, *args, **kwargs):
        return self.transport.request(*args, **kwargs)

    def wait_run(self, rid):
        for _ in range(150):
            code, data = self.request('GET', '/api/local-models')
            self.assertEqual(code, 200, data)
            run = next(r for r in data['runs'] if r['id'] == rid)
            if run['status'] not in ('starting', 'running', 'stopping'):
                return run
            time.sleep(.05)
        self.fail('run did not finish')

    def test_short_video_adopts_actual_duration_and_exports(self):
        code, state = self.request('POST', '/api/projects', {'name': '一秒短片（合成测试）'})
        self.assertEqual(code, 201, state)
        project = state['project']; pid = project['id']; sid = project['scenes'][0]['id']
        project['scenes'][0]['prompt'] = 'Synthetic one-second video test'
        self.assertEqual(self.request('PUT', f'/api/projects/{pid}', project)[0], 200)
        self.assertEqual(self.request('POST', '/api/local-models/bind', {'kind': 'video', 'model_id': 'fixture-video-short'})[0], 200)
        code, queued = self.request('POST', f'/api/projects/{pid}/generate', {'scene_ids': [sid]})
        self.assertEqual(code, 202, queued)
        state = self.server_wait_jobs(pid, queued['job_ids'])
        scene = state['project']['scenes'][0]
        self.assertEqual(scene['trim_end'], 1)
        self.assertAlmostEqual(scene['candidates'][0]['duration'], 1, delta=.05)
        project = state['project']; project['timeline_order'] = [sid]
        self.assertEqual(self.request('PUT', f'/api/projects/{pid}', project)[0], 200)
        code, exported = self.request('POST', f'/api/projects/{pid}/export', {})
        self.assertEqual(code, 202, exported)
        state = self.server_wait_jobs(pid, exported['job_ids'])
        self.assertTrue(all(job['status'] == 'complete' for job in state['jobs'] if job['id'] in exported['job_ids']))

    def server_wait_jobs(self, pid, identities):
        for _ in range(200):
            state = self.request('GET', '/api/state?project=' + pid)[1]
            jobs = [job for job in state['jobs'] if job['id'] in identities]
            if len(jobs) == len(identities) and all(job['status'] in ('complete', 'failed') for job in jobs):
                self.assertTrue(all(job['status'] == 'complete' for job in jobs), jobs)
                return state
            time.sleep(.1)
        self.fail('Media jobs did not finish')

    def test_direct_checks_agent_tools_image_asset_and_restart(self):
        code, state = self.request('POST', '/api/projects', {'name': '本机执行测试'})
        self.assertEqual(code, 201, state); p = state['project']
        code, inventory = self.request('GET', '/api/local-models')
        self.assertEqual(code, 200, inventory)
        self.assertFalse(next(m for m in inventory['models'] if m['id'] == 'missing-video')['configured'])
        self.assertEqual(self.request('POST', '/api/local-models/bind', {'kind': 'video', 'model_id': 'missing-video'})[0], 400)
        self.assertEqual(self.request('POST', '/api/local-models/bind', {'kind': 'text', 'model_id': 'fixture-text'})[0], 200)
        code, queued = self.request('POST', '/api/local-models/check', {'model_id': 'fixture-text'})
        self.assertEqual(code, 202, queued); self.assertEqual(self.wait_run(queued['run_id'])['status'], 'complete')
        code, result = self.request('GET', f'/api/local-models/runs/{queued["run_id"]}/log')
        self.assertTrue(result['check_result']['ok'])
        # No model provider or external server is configured; the Agent calls the worker directly.
        code, queued = self.request('POST', f'/api/projects/{p["id"]}/chat', {'revision': p['revision'], 'message': '修改项目名称', 'role': 'planner'})
        self.assertEqual(code, 202, queued)
        for _ in range(150):
            code, history = self.request('GET', f'/api/projects/{p["id"]}/chat')
            if history['runs'][-1]['status'] != 'running': break
            time.sleep(.05)
        self.assertEqual(history['runs'][-1]['status'], 'complete', history)
        p = self.request('GET', '/api/state?project=' + p['id'])[1]['project']
        self.assertEqual(p['name'], '本机 Agent 已编辑')
        self.assertEqual(self.request('POST', '/api/local-models/bind', {'kind': 'image', 'model_id': 'fixture-image'})[0], 200)
        code, queued = self.request('POST', f'/api/projects/{p["id"]}/images/generate', {'revision': p['revision'], 'scene_id': p['scenes'][0]['id'], 'prompt': '合成图片测试', 'seed': '42', 'steps': 1})
        self.assertEqual(code, 202, queued)
        for _ in range(150):
            state = self.request('GET', '/api/state?project=' + p['id'])[1]
            job = next(j for j in state['jobs'] if j['id'] == queued['job_ids'][0])
            if job['status'] in ('complete', 'failed'): break
            time.sleep(.05)
        self.assertEqual(job['status'], 'complete', job)
        image = next(a for a in state['project']['assets'] if a['kind'] == 'image')
        self.assertIsNone(image['versions'][0]['confirmed_at'])
        self.assertEqual(image['versions'][0]['metadata']['model_id'], 'fixture-image')
        self.assertEqual(self.request('GET', image['versions'][0]['file']['url'])[1][:8], b'\x89PNG\r\n\x1a\n')
        self.assertNotIn(str(self.root), json.dumps(image))
        # Restart the host: model choices survive and no daemon is required.
        self.proc.terminate(); self.proc.wait(timeout=10); self.log.close(); self.start_server()
        inventory = self.request('GET', '/api/local-models')[1]
        self.assertEqual(inventory['bindings']['text'], 'fixture-text')
        self.assertEqual(inventory['bindings']['image'], 'fixture-image')

    def test_direct_video_and_speech_use_queue_and_real_artifacts(self):
        _, state = self.request('POST', '/api/projects', {'name': '本机视频音频'})
        p = state['project']; pid = p['id']; sid = p['scenes'][0]['id']
        p['scenes'][0]['prompt'] = 'RECOVER_TEST 人物走动'
        p = self.request('PUT', f'/api/projects/{pid}', p)[1]['project']
        self.assertEqual(self.request('POST', '/api/local-models/bind', {'kind': 'video', 'model_id': 'fixture-video'})[0], 200)
        raw = (self.root / 'fixture.png').read_bytes()
        code, image = self.request('POST', f'/api/projects/{pid}/asset-upload', raw, {'Content-Type':'application/octet-stream','X-File-Name':'frame.png'})
        self.assertEqual(code, 201, image)
        self.assertEqual(self.request('POST', f'/api/projects/{pid}/asset-versions/{image["version_id"]}/confirm', {'revision':1})[0], 200)
        self.assertEqual(self.request('PUT', f'/api/projects/{pid}/scenes/{sid}/bindings', {'revision':p['revision'], 'binding':{'mode':'first_frame','frame_version_id':image['version_id']}})[0], 200)
        code, queued = self.request('POST', f'/api/projects/{pid}/generate', {'scene_ids':[sid]})
        self.assertEqual(code, 202, queued)
        # Kill the host while its independent media worker still owns the GPU lock.
        jid = queued['job_ids'][0]
        for _ in range(100):
            runs = self.request('GET', '/api/local-models')[1]['runs']
            active = next((r for r in runs if r['job_id'] == jid and r['status'] == 'running'), None)
            if active: break
            time.sleep(.05)
        self.assertIsNotNone(active)
        self.proc.kill(); self.proc.wait(timeout=10); self.log.close()
        # Exercise the startup bookkeeping recovery path too: an existing run
        # must never be resubmitted just because the host missed its job update.
        with sqlite3.connect(self.data / 'studio.sqlite3') as con:
            con.execute('UPDATE jobs SET started=NULL,pid=NULL WHERE id=?', (jid,))
            con.execute('UPDATE local_runs SET pid=NULL,status="starting" WHERE id=?', (active['id'],))
        self.start_server()
        for _ in range(300):
            state = self.request('GET', '/api/state?project=' + pid)[1]
            job = next(j for j in state['jobs'] if j['id'] == queued['job_ids'][0])
            if job['status'] in ('complete','failed'): break
            time.sleep(.05)
        self.assertEqual(job['status'], 'complete', job)
        runs = self.request('GET', '/api/local-models')[1]['runs']
        self.assertEqual(len([r for r in runs if r['job_id'] == jid]), 1)
        self.assertEqual(state['generator_capabilities'], ['first_frame'])
        video = next(a for a in state['project']['assets'] if a['kind']=='video')
        self.assertEqual(video['versions'][0]['metadata']['model']['id'], 'fixture-video')
        self.assertNotIn(str(self.root), json.dumps(video))
        # Stopping an active media worker cancels its job and never adopts a
        # partial output or overwrites the existing successful take.
        code, second = self.request('POST', f'/api/projects/{pid}/generate', {'scene_ids':[sid]})
        self.assertEqual(code, 202, second)
        for _ in range(100):
            runs = self.request('GET', '/api/local-models')[1]['runs']
            active = next((r for r in runs if r['job_id'] == second['job_ids'][0] and r['status'] == 'running'), None)
            if active: break
            time.sleep(.05)
        self.assertIsNotNone(active)
        self.assertEqual(self.request('POST', f'/api/local-models/runs/{active["id"]}/stop', {})[0], 200)
        self.assertEqual(self.wait_run(active['id'])['status'], 'cancelled')
        state = self.request('GET', '/api/state?project=' + pid)[1]
        self.assertEqual(next(j for j in state['jobs'] if j['id'] == second['job_ids'][0])['status'], 'cancelled')
        self.assertEqual(state['project']['scenes'][0]['media_id'], jid)
        self.assertEqual(self.request('POST', '/api/local-models/bind', {'kind':'speech','model_id':'fixture-speech'})[0],200)
        voice = self.root / 'voice.wav'
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','sine=frequency=220:duration=2',str(voice)], check=True)
        code, ref = self.request('POST','/api/voices/upload',voice.read_bytes(),{'Content-Type':'application/octet-stream','X-File-Name':'reference.wav'})
        self.assertEqual(code,201,ref)
        p = self.request('GET','/api/state?project=' + pid)[1]['project']
        p['audio_clips']=[dict(id='local-voice',title='合成语音',text='测试',voice_id=ref['id'],language='ZH',start=0,trim_start=0,trim_end=1,volume=1,muted=False,asset_id=None)]
        code,state = self.request('PUT',f'/api/projects/{pid}',p); self.assertEqual(code,200,state)
        code,queued=self.request('POST',f'/api/projects/{pid}/audio/generate',{'revision':state['project']['revision'],'clip_ids':['local-voice']})
        self.assertEqual(code,202,queued)
        for _ in range(200):
            state=self.request('GET','/api/state?project=' + pid)[1]
            job=next(j for j in state['jobs'] if j['id']==queued['job_ids'][0])
            if job['status'] in ('complete','failed'): break
            time.sleep(.05)
        self.assertEqual(job['status'],'complete',job)
        self.assertEqual(state['speech']['provider'],'local')
        self.assertTrue(state['project']['audio_clips'][0]['asset']['waveform'])
        # Explicitly return to legacy backends for the following tests.
        self.assertEqual(self.request('POST','/api/local-models/bind',{'kind':'video','model_id':None})[0],200)
        self.assertEqual(self.request('POST','/api/local-models/bind',{'kind':'speech','model_id':None})[0],200)

    def test_stop_managed_text_process_releases_lock_and_no_fallback(self):
        self.assertEqual(self.request('POST', '/api/local-models/bind', {'kind': 'text', 'model_id': 'fixture-text'})[0], 200)
        self.assertEqual(self.request('POST', '/api/local-models/bind', {'kind': 'image', 'model_id': 'fixture-image'})[0], 200)
        _, state = self.request('POST', '/api/projects', {'name': '停止本机推理'})
        p = state['project']
        code, queued = self.request('POST', f'/api/projects/{p["id"]}/chat', {'revision': p['revision'], 'message': 'SLOW_TEST', 'role': 'planner'})
        self.assertEqual(code, 202, queued)
        for _ in range(100):
            data = self.request('GET', '/api/local-models')[1]
            active = next((r for r in data['runs'] if r['operation'] == 'infer' and r['status'] == 'running'), None)
            if active: break
            time.sleep(.05)
        self.assertIsNotNone(active)
        # Wait for the text worker to hold the lock before starting media.
        for _ in range(100):
            text_log = self.request('GET', f'/api/local-models/runs/{active["id"]}/log')[1]['text']
            if '加载模型' in text_log: break
            time.sleep(.05)
        self.assertIn('加载模型', text_log)
        code, image = self.request('POST', f'/api/projects/{p["id"]}/images/generate', {'revision': p['revision'], 'prompt': '等待文本释放资源', 'seed': '42', 'steps': 1})
        self.assertEqual(code, 202, image)
        for _ in range(100):
            runs = self.request('GET', '/api/local-models')[1]['runs']
            pending = next((r for r in runs if r['job_id'] == image['job_ids'][0]), None)
            log = self.request('GET', f'/api/local-models/runs/{pending["id"]}/log')[1]['text'] if pending else ''
            if '等待本机' in log: break
            time.sleep(.05)
        self.assertIn('等待本机', log)
        self.assertNotIn('加载模型', log)
        self.assertEqual(self.request('POST', '/api/local-models/bind', {'kind': 'text', 'model_id': None})[0], 409)
        self.assertEqual(self.request('POST', f'/api/local-models/runs/{active["id"]}/stop', {})[0], 200)
        self.assertEqual(self.wait_run(active['id'])['status'], 'cancelled')
        for _ in range(100):
            history = self.request('GET', f'/api/projects/{p["id"]}/chat')[1]
            if history['runs'][-1]['status'] != 'running': break
            time.sleep(.05)
        self.assertEqual(history['runs'][-1]['status'], 'failed')
        self.assertIn('停止', history['runs'][-1]['error'])
        for _ in range(100):
            state = self.request('GET', '/api/state?project=' + p['id'])[1]
            job = next(j for j in state['jobs'] if j['id'] == image['job_ids'][0])
            if job['status'] in ('complete', 'failed'): break
            time.sleep(.05)
        self.assertEqual(job['status'], 'complete', job)
        self.assertEqual(self.request('POST', '/api/local-models/bind', {'kind': 'text', 'model_id': None})[0], 200)
        # No configured API remains; it must report missing configuration, never silently switch services.
        self.assertEqual(self.request('POST', f'/api/projects/{p["id"]}/chat', {'revision': p['revision'], 'message': 'hello', 'role': 'planner'})[0], 400)
