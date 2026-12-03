"""Exact API counters, failures and measured media attempts through real HTTP."""
import json
import sqlite3
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from studio import model_config, usage
import test_integration


class UsageCountersTest(unittest.TestCase):
    def test_normalizes_cache_and_missing_values_without_double_counting(self):
        value = usage.extract({'usage': {'prompt_tokens': 100, 'completion_tokens': 20,
             'prompt_tokens_details': {'cached_tokens': 60}, 'completion_tokens_details': {'reasoning_tokens': 4}}})
        self.assertEqual((value['input_tokens'], value['total_tokens'], value['cached_tokens'], value['uncached_tokens']), (100,120,60,40))
        self.assertEqual(value['reasoning_tokens'], 4)
        deepseek = usage.extract({'usage': {'prompt_tokens': 20,'completion_tokens': 3,'prompt_cache_hit_tokens': 15,'prompt_cache_miss_tokens': 5}})
        self.assertEqual(deepseek['cached_tokens'], 15)
        self.assertEqual(deepseek['uncached_tokens'], 5)
        unknown = usage.extract({'usage': {'prompt_tokens': 4,'completion_tokens': 0}})
        self.assertIsNone(unknown['cached_tokens'])
        self.assertEqual(unknown['output_tokens'], 0)
        self.assertEqual(usage.extract({}), {})
        for bad in (True, -2, float('nan'), '12', 10**400):
            self.assertIsNone(usage.extract({'usage': {'prompt_tokens': bad}})['input_tokens'])

    def test_pagination_filters_idempotence_and_restart(self):
        with tempfile.TemporaryDirectory() as folder:
            data = Path(folder)
            with usage.connect(data) as con:
                usage.initialize(con)
                con.execute('CREATE TABLE jobs(id TEXT,status TEXT,kind TEXT,finished REAL)')
                con.execute('CREATE TABLE media(id TEXT,duration REAL)')
            for index in range(55):
                record = usage.begin(data,source='api',kind='text',provider_name='test',model='m',project_id='a' if index%2 else 'b',started=100+index)
                usage.finish(data,record,'complete',response={'usage':{'prompt_tokens':10,'completion_tokens':2,'prompt_tokens_details':{'cached_tokens':5}}})
                usage.finish(data,record,'failed')
            pending = usage.begin(data,source='api',kind='text',provider_name='test')
            media = usage.begin(data,source='local',kind='video',provider_name='test',job_id='job-1')
            self.assertEqual(media,usage.begin(data,source='local',kind='video',provider_name='test',job_id='job-1'))
            with usage.connect(data) as con:
                con.execute("INSERT INTO jobs VALUES('job-1','complete','generate',?)",(time.time(),))
                con.execute("INSERT INTO media VALUES('job-1',5.25)")
                usage.recover(con)
                data1 = usage.report(con,{'from':['100'],'to':['200'],'limit':['50']})
                data2 = usage.report(con,{'from':['100'],'to':['200'],'offset':['50']})
                self.assertEqual(data1['summary']['requests'],55)
                self.assertEqual(data1['summary']['input_tokens'],550)
                self.assertEqual(data1['summary']['cache_hit_rate'],.5)
                self.assertEqual(len(data2['records']),5)
                self.assertFalse({r['id'] for r in data1['records']} & {r['id'] for r in data2['records']})
                self.assertEqual(usage.report(con,{'project_id':['a']})['summary']['requests'],27)
                self.assertEqual(con.execute('SELECT status FROM inference_usage WHERE id=?',(pending,)).fetchone()[0],'interrupted')
                recovered=con.execute('SELECT status,output_video_seconds FROM inference_usage WHERE id=?',(media,)).fetchone()
                self.assertEqual(tuple(recovered),('complete',5.25))
                for query in ({'limit':['201']},{'offset':[str(2**64)]},{'kind':['shell']},{'from':['nan']}):
                    with self.assertRaises(ValueError):usage.report(con,query)


