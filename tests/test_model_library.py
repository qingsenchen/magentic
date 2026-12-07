"""Project routing and content-verified resumable downloads, no external weights."""
import hashlib
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from studio import server, model_library, model_downloads, local_runtime, video_api


class LibraryTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.old = server.DATA, server.LOCAL_MODELS, dict(server.SETTINGS)
        server.DATA = Path(self.temp.name)
        server.LOCAL_MODELS = {}
        server.SETTINGS['provider'] = 'demo'
        server.STOP.clear()
        server.initialize()
        self.repo = server.DATA / 'lib'
        (self.repo/'comfy').mkdir(parents=True)
        (self.repo/'comfy/sd.py').write_text('')
        self.weights = server.DATA/'weights'
        self.weights.mkdir()
        for relative in local_runtime.H3_COMPONENTS.values():
            path=self.weights/relative
            path.parent.mkdir(parents=True,exist_ok=True)
            path.write_bytes(b'weights-fixture')
        import sys
        manifest=server.DATA/'models.json'
        manifest.write_text(json.dumps(dict(version=1,models=[dict(id='h3',name='H3 NVFP4',engine='minimax_h3',python=sys.executable,repo_path=str(self.repo),model_path=str(self.weights),options=dict(offload=True))])))
        server.LOCAL_MODELS=local_runtime.load_manifest(manifest)
        with server.db() as con:
            self.pid=con.execute('SELECT id FROM projects').fetchone()['id']
            con.execute('INSERT INTO projects(id,name,scenes_json,revision,updated) VALUES(?,?,?,0,0)',('b'*32,'Other','[]'))

    def tearDown(self):
        server.DATA,server.LOCAL_MODELS,server.SETTINGS=self.old
        self.temp.cleanup()

    def select(self,identity,project=None):
        with server.db() as con:
            pid=project or self.pid
            p=server.project(con,pid)
            model_library.choose(server,con,pid,dict(revision=p['revision'],model_id=identity))

    def test_local_and_api_coexist_project_routing_and_snapshot(self):
        video_api.save(server,dict(updated=None,api_key='test-key',enabled=False,configure_only=True))
        self.select('local:h3')
        self.select(model_library.API_H3,'b'*32)
        with server.db() as con:
            self.assertEqual(model_library.resolve(server,con,self.pid)['local']['id'],'h3')
            self.assertIsNotNone(model_library.resolve(server,con,'b'*32)['remote'])
            self.assertFalse(video_api.config(con)['enabled'])
            p=server.project(con,self.pid)
            p['scenes'][0]['prompt']='fixture'
            server.save_project(con,p)
            queued=server.enqueue(self.pid,[p['scenes'][0]['id']],connection=con)
            recipe=json.loads(con.execute('SELECT snapshot FROM jobs WHERE id=?',(queued[0],)).fetchone()['snapshot'])
        self.assertEqual(recipe['local_model']['id'],'h3')
        self.select(model_library.API_H3)
        with server.db() as con:
            frozen=json.loads(con.execute('SELECT snapshot FROM jobs WHERE id=?',(queued[0],)).fetchone()['snapshot'])
            self.assertEqual(recipe,frozen)
            self.assertEqual(model_library.resolve(server,con,self.pid)['source'],'api')
            self.assertEqual(model_library.resolve(server,con,self.pid,'local:h3')['source'],'local')
            with self.assertRaises(server.APIError):model_library.choose(server,con,self.pid,dict(revision=-1,model_id='startup'))
        self.assertNotIn('test-key',json.dumps(model_library.inventory(server,self.pid)))
        self.assertNotIn('key_ref',json.dumps(model_library.inventory(server,self.pid)))
        with server.db() as con:
            revision=server.project(con,self.pid)['revision']
            updated=video_api.config(con)['updated']
        video_api.save(server,dict(updated=updated,configure_only=True,duration_seconds=6))
        with server.db() as con:
            self.assertGreater(server.project(con,self.pid)['revision'],revision)
            self.assertEqual(model_library.resolve(server,con,self.pid)['duration'],6)


    def test_import_options_remove_and_template_disappearance(self):
        with server.db() as con:
            body=dict(template_id='h3',name='H3 copy',model_path=str(self.weights),options=dict(offload=True,width=864,height=480))
            iid=model_library.install(server,con,body)
            self.assertTrue(local_runtime.configured(model_library.profile(server,con,iid))[0])
            with self.assertRaises(ValueError):model_library.install(server,con,dict(body,python='/bin/sh'))
            with self.assertRaises(ValueError):model_library.install(server,con,dict(body,options=dict(offload=False)))
            with self.assertRaises(ValueError):model_library.install(server,con,dict(body,template_id=iid))
        self.select('local:'+iid)
        with server.db() as con:
            model_library.remove(server,con,iid)
            self.assertEqual(model_library.effective_id(server,con,self.pid),'startup')
        self.assertTrue(self.weights.is_dir())
        with server.db() as con:iid=model_library.install(server,con,body)
        server.LOCAL_MODELS={}
        with server.db() as con:
            self.assertIsNone(model_library.profile(server,con,iid))
            with self.assertRaises(ValueError):model_library.resolve(server,con,self.pid,'local:'+iid)

    def test_single_request_override_and_agent_selection(self):
        from studio.harness.kernel import boot
        harness=boot(server)
        try:
            value=harness.execute('list_generation_models',{},dict(project_id=self.pid))
            self.assertEqual(value['selection']['id'],'startup')
            with server.db() as con:p=server.project(con,self.pid)
            selected=harness.execute('select_generation_model',dict(revision=p['revision'],model_id='local:h3'),dict(project_id=self.pid))
            self.assertEqual(selected['id'],'local:h3')
            with server.db() as con:
                p=server.project(con,self.pid)
                p['scenes'][0]['prompt']='fixture'
                server.save_project(con,p)
                ids=server.enqueue(self.pid,[p['scenes'][0]['id']],connection=con,model_id='startup')
                recipe=json.loads(con.execute('SELECT snapshot FROM jobs WHERE id=?',(ids[0],)).fetchone()['snapshot'])
                self.assertEqual(recipe['model_selection']['id'],'startup')
                self.assertNotIn('local_model',recipe)
                self.assertEqual(model_library.effective_id(server,con,self.pid),'local:h3')
        finally:harness.close()

    def test_workspace_default_and_missing_dependency(self):
        with server.db() as con:
            p=server.project(con,self.pid)
            model_library.choose(server,con,self.pid,dict(revision=p['revision'],model_id='local:h3',workspace_default=True))
            self.assertEqual(model_library.effective_id(server,con,'b'*32),'local:h3')
        self.select('startup','b'*32)
        with server.db() as con:self.assertEqual(model_library.effective_id(server,con,'b'*32),'startup')
        (self.weights/next(iter(local_runtime.H3_COMPONENTS.values()))).unlink()
        with server.db() as con:
            self.assertFalse(model_library.public_selection(server,con,self.pid)['ready'])
            with self.assertRaises(ValueError):model_library.resolve(server,con,self.pid)


