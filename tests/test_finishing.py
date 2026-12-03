"""Real SRT import, audio mix, portrait render and portable bundle restore."""
import io
import array
import json
import math
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path
import test_integration
from studio import finishing


class FinishingTest(test_integration.StudioTest):
    test_01_generation_trim_mute_export = None
    test_02_upload_video_without_audio_and_export = None
    test_03_revision_validation_and_same_origin = None
    test_04_provider_does_not_use_shell = None
    test_05_multiple_clip_order_audio_and_mute = None
    test_06_model_provider_configuration_and_agent_bindings = None
    test_07_agent_tool_loop_persistence_scope_and_errors = None

    def test_subtitles_mix_output_and_bundle(self):
        p = self.new_project('带字幕与配乐')
        pid=p['id']; sid=p['scenes'][0]['id'];p['scenes'][0]['prompt']='render test';p=self.save(p)
        queued=self.request('POST',f'/api/projects/{pid}/generate',{'scene_ids':[sid]})[1]
        p=self.wait_jobs(pid,queued['job_ids'])['project']
        route=f'/api/projects/{pid}/finishing'
        srt='1\n00:00:00,200 --> 00:00:01,500\nHello 字幕 {\\pos(0,0)}\n\n2\n00:00:02,000 --> 00:00:03,000\nSecond line\n'
        code,data=self.request('POST',route+'/subtitles',{'revision':p['revision'],'text':srt})
        self.assertEqual(code,200,data);p=data['project']
        self.assertEqual(p['finishing']['subtitles'][0]['text'],'Hello 字幕 {\\pos(0,0)}')
        self.assertEqual(self.request('POST',route+'/subtitles',{'revision':p['revision']-1,'text':srt})[0],409)
        # A non-mutating parse lets the editor import over an unsaved empty row.
        before=p['revision']
        self.assertEqual(self.request('POST',route+'/parse-subtitles',{'text':srt})[0],200)
        self.assertEqual(self.request('GET',route)[1]['revision'],before)
        sound=self.data/'music.wav'
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','sine=frequency=440:duration=2','-y',str(sound)],check=True)
        code,asset=self.request('POST',route+'/sound-upload',sound.read_bytes(),{'Content-Type':'application/octet-stream','X-File-Name':'music.wav'})
        self.assertEqual(code,201,asset)
        self.assertEqual(self.request('POST',route+'/sound-upload',b'invalid',{'Content-Type':'application/octet-stream'})[0],400)
        value=p['finishing'];value['output'].update(width=180,height=320,fps=30,burn_subtitles=True,fit='cover')
        value['sounds']=[dict(id='music-1',asset_id=asset['id'],start=.5,trim_start=0,trim_end=2,volume=.2,fade_in=.3,fade_out=.3,muted=False)]
        code,data=self.request('PUT',route,{'revision':p['revision'],'finishing':value})
        self.assertEqual(code,200,data);p=data['project']
        code,job=self.request('POST',f'/api/projects/{pid}/export',{})
        self.assertEqual(code,202,job);ready=self.wait_jobs(pid,job['job_ids'])
        video=self.data/'media'/f'{job["job_ids"][0]}.mp4'
        info=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-show_format','-of','json',str(video)]))
        picture=next(s for s in info['streams'] if s['codec_type']=='video')
        self.assertEqual((picture['width'],picture['height'],picture['r_frame_rate']),(180,320,'30/1'))
        self.assertAlmostEqual(float(info['format']['duration']),5,delta=.1)
        def frame_at(second):
            return subprocess.check_output(['ffmpeg','-v','error','-ss',str(second),'-i',str(video),'-frames:v','1','-vf','crop=180:90:0:230','-pix_fmt','gray','-f','rawvideo','-'])
        captioned, plain = frame_at(.8), frame_at(3.5)
        # The static demo background has no change here. A visible difference
        # verifies actual subtitle pixels, beyond checking encoder metadata.
        self.assertGreater(sum(abs(a-b)>30 for a,b in zip(captioned,plain)),100)
        pcm=array.array('f')
        pcm.frombytes(subprocess.check_output(['ffmpeg','-v','error','-i',str(video),'-vn','-ac','1','-ar','48000','-f','f32le','-']))
        def rms(start,end):
            samples=pcm[round(start*48000):round(end*48000)]
            return math.sqrt(sum(v*v for v in samples)/len(samples))
        self.assertGreater(rms(1.2,1.3),.005)
        self.assertLess(rms(.51,.54),rms(1.2,1.3)*.3)
        self.assertLess(rms(2.46,2.49),rms(1.2,1.3)*.3)
        # The snapshot is not changed by later settings edits.
        value['output']['width']=320;value['output']['height']=180
        self.assertEqual(self.request('PUT',route,{'revision':p['revision'],'finishing':value})[0],200)
        other=self.new_project('another')
        self.assertEqual(self.request('PUT',f'/api/projects/{other["id"]}/finishing',{'revision':other['revision'],'finishing':value})[0],400)
        # Export includes pinned shared character histories and voice dependencies,
        # but leaves unrelated shared assets in the original workspace.
        _, voice=self.request('POST','/api/voices/upload',sound.read_bytes(),{'Content-Type':'application/octet-stream'})
        _, character=self.request('POST',f'/api/projects/{pid}/assets',dict(kind='character',name='小林',scope='library',metadata=dict(biography='# 小林\n\n独立角色小传',voice_id=voice['id'])))
        self.assertIn('version_id',character,character)
        self.request('POST',f'/api/projects/{pid}/assets',dict(kind='character',name='不相关角色',scope='library'))
        p=self.request('GET',f'/api/state?project={pid}')[1]['project']
        code,bound=self.request('PUT',f'/api/projects/{pid}/scenes/{sid}/bindings',dict(revision=p['revision'],binding=dict(characters=[dict(version_id=character['version_id'])])))
        self.assertEqual(code,200,bound)
        code,bundle=self.request('GET',f'/api/projects/{pid}/bundle')
        self.assertEqual(code,200)
        with zipfile.ZipFile(io.BytesIO(bundle)) as archive:
            manifest=json.loads(archive.read('project.json'))
            self.assertNotIn('credentials',archive.namelist())
            self.assertFalse(any(str(self.data) in row.get('path','') for rows in manifest['tables'].values() for row in rows))
            self.assertNotIn('不相关角色',[row['name'] for row in manifest['tables']['library_assets']])
        code,restored=self.request('POST','/api/projects/import-bundle',bundle,{'Content-Type':'application/octet-stream'})
        self.assertEqual(code,201,restored)
        restored=restored['project'];self.assertNotEqual(restored['id'],pid)
        self.assertEqual(restored['finishing']['subtitles'][0]['text'],p['finishing']['subtitles'][0]['text'])
        self.assertNotEqual(restored['finishing']['sounds'][0]['asset_id'],asset['id'])
        self.assertEqual(restored['scenes'][0]['title'],p['scenes'][0]['title'])
        chars=[a for a in restored['assets'] if a['name']=='小林']
        self.assertTrue(any(a['versions'][0]['metadata'].get('biography')=='# 小林\n\n独立角色小传' and a['versions'][0]['metadata']['voice_id']!=voice['id'] for a in chars))
        code,job=self.request('POST',f'/api/projects/{restored["id"]}/export',{})
        self.assertEqual(code,202,job);self.wait_jobs(restored['id'],job['job_ids'])
        # Zip entries are never extracted into caller-controlled paths.
        bad=io.BytesIO()
        with zipfile.ZipFile(bad,'w') as archive:archive.writestr('../escape','oops')
        self.assertEqual(self.request('POST','/api/projects/import-bundle',bad.getvalue(),{'Content-Type':'application/octet-stream'})[0],400)
        forged=io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(bundle)) as original, zipfile.ZipFile(forged,'w') as archive:
            changed=json.loads(original.read('project.json'))
            changed['tables']['library_files'][0]['sha256']='0'*64
            for name in original.namelist():archive.writestr(name,json.dumps(changed).encode() if name=='project.json' else original.read(name))
        self.assertEqual(self.request('POST','/api/projects/import-bundle',forged.getvalue(),{'Content-Type':'application/octet-stream'})[0],400)

    def test_vtt_and_validation(self):
        cues=finishing.parse_subtitles('WEBVTT\n\n00:00.100 --> 00:01.500\nOne\n',lambda:'cue-1')
        self.assertEqual(cues[0]['start'],.1)
        self.assertIn('00:00:00,100',finishing.subtitle_text(cues))
        for value in ({'width':181},{'fps':29},{'width':float('nan')},{'burn_subtitles':'yes'}):
            with self.assertRaises(ValueError):finishing.output_settings(value)


class FinishingPluginTest(unittest.TestCase):
    def test_independent_tools_and_stale_revision(self):
        from studio import server
        from studio.harness.kernel import boot
        original=server.DATA
        with tempfile.TemporaryDirectory() as temp:
            try:
                server.DATA=Path(temp)
                server.initialize()
                with server.db() as con:pid=con.execute('SELECT id FROM projects').fetchone()['id']
                harness=boot(server)
                context={'project_id':pid}
                value=harness.execute('get_finishing',{},context)
                updated=harness.execute('set_output_settings',dict(revision=value['revision'],output=dict(width=1080,height=1920)),context)
                self.assertEqual(updated['finishing']['output']['height'],1920)
                with self.assertRaises(server.APIError):harness.execute('set_subtitles',dict(revision=value['revision'],subtitles=[]),context)
                updated=harness.execute('import_subtitles',dict(revision=updated['revision'],text='1\n00:00:00,100 --> 00:00:01,000\n无须故事方案\n'),context)
                self.assertEqual(updated['finishing']['subtitles'][0]['text'],'无须故事方案')
                harness.close()
            finally:server.DATA=original
