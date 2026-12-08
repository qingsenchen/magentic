"""Image chat tools cannot edit video projects or bypass revision/approval checks."""
import json
import tempfile
import time
import unittest
from unittest.mock import patch
from pathlib import Path
from studio import image_editor, server
from studio.harness.kernel import boot
from studio.plugins import loop


class ImageChatTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.old=server.DATA,getattr(server,'HARNESS',None)
        server.DATA=Path(self.temp.name);server.initialize();server.HARNESS=boot(server)
        self.pid='a'*32
        with server.db() as con:
            self.video=con.execute('SELECT id FROM projects LIMIT 1').fetchone()['id']
            con.execute('INSERT INTO projects(id,name,scenes_json,revision,updated,project_type) VALUES(?,?,?,0,?,?)',(self.pid,'Canvas','[]',time.time(),'image'))
        image_editor.document(server,self.pid)

    def tearDown(self):
        server.HARNESS.close();server.DATA,server.HARNESS=self.old;self.temp.cleanup()

    def call(self,name,args,run_id=None):
        return server.HARNESS.execute(name,args,dict(project_id=self.pid,run_id=run_id))

    def add_text(self):
        return self.call('add_image_text',dict(image_revision=0,text='Title',x=10,y=20,width=300,height=100))

    def test_edits_revisions_context_and_project_isolation(self):
        self.add_text();view=self.call('get_project',{})
        self.assertEqual(view['image_revision'],1);self.assertNotIn('scenes',view)
        layer=view['layers'][0]
        self.call('update_image_layer',dict(image_revision=1,layer_id=layer['id'],text='Updated',opacity=.5,x=55))
        with self.assertRaises(server.APIError):self.call('update_image_layer',dict(image_revision=1,layer_id=layer['id'],text='Stale'))
        self.assertEqual(self.call('get_image_document',{})['layers'][0]['text'],'Updated')
        for name,args in [('add_scene',dict(title='Wrong',prompt='Wrong',revision=0)),('generate_scenes',dict(scene_ids=[],revision=0)),('propose_production',dict(title='X',summary='',mode='append',story={'markdown':''},shots=[],revision=0))]:
            with self.assertRaisesRegex(ValueError,'项目类型'):self.call(name,args,'run')
        with self.assertRaisesRegex(ValueError,'项目类型'):
            server.HARNESS.execute('get_image_document',{},dict(project_id=self.video))
        context=server.HARNESS.service('image_chat')['snapshot'](self.pid)
        ref=server.HARNESS.service('references').resolve(context,[dict(kind='image_layer',id=layer['id'])])
        self.assertEqual(ref[0]['title'],'Title')
        with self.assertRaises(ValueError):server.HARNESS.service('references').resolve(context,[dict(kind='image_layer',id='foreign')])

    def test_delete_requires_one_time_ui_approval_and_checks_document_revision(self):
        self.add_text();layer=self.call('get_image_document',{})['layers'][0]['id']
        args=dict(image_revision=1,layer_id=layer)
        card=self.call('delete_image_layer',args,'run')
        self.assertEqual(card['status'],'awaiting_confirmation');self.assertEqual(len(self.call('get_image_document',{})['layers']),1)
        service=server.HARNESS.service('production')
        self.call('set_image_canvas',dict(image_revision=1,width=800))
        with self.assertRaises(server.APIError):service.decide(self.pid,card['approval_id'],dict(decision='approve',revision=0))
        service.decide(self.pid,card['approval_id'],dict(decision='reject',revision=0))
        card=self.call('delete_image_layer',dict(image_revision=2,layer_id=layer),'run2')
        service.decide(self.pid,card['approval_id'],dict(decision='approve',revision=0))
        self.assertEqual(self.call('get_image_document',{})['layers'],[])
        with self.assertRaises(server.APIError):service.decide(self.pid,card['approval_id'],dict(decision='approve',revision=0))

    def test_generation_only_prepares_review_and_never_queues(self):
        result=self.call('prepare_image_edit',dict(prompt='Change sky',operation='inpaint'),'run')
        self.assertEqual(result['status'],'requires_image_review')
        with server.db() as con:self.assertEqual(con.execute('SELECT count(*) FROM jobs WHERE project_id=?',(self.pid,)).fetchone()[0],0)

    def test_image_targets_resolve_in_project_and_are_checked_before_review(self):
        self.add_text()
        layer=self.call('get_image_document',{})['layers'][0]['id']
        material=image_editor.register(server,self.pid,server.DATA/'fixture.png',640,480,'Material')
        view=self.call('get_image_document',{})
        registry=server.HARNESS.service('references')
        refs=registry.resolve(view,[dict(kind='image_material',id=material['id']),dict(kind='image_canvas',id=self.pid)])
        self.assertEqual(refs[0]['snapshot'],dict(id=material['id'],name='Material',width=640,height=480))
        self.assertNotIn('path',json.dumps(refs))
        for kind,identity in [('image_layer',layer),('image_material',material['id']),('canvas',None)]:
            args=dict(prompt='',operation='layers',source_kind=kind)
            if identity:args['source_id']=identity
            result=self.call('prepare_image_edit',args)
            self.assertEqual(result['image_edit_request']['source_kind'],kind)
        for kind in ('image_layer','image_material'):
            with self.assertRaisesRegex(ValueError,'不属于当前项目'):
                self.call('prepare_image_edit',dict(prompt='Style',operation='edit',source_kind=kind,source_id='foreign'))
            with self.assertRaises(ValueError):registry.resolve(view,[dict(kind=kind,id='foreign')])
        harness=server.HARNESS
        owner,models=harness.services['models']
        class FakeModels:
            def resolve(self,con,role):return {},{},'fake'
        harness.services['models']=(owner,FakeModels())
        try:
            with patch.object(loop.threading,'Thread'):
                run_id=loop.submit(server,self.pid,dict(message='Edit the material',revision=0,image_revision=1,
                    selected_layer=layer,references=[dict(kind='image_material',id=material['id'])]))
            current,_=harness.service('sessions').load(self.pid,run_id)
            self.assertEqual([(r['kind'],r['id']) for r in json.loads(current['references_json'])],[('image_material',material['id'])])
        finally:harness.services['models']=(owner,models)
        image_editor.remove_material(server,self.pid,material['id'])
        with self.assertRaises(ValueError):registry.resolve(self.call('get_image_document',{}),[dict(kind='image_material',id=material['id'])])
        with server.db() as con:self.assertEqual(con.execute('SELECT count(*) FROM jobs WHERE project_id=?',(self.pid,)).fetchone()[0],0)

    def test_loop_receives_image_context_and_filtered_tools_and_streams_edits(self):
        self.add_text()
        harness=server.HARNESS;sessions=harness.service('sessions')
        with server.db() as con:run_id=sessions.create(con,self.pid,'Move the title','art',None,'fake')
        owner,models=harness.services['models'];calls=[]
        class Fake:
            def request(fake,row,model,messages,tools,on_delta):
                calls.append((messages.copy(),tools))
                names={s['function']['name'] for s in tools}
                self.assertIn('update_image_layer',names);self.assertNotIn('generate_scenes',names);self.assertNotIn('set_timeline',names)
                if len(calls)==1:
                    context=json.loads(next(m['content'].split('：',1)[1] for m in messages if m['role']=='system' and m['content'].startswith('当前项目')))
                    layer=context['project']['layers'][0]
                    message=dict(content=None,tool_calls=[dict(id='tool1',type='function',function=dict(name='update_image_layer',arguments=json.dumps(dict(image_revision=1,layer_id=layer['id'],x=90))))])
                else:
                    on_delta('位置已更新');message=dict(content='位置已更新')
                return dict(choices=[dict(message=message,finish_reason='stop')])
        harness.services['models']=(owner,Fake())
        try:loop.run(server,self.pid,run_id,{}, {})
        finally:harness.services['models']=(owner,models)
        with server.db() as con:history=sessions.history(con,self.pid)['runs'][0]
        self.assertEqual(history['status'],'complete');self.assertEqual(self.call('get_image_document',{})['layers'][0]['x'],90)
        self.assertTrue(any(e['kind']=='assistant' and e['content']['text']=='位置已更新' for e in history['events']))

if __name__=='__main__':unittest.main()
