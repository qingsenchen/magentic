"""Image document isolation, portable projects and at-most-once fake Images API."""
import base64
import json
from pathlib import Path
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from studio import image_editor, project_bundle, server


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

if __name__=='__main__':unittest.main()
