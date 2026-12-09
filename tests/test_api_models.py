"""Provider-specific adapter gates and frozen generation connection snapshots."""
import json
from pathlib import Path
import tempfile
import unittest
from studio import server, model_config, model_adapters, model_library, api_models, image_editor


class AdapterTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.old=server.DATA,server.LOCAL_MODELS,dict(server.SETTINGS)
        server.DATA=Path(self.temp.name);server.LOCAL_MODELS={};server.SETTINGS['provider']='demo';server.initialize()
        with server.db() as con:self.pid=con.execute('SELECT id FROM projects').fetchone()[0]

    def tearDown(self):
        server.DATA,server.LOCAL_MODELS,server.SETTINGS=self.old;self.temp.cleanup()

    def connection(self,preset='moark',**extra):
        with server.db() as con:
            return model_config.save(con,server.DATA,dict(name='Fixture',preset=preset,
                base_url='http://127.0.0.1:9999/v1',api_key='fixture-key',**extra))

    def test_same_model_different_provider_and_forged_ids_are_rejected(self):
        self.connection('custom',models=[dict(alias='fake',model_name='MiniMax-H3',kind='image')])
        self.assertFalse([m for m in model_library.inventory(server,self.pid)['models'] if m['source']=='api'])
        self.assertEqual(image_editor.models(server)['models'],[])
        moark=self.connection()
        models=[m for m in model_library.inventory(server,self.pid)['models'] if m['source']=='api']
        self.assertEqual(len(models),4)
        self.assertEqual({m['adapter_id'] for m in models},{s.id for s in model_adapters.ADAPTERS if s.vendor=='moark'})
        openai=self.connection('openai')
        with server.db() as con:
            with self.assertRaisesRegex(ValueError,'未适配'):api_models.resolve(con,api_models.identity(openai,'moark-h3'))
            with self.assertRaisesRegex(ValueError,'未适配'):model_adapters.require(dict(preset='openai'),'Qwen-Image-Edit','image')
        self.assertEqual(len(image_editor.models(server)['models']),4)
        serialized=json.dumps(model_library.inventory(server,self.pid))
        self.assertNotIn('fixture-key',serialized);self.assertNotIn('key_ref',serialized)

    def test_shared_connection_options_and_queued_snapshot_survive_changes(self):
        provider=self.connection();identity=api_models.identity(provider,'moark-h3')
        with server.db() as con:
            api_models.save_options(con,identity,dict(duration_seconds=6,aspect_ratio='9:16'))
            p=server.project(con,self.pid)
            model_library.choose(server,con,self.pid,dict(revision=p['revision'],model_id=identity))
            jid=server.enqueue(self.pid,[p['scenes'][0]['id']],connection=con)[0]
            snapshot=json.loads(con.execute('SELECT snapshot FROM jobs WHERE id=?',(jid,)).fetchone()[0])
            self.assertEqual(snapshot['remote_video']['api_base'],'http://127.0.0.1:9999/v1')
            self.assertEqual(snapshot['remote_video']['provider_id'],provider)
            self.assertEqual(snapshot['remote_video']['duration_seconds'],6)
            old_ref=snapshot['remote_video']['key_ref']
            old=model_config.public(model_config.get_provider(con,provider))
            model_config.save(con,server.DATA,dict(old,base_url='http://127.0.0.1:8888/v1',api_key='replacement'),provider)
        with server.db() as con:
            model_config.cleanup_keys(con,server.DATA)
            self.assertTrue((server.DATA/'credentials'/old_ref).is_file())
            self.assertEqual(api_models.video(con,identity)['remote']['api_base'],'http://127.0.0.1:8888/v1')
            self.assertEqual(json.loads(con.execute('SELECT snapshot FROM jobs WHERE id=?',(jid,)).fetchone()[0]),snapshot)
            disabled=model_config.public(model_config.get_provider(con,provider))
            model_config.save(con,server.DATA,dict(disabled,enabled=False),provider)
            with self.assertRaisesRegex(ValueError,'启用'):api_models.video(con,identity)
        self.assertFalse(next(m for m in model_library.inventory(server,self.pid)['models'] if m['id']==identity)['ready'])

    def test_media_contracts_have_distinct_request_paths_and_fields(self):
        contracts=[model_adapters.image_request(model_adapters.get(name),operation,'prompt',3)
                   for name,operation in [('moark-z-image-turbo','generate'),('moark-qwen-image-edit','edit'),('moark-qwen-image-layered','layers')]]
        self.assertEqual([c[0] for c in contracts],['/images/generations','/images/edits','/images/layers'])
        self.assertEqual(contracts[-1][1],dict(model='qwen-image-layered',layers=3))
        with self.assertRaisesRegex(ValueError,'不支持'):
            model_adapters.image_request(model_adapters.get('moark-qwen-image-edit'),'inpaint','x',3)

    def test_text_storage_and_legacy_video_migration_are_idempotent(self):
        from studio import video_api
        provider=self.connection('deepseek')
        with server.db() as con:
            stored=json.loads(con.execute('SELECT config FROM model_providers WHERE id=?',(provider,)).fetchone()[0])
            self.assertNotIn('models',stored)
            self.assertEqual(len(model_config.public(model_config.get_provider(con,provider))['models']),2)
        video_api.save(server,dict(updated=None,api_key='old-video-key',configure_only=True))
        with server.db() as con:
            api_models.migrate(con)
            api_models.migrate(con)
            cards=[m for m in api_models.inventory(con) if m['kind']=='video']
            self.assertEqual(len(cards),1)
            self.assertTrue(cards[0]['ready'])
            row=model_config.get_provider(con,cards[0]['provider_id'])
            self.assertEqual(model_config.read_key(server.DATA,row),'old-video-key')
            con.execute('DELETE FROM model_providers WHERE id=?',(cards[0]['provider_id'],))
            api_models.migrate(con)
            self.assertEqual([m for m in api_models.inventory(con) if m['kind']=='video'],[])
            with self.assertRaises(ValueError):model_library.resolve(server,con,self.pid,'api:moark-h3')