class UsageHTTPTest(test_integration.StudioTest):
    test_01_generation_trim_mute_export = None
    test_02_upload_video_without_audio_and_export = None
    test_03_revision_validation_and_same_origin = None
    test_04_provider_does_not_use_shell = None
    test_05_multiple_clip_order_audio_and_mute = None
    test_06_model_provider_configuration_and_agent_bindings = None
    test_07_agent_tool_loop_persistence_scope_and_errors = None
    def test_remote_success_failures_and_media_duration(self):
        p=self.new_project('Usage project')
        class Mock(BaseHTTPRequestHandler):
            def log_message(self,*args): pass
            def do_GET(handler):
                handler.send_response(200);handler.end_headers();handler.wfile.write(b'{"data":[]}')
            def do_POST(handler):
                payload=json.loads(handler.rfile.read(int(handler.headers['Content-Length'])))
                model=payload['model']
                if model=='bad':
                    handler.send_response(429);handler.end_headers();handler.wfile.write(b'NEVER_STORE_REMOTE_SECRET');return
                handler.send_response(200);handler.end_headers()
                if model=='invalid':handler.wfile.write(b'not json');return
                result={'choices':[{'message':{'role':'assistant','content':'OK'}}]}
                if model!='unknown': result['usage']={'prompt_tokens':100,'completion_tokens':20,'total_tokens':120,'prompt_tokens_details':{'cached_tokens':60}}
                handler.wfile.write(json.dumps(result).encode())
        mock=ThreadingHTTPServer(('127.0.0.1',0),Mock)
        threading.Thread(target=mock.serve_forever,daemon=True).start()
        row={'id':'provider-test','config':json.dumps({'name':'Provider test','enabled':True,'base_url':f'http://127.0.0.1:{mock.server_port}/v1'}),'key_ref':None}
        try:
            with usage.scope(project_id=p['id'],run_id='run-1',agent_id='writer'):
                model_config.remote(self.data,row,'/chat/completions',{'model':'good'})
                model_config.remote(self.data,row,'/chat/completions',{'model':'unknown'})
                for name in ('bad','invalid'):
                    with self.assertRaises(ValueError):model_config.remote(self.data,row,'/chat/completions',{'model':name})
            model_config.discover(self.data,row)
        finally:mock.shutdown();mock.server_close()
        code,report=self.request('GET','/api/usage?source=api&project_id='+p['id'])
        self.assertEqual(code,200,report)
        self.assertEqual(report['summary']['requests'],4)
        self.assertEqual(report['summary']['failed'],2)
        self.assertEqual(report['summary']['input_tokens'],100)
        self.assertEqual(report['summary']['cached_tokens'],60)
        self.assertEqual(report['summary']['input_tokens_reported'],1)
        self.assertEqual({r['http_status'] for r in report['records']},{200,429})
        self.assertTrue(all(r['run_id']=='run-1' and r['agent_id']=='writer' for r in report['records']))
        self.assertNotIn('NEVER_STORE_REMOTE_SECRET',json.dumps(report))
        p['scenes'][0]['prompt']='video test';p=self.save(p)
        queued=self.request('POST',f'/api/projects/{p["id"]}/generate',{'scene_ids':[p['scenes'][0]['id']]})[1]
        self.wait_jobs(p['id'],queued['job_ids'])
        # Job completion becomes visible before final ledger commit; allow that transaction.
        for _ in range(50):
            report=self.request('GET','/api/usage?kind=video&project_id='+p['id'])[1]
            if report['records'] and report['records'][0]['status']=='complete':break
            time.sleep(.05)
        self.assertEqual(report['summary']['requests'],1)
        self.assertAlmostEqual(report['summary']['output_video_seconds'],5,places=1)
        self.assertEqual(report['records'][0]['source'],'demo')
        self.assertIsNone(report['summary']['input_tokens'])
        self.assertEqual(self.request('GET','/api/usage?kind=bogus')[0],400)
