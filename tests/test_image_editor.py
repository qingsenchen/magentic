"""Image document isolation, portable projects and at-most-once fake Images API."""
import base64
import json
from pathlib import Path
import subprocess
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from studio import image_editor, project_bundle, server, moark_images, model_library, model_config


class ImageEditorTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.old=server.DATA,dict(server.SETTINGS),server.LOCAL_MODELS
        server.DATA=Path(self.temp.name);server.SETTINGS['provider']='demo';server.SETTINGS['demo_video']='';server.LOCAL_MODELS={};server.initialize()
        self.pid='a'*32;self.other='b'*32
        with server.db() as con:
            for identity in (self.pid,self.other):
                con.execute('INSERT INTO projects(id,name,scenes_json,revision,updated,project_type) VALUES(?,?,?,0,?,?)',(identity,'Image','[]',time.time(),'image'))
        self.doc=image_editor.document(server,self.pid)
        path=server.DATA/'sample.png'
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','color=c=blue:s=64x64','-frames:v','1','-threads','1',str(path)],check=True,capture_output=True)
        self.png=path.read_bytes();self.file=image_editor.register(server,self.pid,path,64,64,'blue')

    def tearDown(self):
        server.DATA,server.SETTINGS,server.LOCAL_MODELS=self.old;self.temp.cleanup()

    def layer(self):
        return dict(id='layer-1',type='image',name='Image',visible=True,opacity=1,x=0,y=0,width=64,height=64,angle=0,flipX=False,flipY=False,brightness=100,contrast=100,saturation=100,file_id=self.file['id'])

    def test_migration_document_conflict_and_scope(self):
        with server.db() as con:
            self.assertEqual(con.execute("SELECT project_type FROM projects WHERE name='雪林漫游'").fetchone()[0],'video')
            with self.assertRaises(ValueError):image_editor.file_row(con,self.other,self.file['id'])
        doc=image_editor.blank(640,480);doc['layers']=[self.layer()]
        self.assertEqual(image_editor.save(server,self.pid,dict(revision=0,document=doc))['revision'],1)
        with self.assertRaises(server.APIError):image_editor.save(server,self.pid,dict(revision=0,document=doc))
        doc['layers'][0]['opacity']=float('nan')
        with self.assertRaises(ValueError):image_editor.save(server,self.pid,dict(revision=1,document=doc))
        self.assertEqual(image_editor.document(server,self.pid)['document']['layers'][0]['file_id'],self.file['id'])
        with self.assertRaises(ValueError):server.enqueue(self.pid,None)

    def test_image_bundle_keeps_type_layers_and_pixels(self):
        doc=image_editor.blank(640,480);doc['layers']=[self.layer()]
        image_editor.save(server,self.pid,dict(revision=0,document=doc))
        bundle=server.DATA/'image.zip';project_bundle.export_bundle(server,self.pid,bundle)
        identity=project_bundle.import_bundle(server,bundle)
        with server.db() as con:self.assertEqual(server.project(con,identity)['project_type'],'image')
        copied=image_editor.document(server,identity)['document']
        self.assertEqual((copied['width'],copied['height']),(640,480))
        self.assertNotEqual(copied['layers'][0]['file_id'],self.file['id'])
        with server.db() as con:
            row=image_editor.file_row(con,identity,copied['layers'][0]['file_id'])
            self.assertTrue(Path(row['path']).is_file());self.assertEqual((row['width'],row['height']),(64,64))

    def test_material_library_scope_removal_and_portable_unused_assets(self):
        self.assertEqual([f['id'] for f in image_editor.library(server,self.pid)['files']],[self.file['id']])
        internal=image_editor.register(server,self.pid,server.DATA/'sample.png',64,64,'mask',material=False)
        self.assertEqual(len(image_editor.library(server,self.pid)['files']),1)
        with self.assertRaises(ValueError):image_editor.remove_material(server,self.other,self.file['id'])
        doc=image_editor.blank(640,480);doc['layers']=[self.layer()]
        image_editor.save(server,self.pid,dict(revision=0,document=doc))
        image_editor.remove_material(server,self.pid,self.file['id'])
        self.assertEqual(image_editor.library(server,self.pid)['files'],[])
        self.assertEqual(image_editor.document(server,self.pid)['document']['layers'][0]['file_id'],self.file['id'])
        unused=image_editor.register(server,self.pid,server.DATA/'sample.png',64,64,'Unused')
        bundle=server.DATA/'library.zip';project_bundle.export_bundle(server,self.pid,bundle)
        restored=project_bundle.import_bundle(server,bundle)
        materials=image_editor.library(server,restored)['files']
        self.assertEqual([file['name'] for file in materials],['Unused'])
        self.assertNotEqual(materials[0]['id'],unused['id'])
        self.assertEqual(len(image_editor.document(server,restored)['document']['layers']),1)

    def test_confirmed_mask_request_is_queued_once_and_recovers(self):
        calls=[];png=self.png
        class Fake(BaseHTTPRequestHandler):
            def do_POST(self):
                body=self.rfile.read(int(self.headers['Content-Length']));calls.append((self.path,body,self.headers.get('Content-Type')))
                response=json.dumps({'data':[{'b64_json':base64.b64encode(png).decode()}]}).encode()
                self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(response)));self.end_headers();self.wfile.write(response)
            def log_message(self,*args):pass
        http=ThreadingHTTPServer(('127.0.0.1',0),Fake);thread=threading.Thread(target=http.serve_forever,daemon=True);thread.start()
        try:
            provider='c'*32
            config=dict(name='Fake Images',base_url=f'http://127.0.0.1:{http.server_port}/v1',enabled=True,models=[dict(alias='image',kind='image',model_name='test-image')])
            with server.db() as con:con.execute('INSERT INTO model_providers VALUES(?,?,NULL,?)',(provider,json.dumps(config),time.time()))
            body=dict(request_id='request-1',prompt='Change the sky',operation='inpaint',image_id=self.file['id'],mask_id=self.file['id'],model=dict(provider_id=provider,model_alias='image'),confirmed=False)
            with self.assertRaises(ValueError):image_editor.enqueue(server,self.pid,body)
            body['confirmed']=True;jid=image_editor.enqueue(server,self.pid,body)
            self.assertEqual(image_editor.enqueue(server,self.pid,body),jid)
            with server.db() as con:job=dict(con.execute('SELECT * FROM jobs WHERE id=?',(jid,)).fetchone())
            server.run_job(job)
            self.assertEqual(len(calls),1);self.assertEqual(calls[0][0],'/v1/images/edits')
            self.assertIn(b'name="mask"',calls[0][1]);self.assertIn(b'name="image"',calls[0][1])
            self.assertNotIn(b'Authorization',calls[0][1])
            server.run_job(job)
            self.assertEqual(len(calls),1)
            result=image_editor.document(server,self.pid)
            self.assertEqual(result['tasks'][0]['status'],'complete')
            self.assertEqual(result['document']['layers'],[],'AI results must not overwrite the document')
            self.assertEqual(result['tasks'][0]['image']['id'],jid)
            body['request_id']='request-2';second=image_editor.enqueue(server,self.pid,body)
            with server.db() as con:
                con.execute("UPDATE jobs SET started=?,status='running' WHERE id=?",(time.time(),second))
                interrupted=dict(con.execute('SELECT * FROM jobs WHERE id=?',(second,)).fetchone())
            with self.assertRaisesRegex(ValueError,'请求已发送'):server.run_job(interrupted)
            self.assertEqual(len(calls),1,'An uncertain remote request must never be resubmitted automatically')
        finally:http.shutdown();http.server_close();thread.join()

    def test_moark_cards_configuration_and_chat_isolation(self):
        cards=[m for m in model_library.inventory(server,self.pid)['models'] if m['kind']=='image']
        self.assertEqual({m['name'] for m in cards},{'z-image-turbo','qwen-image-edit','qwen-image-layered'})
        self.assertTrue(all(not m['ready'] for m in cards))
        saved=moark_images.save(server,dict(updated=None,api_key='fixture-moark-key'))
        self.assertTrue(saved['has_api_key'])
        self.assertEqual(len(image_editor.models(server)['models']),3)
        with server.db() as con:
            settings=model_config.list_config(con)['settings']
            self.assertIsNone(settings['default'])
        inventory=model_library.inventory(server,self.pid)
        self.assertTrue(all(m['ready'] for m in inventory['models'] if m['kind']=='image'))
        self.assertNotIn('fixture-moark-key',json.dumps(inventory))
        self.assertNotIn('key_ref',json.dumps(inventory))
        with self.assertRaises(server.APIError):moark_images.save(server,dict(updated=None,api_key='stale'))
        kept=moark_images.save(server,dict(updated=saved['updated'],api_key=''))
        self.assertTrue(kept['has_api_key'])
        with server.db() as con:
            self.assertEqual(len(model_config.list_config(con)['providers']),1)
        cleared=moark_images.save(server,dict(updated=kept['updated'],clear_api_key=True))
        self.assertFalse(cleared['has_api_key'])

    def test_moark_operation_routing_and_all_layer_results_recover(self):
        calls=[];png=self.png
        transparent=server.DATA/'transparent.png'
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','color=c=blue@0.25:s=64x64,format=rgba','-frames:v','1','-threads','1',str(transparent)],check=True,capture_output=True)
        layer_png=transparent.read_bytes()
        class Fake(BaseHTTPRequestHandler):
            def do_POST(self):
                body=self.rfile.read(int(self.headers['Content-Length']));calls.append((self.path,body,self.headers.get('Authorization')))
                encoded=base64.b64encode(layer_png if self.path.endswith('/layers') else png).decode()
                data={'images':[dict(image=encoded,width=64,height=64,content_type='image/png') for _ in range(3)],'count':3} if self.path.endswith('/layers') else {'data':[{'b64_json':encoded}]}
                raw=json.dumps(data).encode();self.send_response(200);self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw)
            def log_message(self,*args):pass
        http=ThreadingHTTPServer(('127.0.0.1',0),Fake);thread=threading.Thread(target=http.serve_forever,daemon=True);thread.start()
        try:
            moark_images.save(server,dict(updated=None,api_key='fixture-key'))
            with server.db() as con:
                row=model_config.get_provider(con,moark_images.PROVIDER_ID);config=json.loads(row['config'])
                config['base_url']=f'http://127.0.0.1:{http.server_port}/v1'
                con.execute('UPDATE model_providers SET config=? WHERE id=?',(json.dumps(config),moark_images.PROVIDER_ID))
            for spec,operation,endpoint in zip(moark_images.MODELS,['generate','edit','layers'],['generations','edits','layers']):
                body=dict(request_id=operation,prompt='' if operation=='layers' else 'A blue sky',operation=operation,layers=3,
                          image_id=self.file['id'],model=dict(provider_id=moark_images.PROVIDER_ID,model_alias=spec['name']),confirmed=True)
                with self.assertRaisesRegex(ValueError,'不支持'):
                    image_editor.enqueue(server,self.pid,dict(body,operation='inpaint',prompt='Edit sky'))
                jid=image_editor.enqueue(server,self.pid,body)
                with server.db() as con:job=dict(con.execute('SELECT * FROM jobs WHERE id=?',(jid,)).fetchone())
                server.run_job(job);server.run_job(job)
                self.assertEqual(calls[-1][0],'/v1/images/'+endpoint)
                self.assertEqual(calls[-1][2],'Bearer fixture-key')
                if operation=='generate':self.assertEqual(json.loads(calls[-1][1])['model'],'z-image-turbo')
                if operation=='edit':self.assertIn(b'Qwen-Image-Edit',calls[-1][1]);self.assertIn(b'name="image"',calls[-1][1])
                if operation=='layers':
                    self.assertIn(b'name="layers"',calls[-1][1]);self.assertNotIn(b'name="prompt"',calls[-1][1])
                    task=image_editor.document(server,self.pid)['tasks'][0]
                    self.assertEqual(len(task['images']),3)
                    self.assertEqual(len({f['id'] for f in task['images']}),3)
                    self.assertEqual(task['image'],task['images'][0])
                    with server.db() as con:path=image_editor.file_row(con,self.pid,task['images'][0]['id'])['path']
                    alpha=subprocess.check_output(['ffmpeg','-v','error','-i',path,'-vf','alphaextract','-f','rawvideo','pipe:1'])
                    self.assertTrue(0<alpha[0]<255,'Layer transparency must survive PNG normalization')
            self.assertEqual(len(calls),3,'Recovery must reuse cached results without repeating remote calls')
            self.assertEqual(len(image_editor.library(server,self.pid)['files']),6)
            self.assertEqual(image_editor.document(server,self.pid)['document']['layers'],[])
        finally:http.shutdown();http.server_close();thread.join()

    def test_result_url_download_does_not_forward_api_key(self):
        class Response:
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def read(self,limit):return self.png
        response=Response();response.png=self.png
        with patch('studio.image_editor.socket.getaddrinfo',return_value=[(2,1,6,'',('8.8.8.8',443))]),patch('studio.image_editor.urllib.request.build_opener') as opener:
            opener.return_value.open.return_value=response
            self.assertEqual(image_editor.result_bytes('https://assets.moark.com/result.png'),self.png)
            request=opener.return_value.open.call_args.args[0]
            self.assertFalse(request.has_header('Authorization'))
        with self.assertRaises(ValueError):image_editor.result_bytes('http://127.0.0.1/private')
        with self.assertRaises(ValueError):image_editor.result_bytes('invalid!base64')

if __name__=='__main__':unittest.main()
