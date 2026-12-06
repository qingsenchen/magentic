"""Real media splitting, detached audio edits, revision guards and render output."""
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest

from studio import server, timeline, finishing, audio
from studio.harness.kernel import boot


class TimelineEditingTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.original_data=server.DATA
        self.original_harness=getattr(server,'HARNESS',None)
        server.DATA=Path(self.temp.name)
        server.initialize()
        server.HARNESS=boot(server)
        self.media=server.DATA/'media'/'source.mp4'
        subprocess.run(['ffmpeg','-v','error','-f','lavfi','-i','color=c=blue:s=160x96:r=24','-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','5','-c:v','libx264','-c:a','aac',str(self.media)],check=True)
        with server.db() as con:
            p=server.project(con,con.execute('SELECT id FROM projects LIMIT 1').fetchone()['id'])
            p['scenes']=p['scenes'][:1];p['timeline_order']=[p['scenes'][0]['id']]
            p['scenes'][0]['media_id']='source-media'
            con.execute('INSERT INTO media VALUES(?,?,?,?,?,?,?,?)',('source-media',p['id'],p['scenes'][0]['id'],str(self.media),None,5,p['scenes'][0]['prompt'],'42'))
            server.save_project(con,p)
        self.identity=p['id'];self.sid=p['scenes'][0]['id']
        self.hash=hashlib.sha256(self.media.read_bytes()).hexdigest()

    def tearDown(self):
        server.HARNESS.close();server.HARNESS=self.original_harness;server.DATA=self.original_data;self.temp.cleanup()

    def project(self):
        with server.db() as con:return server.project(con,self.identity)

    def body(self,**values):return dict(revision=self.project()['revision'],**values)

    def command(self, **values):
        return timeline.clipboard_action(server, self.identity, self.body(**values))

    def test_clipboard_preserves_snapshot_and_original_media(self):
        with server.db() as con:
            p = server.project(con,self.identity);p['scenes'][0].update(trim_start=1, trim_end=4, muted=True)
            server.update_project(con, self.identity, p)
        revision = self.project()['revision']
        self.command(operation='copy', kind='video', clip_id=self.sid)
        self.assertEqual(self.project()['revision'], revision)
        with server.db() as con:
            p = server.project(con,self.identity);p['scenes'][0]['trim_end']=3
            server.update_project(con,self.identity,p)
        result = self.command(operation='paste', before_scene_id=self.sid)
        p = self.project();copied = next(c for c in p['scenes'] if c['id']==result['clip_id'])
        self.assertEqual((copied['trim_start'],copied['trim_end'],copied['muted']), (1,4,True))
        self.assertNotEqual(copied['media_id'],'source-media')
        self.command(operation='delete',kind='video',clip_id=result['clip_id'])
        self.assertEqual(self.project()['timeline_order'],[self.sid])
        self.assertEqual(len(self.project()['scenes']),2)
        self.assertTrue(self.media.is_file())
        self.assertEqual(timeline.clipboard_state(server,self.identity),dict(available=True,kind='video'))

    def test_clipboard_cut_restores_identity_and_stale_request_is_atomic(self):
        with self.assertRaises(server.APIError):
            timeline.clipboard_action(server,self.identity,dict(revision=-1,operation='cut',kind='video',clip_id=self.sid))
        self.assertFalse(timeline.clipboard_state(server,self.identity)['available'])
        self.command(operation='cut',kind='video',clip_id=self.sid)
        self.assertEqual(self.project()['timeline_order'],[])
        result = self.command(operation='paste')
        self.assertEqual(result['clip_id'],self.sid)
        again = self.command(operation='paste')
        self.assertNotEqual(again['clip_id'],self.sid)
        with server.db() as con:self.assertEqual(con.execute('SELECT count(*) FROM jobs').fetchone()[0],0)
        self.assertEqual(hashlib.sha256(self.media.read_bytes()).hexdigest(),self.hash)

    def test_clipboard_handles_audio_and_subtitle_cuts(self):
        sound = timeline.detach_audio(server,self.identity,self.body(scene_id=self.sid))
        self.command(operation='cut',kind='sound',clip_id=sound)
        self.assertEqual(self.project()['finishing']['sounds'],[])
        self.command(operation='paste',time=2)
        first = self.project()['finishing']['sounds'][0]
        self.assertEqual((first['id'],first['start']),(sound,2))
        result=self.command(operation='paste',time=8)
        second=next(c for c in self.project()['finishing']['sounds'] if c['id']==result['clip_id'])
        self.assertEqual(second['asset_id'],first['asset_id'])
        self.assertEqual(second['start'],8)
        with server.db() as con:
            p=server.project(con,self.identity)
            audio.save(server,con,self.identity,p['revision'],[dict(id='dialogue-test',title='对白',text='测试',voice_id=None,language='ZH',asset_id=None,start=0,trim_start=0,trim_end=3,volume=1,muted=False)])
        self.command(operation='copy',kind='dialogue',clip_id='dialogue-test')
        self.command(operation='paste',time=4)
        self.assertEqual(len(self.project()['audio_clips']),2)
        with server.db() as con:
            p=server.project(con,self.identity)
            p['finishing']['subtitles']=[dict(id='subtitle-test',text='字幕',start=1,end=3)]
            finishing.save(server,con,self.identity,dict(revision=p['revision'],finishing=p['finishing']))
        self.command(operation='cut',kind='subtitle',clip_id='subtitle-test')
        self.command(operation='paste',time=5)
        self.assertEqual(self.project()['finishing']['subtitles'],[dict(id='subtitle-test',text='字幕',start=5,end=7)])

    def test_insert_reuses_file_and_keeps_existing_cuts_independent(self):
        first = timeline.insert_media(server, self.identity, self.body(
            scene_id=self.sid, media_id='source-media', before_scene_id=self.sid))
        second = timeline.insert_media(server, self.identity, self.body(
            scene_id=self.sid, media_id='source-media'))
        p = self.project()
        self.assertEqual(p['timeline_order'], [first, self.sid, second])
        self.assertEqual(len({s['media_id'] for s in p['scenes']}), 3)
        with server.db() as con:
            self.assertEqual({r['path'] for r in con.execute('SELECT path FROM media')}, {str(self.media)})
            self.assertEqual(con.execute('SELECT count(*) FROM jobs').fetchone()[0], 0)
            p['scenes'][0]['trim_end'] = 3
            server.update_project(con, self.identity, p)
        clips = {s['id']: s for s in self.project()['scenes']}
        self.assertEqual(clips[first]['trim_end'], 5)
        self.assertEqual(clips[second]['trim_end'], 5)
        self.assertEqual(hashlib.sha256(self.media.read_bytes()).hexdigest(), self.hash)

    def test_insert_rejects_stale_revision_and_unowned_take_without_changes(self):
        revision = self.project()['revision']
        with self.assertRaises(server.APIError):
            timeline.insert_media(server, self.identity, dict(revision=revision-1, scene_id=self.sid, media_id='source-media'))
        for values in (dict(scene_id=self.sid, media_id='other-project-media'),
                       dict(scene_id=self.sid, media_id='source-media', before_scene_id='missing')):
            with self.assertRaises(ValueError):
                timeline.insert_media(server, self.identity, self.body(**values))
        self.assertEqual(self.project()['revision'], revision)
        self.assertEqual(self.project()['timeline_order'], [self.sid])
        with server.db() as con:
            self.assertEqual(con.execute('SELECT count(*) FROM media').fetchone()[0], 1)

    def test_video_split_keeps_file_and_survives_normal_project_save(self):
        new=timeline.split(server,self.identity,self.body(kind='video',clip_id=self.sid,time=2))
        p=self.project()
        self.assertEqual(p['timeline_order'],[self.sid,new])
        self.assertEqual([(s['trim_start'],s['trim_end']) for s in p['scenes']],[(0,2),(2,5)])
        with server.db() as con:
            server.update_project(con,self.identity,p)
            paths=[r['path'] for r in con.execute('SELECT path FROM media')]
        self.assertEqual(paths,[str(self.media),str(self.media)])
        self.assertEqual(hashlib.sha256(self.media.read_bytes()).hexdigest(),self.hash)
        revision=self.project()['revision']
        for point in (0,2,float('nan')):
            with self.assertRaises(ValueError):timeline.split(server,self.identity,self.body(kind='video',clip_id=self.sid,time=point))
        self.assertEqual(self.project()['revision'],revision)
        with self.assertRaises(server.APIError):timeline.split(server,self.identity,dict(revision=0,kind='video',clip_id=self.sid,time=1))

    def test_detached_split_audio_mixes_independently_from_picture(self):
        cid=timeline.detach_audio(server,self.identity,self.body(scene_id=self.sid))
        self.assertTrue(self.project()['scenes'][0]['muted'])
        right=timeline.split(server,self.identity,self.body(kind='sound',clip_id=cid,time=2))
        timeline.split(server,self.identity,self.body(kind='video',clip_id=self.sid,time=3))
        p=self.project();sounds=p['finishing']['sounds']
        self.assertEqual([(c['start'],c['trim_start'],c['trim_end']) for c in sounds],[(0,0,2),(2,2,5)])
        self.assertEqual(right,sounds[1]['id'])
        sounds[0]['volume']=0
        with server.db() as con:finishing.save(server,con,self.identity,dict(revision=p['revision'],finishing=p['finishing']))
        jobs=server.enqueue(self.identity,None,export=True)
        with server.db() as con:job=dict(con.execute('SELECT * FROM jobs WHERE id=?',(jobs[0],)).fetchone())
        server.run_job(job)
        def rms(start):
            raw=subprocess.check_output(['ffmpeg','-v','error','-ss',str(start),'-i',job['path'],'-t','0.5','-map','0:a:0','-f','s16le','-ac','1','-ar','8000','-'])
            samples=struct.unpack('<'+'h'*(len(raw)//2),raw)
            return (sum(s*s for s in samples)/len(samples))**.5
        self.assertLess(rms(.5),10)
        self.assertGreater(rms(3),100)
        self.assertEqual(hashlib.sha256(self.media.read_bytes()).hexdigest(),self.hash)
