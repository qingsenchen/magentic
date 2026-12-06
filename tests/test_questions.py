"""UI choice checkpoints are durable and never authorize project changes by text."""
from pathlib import Path
import tempfile
import unittest

from studio import server
from studio.harness.kernel import boot


class UserQuestionTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.old_data=server.DATA;self.old_harness=getattr(server,'HARNESS',None)
        server.DATA=Path(self.temp.name);server.initialize();server.HARNESS=boot(server)
        with server.db() as con:self.project=server.project(con,con.execute('SELECT id FROM projects LIMIT 1').fetchone()['id'])
        self.service=server.HARNESS.service('production')
        self.options=[dict(label='移出剪辑',description='保留镜头与提示词'),dict(label='删除镜头',description='从故事和剪辑中移除')]

    def tearDown(self):
        server.HARNESS.close();server.HARNESS=self.old_harness;server.DATA=self.old_data;self.temp.cleanup()

    def ask(self):return self.service.ask(self.project['id'],self.project['revision'],'如何处理未生成的镜头？',self.options,'test-run')['approval_id']

    def test_choice_is_persisted_without_executing_or_modifying_project(self):
        aid=self.ask();identity=self.project['id'];revision=self.project['revision']
        self.assertEqual(self.service.state(identity)['approvals'][0]['status'],'pending')
        with self.assertRaises(ValueError):self.service.decide(identity,aid,dict(decision='approve',revision=revision))
        result=self.service.decide(identity,aid,dict(decision='approve',revision=revision,option_index=0,answer='只处理没有素材的镜头'))
        self.assertEqual(result['answer'],'移出剪辑；只处理没有素材的镜头')
        self.assertEqual(result['status'],'answered')
        with server.db() as con:
            self.assertEqual(server.project(con,identity)['revision'],revision)
            self.assertEqual(con.execute('SELECT count(*) FROM jobs').fetchone()[0],0)
        self.assertEqual(self.service.state(identity)['approvals'][0]['result'],result)
        with self.assertRaises(server.APIError):self.service.decide(identity,aid,dict(decision='approve',revision=revision,option_index=1))

    def test_pending_choice_blocks_agent_edits_until_explicit_ui_decision(self):
        aid=self.ask()
        result=server.HARNESS.execute('rename_project',dict(name='不应改动',revision=self.project['revision']),dict(project_id=self.project['id'],run_id='test-run'))
        self.assertEqual(result['approval_id'],aid)
        self.assertEqual(result['status'],'awaiting_confirmation')
        with server.db() as con:self.assertEqual(server.project(con,self.project['id'])['name'],self.project['name'])
        self.service.decide(self.project['id'],aid,dict(decision='reject',revision=self.project['revision']))
        self.assertEqual(self.service.state(self.project['id'])['approvals'][0]['status'],'rejected')

    def test_stale_question_cannot_be_applied_to_modified_project(self):
        aid=self.ask()
        with server.db() as con:
            p=server.project(con,self.project['id']);p['name']='最新项目';server.update_project(con,p['id'],p)
        with self.assertRaises(server.APIError):self.service.decide(p['id'],aid,dict(decision='approve',revision=p['revision']+1,option_index=0))
        self.assertEqual(self.service.state(p['id'])['approvals'][0]['status'],'pending')
