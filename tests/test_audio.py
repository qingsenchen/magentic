"""Dialogue API and real FFmpeg mixing, using an explicit synthetic speech adapter."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
import test_integration


class DialogueTest(test_integration.StudioTest):
    # Reuse HTTP helpers without duplicating the video suite.
    test_01_generation_trim_mute_export = None
    test_02_upload_video_without_audio_and_export = None
    test_03_revision_validation_and_same_origin = None
    test_04_provider_does_not_use_shell = None
    test_05_multiple_clip_order_audio_and_mute = None
    test_06_model_provider_configuration_and_agent_bindings = None
    test_07_agent_tool_loop_persistence_scope_and_errors = None

    @classmethod
    def setUpClass(cls):
        old = os.environ.get('STORY_TTS_PROVIDER')
        os.environ['STORY_TTS_PROVIDER'] = 'demo'
        try:
            super().setUpClass()
        finally:
            if old is None: os.environ.pop('STORY_TTS_PROVIDER')
            else: os.environ['STORY_TTS_PROVIDER'] = old

    def test_dialogue_upload_generation_revision_and_mixed_export(self):
        p = self.new_project('对白混音')
        ref = self.data / 'voice.wav'
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','sine=frequency=300:duration=2',str(ref)],check=True)
        code, voice = self.request('POST','/api/voices/upload',ref.read_bytes(),
                                 {'Content-Type':'application/octet-stream','X-File-Name':'reference.wav'})
        self.assertEqual(code,201,voice)
        self.assertEqual(self.request('GET','/voices/'+voice['id'])[0],200)
        self.assertEqual(self.request('POST','/api/voices/upload',b'invalid',{'Content-Type':'application/octet-stream'})[0],400)
        c = dict(id='dialogue-one',title='旁白',text='你好世界',voice_id=voice['id'],language='ZH',
                 start=1,trim_start=0,trim_end=2,volume=.5,muted=False,asset_id=None)
        # Same save transaction as scenes keeps project revision and audio edits consistent.
        p['audio_clips']=[c]
        p['scenes'][0].update(prompt='test',muted=True)
        p = self.save(p)
        code, queued = self.request('POST',f'/api/projects/{p["id"]}/audio/generate',{'revision':p['revision'],'clip_ids':[c['id']]})
        self.assertEqual(code,202,queued)
        changed = json.loads(json.dumps(p));changed['audio_clips'][0]['text']='改写'
        self.assertEqual(self.request('PUT',f'/api/projects/{p["id"]}',changed)[0],409)
        ready = self.wait_jobs(p['id'],queued['job_ids']);p=ready['project'];c=p['audio_clips'][0]
        import time
        for _ in range(50):
            stats = self.request('GET','/api/usage?kind=audio&project_id='+p['id'])[1]
            if stats['records'] and stats['records'][0]['status']=='complete': break
            time.sleep(.05)
        self.assertEqual(stats['summary']['requests'], 1)
        self.assertAlmostEqual(stats['summary']['output_audio_seconds'], c['asset']['duration'], places=3)
        self.assertAlmostEqual(stats['records'][0]['input_audio_seconds'], voice['duration'], places=3)
        self.assertTrue(c['asset']['waveform']);self.assertEqual(c['asset']['language'],'ZH')
        code, part = self.request('GET','/audio/'+c['asset_id'],headers={'Range':'bytes=0-99'})
        self.assertEqual(code,206);self.assertEqual(len(part),100)
        other=self.new_project();other['audio_clips']=[dict(c)]
        self.save(other,400)
        stale=dict(p);stale['revision']-=1
        self.save(stale,409)
        code, queued=self.request('POST',f'/api/projects/{p["id"]}/generate',{'scene_ids':[p['scenes'][0]['id']]})
        p=self.wait_jobs(p['id'],queued['job_ids'])['project']
        # Generation resets video mute; set mute for an isolated dialogue mix measurement.
        p['scenes'][0]['muted']=True
        p=self.save(p)
        code, queued=self.request('POST',f'/api/projects/{p["id"]}/export',{})
        self.assertEqual(code,202,queued)
        state=self.wait_jobs(p['id'],queued['job_ids'])
        output=self.data/'dialogue-export.mp4'
        output.write_bytes(self.request('GET','/media/'+queued['job_ids'][0])[1])
        def rms(start):
            import array,math
            raw=subprocess.check_output(['ffmpeg','-v','error','-ss',str(start),'-i',str(output),'-t','0.2','-ac','1','-f','s16le','-'])
            values=array.array('h',raw)
            return math.sqrt(sum(v*v for v in values)/len(values))
        self.assertLess(rms(.3),10)
        self.assertGreater(rms(1.2),300)
        self.assertLess(rms(3),10)
        p=state['project'];p['audio_clips'][0]['language']='EN';p=self.save(p)
        self.assertEqual(self.request('POST',f'/api/projects/{p["id"]}/export',{})[0],400)
        p['audio_clips'][0].update(language='ZH',start=5);p=self.save(p)
        self.assertEqual(self.request('POST',f'/api/projects/{p["id"]}/export',{})[0],400)
        p['audio_clips'][0]['muted']=True;p=self.save(p)
        self.assertEqual(self.request('POST',f'/api/projects/{p["id"]}/export',{})[0],202)

    def test_default_provider_and_dialogue_plugin(self):
        from studio import audio
        from types import SimpleNamespace
        settings=dict(tts_provider='indextts2.5',tts_script='',tts_python=sys.executable,indextts_repo='/missing',indextts_models='/missing')
        status=audio.status(SimpleNamespace(SETTINGS=settings))
        self.assertFalse(status['ready']);self.assertEqual(status['provider'],'indextts2.5')
        code, plugins=self.request('GET','/api/agent/plugins')
        tools=next(p['tools'] for p in plugins['plugins'] if p['id']=='dialogue-workspace')
        self.assertIn('generate_dialogue',tools)


class DialoguePluginTest(unittest.TestCase):
    def test_tools_share_revision_and_project_validation(self):
        from studio import server
        from studio.harness.kernel import boot
        original = server.DATA
        with tempfile.TemporaryDirectory() as temp:
            try:
                server.DATA=Path(temp)
                server.initialize()
                with server.db() as con:
                    identity=con.execute('SELECT id FROM projects').fetchone()['id']
                harness=boot(server)
                context={'project_id':identity}
                first=harness.execute('get_dialogue',{},context)
                added=harness.execute('add_dialogue',dict(title='角色对白',text='你好',revision=first['revision'],start=1),context)
                cid=added['audio_clips'][0]['id']
                self.assertEqual(added['revision'],first['revision']+1)
                with self.assertRaises(server.APIError):
                    harness.execute('update_dialogue',dict(clip_id=cid,revision=first['revision'],volume=.5),context)
                updated=harness.execute('update_dialogue',dict(clip_id=cid,revision=added['revision'],volume=.5),context)
                self.assertEqual(updated['audio_clips'][0]['volume'],.5)
                with self.assertRaises(ValueError):
                    harness.execute('update_dialogue',dict(clip_id='other-project',revision=updated['revision'],volume=1),context)
                removed=harness.execute('delete_dialogue',dict(clip_id=cid,revision=updated['revision']),context)
                self.assertEqual(removed['audio_clips'],[])
                harness.close()
            finally:
                server.DATA=original