class DownloadTest(LibraryTest):
    test_local_and_api_coexist_project_routing_and_snapshot=None
    test_import_options_remove_and_template_disappearance=None
    test_workspace_default_and_missing_dependency=None
    test_single_request_override_and_agent_selection=None

    def test_full_download_job_registers_and_verifies_files(self):
        payload=b'small-test-weight'
        components=[dict(c,size=len(payload),sha256=hashlib.sha256(payload).hexdigest(),completed=0,verified=False) for c in model_library.CATALOG[0]['components']]
        class Handler(BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def do_GET(self):
                self.send_response(200);self.send_header('Content-Length',str(len(payload)));self.end_headers();self.wfile.write(payload)
        http=ThreadingHTTPServer(('127.0.0.1',0),Handler)
        thread=threading.Thread(target=http.serve_forever,daemon=True);thread.start()
        try:
            # Keep launch deterministic while testing the real persistent worker.
            with patch.object(model_downloads,'launch'):
                identity=model_downloads.start(server,dict(catalog_id='h3-nvfp4',template_id='h3'))
            with patch.object(model_downloads,'metadata',side_effect=components),patch.object(model_downloads,'file_url',return_value=f'http://127.0.0.1:{http.server_port}/file'):
                model_downloads.worker(server,identity)
            with server.db() as con:
                row=con.execute('SELECT * FROM model_downloads WHERE id=?',(identity,)).fetchone()
                self.assertEqual(row['status'],'complete',row['error'])
                self.assertTrue(all(c['verified'] for c in json.loads(row['components'])))
                profile=model_library.profile(server,con,row['installation_id'])
                self.assertTrue(local_runtime.configured(profile)[0])
                model_library.remove(server,con,row['installation_id'])
                self.assertTrue(Path(profile['model_path']).is_dir())
        finally:http.shutdown();http.server_close();thread.join()

    def test_range_resume_hash_and_no_extract(self):
        payload=b'0123456789abcdef'*1024
        ranges=[]
        class Handler(BaseHTTPRequestHandler):
            def log_message(self,*args):pass
            def do_GET(self):
                start=int(self.headers.get('Range','bytes=0-').split('=')[1].split('-')[0]);ranges.append(start)
                self.send_response(206 if start else 200)
                self.send_header('Content-Length',str(len(payload)-start))
                if start:self.send_header('Content-Range',f'bytes {start}-{len(payload)-1}/{len(payload)}')
                self.end_headers();self.wfile.write(payload[start:])
        http=ThreadingHTTPServer(('127.0.0.1',0),Handler)
        thread=threading.Thread(target=http.serve_forever,daemon=True);thread.start()
        try:
            identity='a'*32
            component=dict(repo='fixed',file='fixed',target='file.safetensors',size=len(payload),sha256=hashlib.sha256(payload).hexdigest(),completed=0,verified=False)
            with server.db() as con:con.execute('INSERT INTO model_downloads VALUES(?,?,?,?,?,NULL,0,0)',(identity,'h3-nvfp4','i','downloading','[]'))
            dest=server.DATA/'download/file.safetensors';dest.parent.mkdir()
            dest.with_suffix('.safetensors.part').write_bytes(payload[:777])
            with patch.object(model_downloads,'file_url',return_value=f'http://127.0.0.1:{http.server_port}/file'):
                self.assertTrue(model_downloads.transfer(server,identity,component,dest,lambda _:None))
            self.assertEqual(ranges,[777]);self.assertEqual(dest.read_bytes(),payload)
            component['sha256']='0'*64
            with self.assertRaisesRegex(ValueError,'校验失败'):model_downloads.transfer(server,identity,component,dest,lambda _:None)
            with server.db() as con:con.execute("UPDATE model_downloads SET status='paused' WHERE id=?",(identity,))
            self.assertFalse(model_downloads.persist(server,identity,[component],'complete'))
            self.assertEqual(model_downloads.status(server,identity),'paused')
        finally:http.shutdown();http.server_close();thread.join()
