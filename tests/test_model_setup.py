"""First-save chat readiness and preservation of explicit model choices."""
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

from studio import model_config


class ModelSetupTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.data = Path(self.temp.name)
        self.con = sqlite3.connect(':memory:')
        self.con.row_factory = sqlite3.Row
        model_config.initialize(self.con)

    def tearDown(self):
        self.con.close()
        self.temp.cleanup()

    def settings(self):
        return json.loads(self.con.execute('SELECT config FROM agent_model_settings').fetchone()[0])

    def save(self, models, **kwargs):
        return model_config.save(self.con, self.data, {
            'name': 'Test provider', 'preset': 'custom', 'base_url': 'http://127.0.0.1:8000/v1',
            'models': models, **kwargs,
        })

    def test_first_provider_is_ready_without_a_second_settings_request(self):
        identity = self.save([{'alias': 'reasoner', 'model_name': 'reasoner', 'is_reasoning': True},
                              {'alias': 'chat', 'model_name': 'chat'}])
        self.assertEqual(self.settings()['default'], {'provider_id': identity, 'model_alias': 'chat'})

    def test_additional_provider_preserves_default_and_specialist(self):
        identity = self.save([{'alias': 'chat', 'model_name': 'chat'}])
        choice = {'provider_id': identity, 'model_alias': 'chat'}
        model_config.save_settings(self.con, {'default': choice, 'roles': {'writer': choice}})
        self.save([{'alias': 'other', 'model_name': 'other'}], name='Another provider')
        self.assertEqual(self.settings()['default'], choice)
        self.assertEqual(self.settings()['roles']['writer'], choice)

    def test_empty_provider_becomes_ready_only_after_a_model_is_saved(self):
        identity = self.save([])
        self.assertIsNone(self.settings()['default'])
        old = model_config.public(model_config.get_provider(self.con, identity))
        model_config.save(self.con, self.data, {**old, 'models': [{'alias': 'chat', 'model_name': 'chat'}]}, identity)
        self.assertEqual(self.settings()['default'], {'provider_id': identity, 'model_alias': 'chat'})

    def test_disabled_provider_is_not_selected_for_chat(self):
        self.save([{'alias': 'chat', 'model_name': 'chat'}], enabled=False)
        self.assertIsNone(self.settings()['default'])

    def test_image_provider_is_not_selected_for_chat_or_roles(self):
        identity=self.save([{'alias':'image','model_name':'fixture-image','kind':'image'}])
        self.assertIsNone(self.settings()['default'])
        with self.assertRaises(ValueError):
            model_config.save_settings(self.con,{'default':{'provider_id':identity,'model_alias':'image'}})
        self.assertEqual(model_config.public(model_config.get_provider(self.con,identity))['models'][0]['kind'],'image')

    def test_changing_text_model_to_image_clears_chat_bindings(self):
        identity=self.save([{'alias':'chat','model_name':'chat'}])
        choice={'provider_id':identity,'model_alias':'chat'}
        model_config.save_settings(self.con,{'default':choice,'roles':{'planner':choice}})
        old=model_config.public(model_config.get_provider(self.con,identity))
        model_config.save(self.con,self.data,{**old,'models':[{'alias':'chat','model_name':'image','kind':'image'}]},identity)
        self.assertIsNone(self.settings()['default'])
        self.assertIsNone(self.settings()['roles']['planner'])
