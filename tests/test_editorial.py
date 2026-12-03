"""Story order stays stable while the cut can exclude/reorder shots."""
import unittest
import test_integration


class EditorialTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = test_integration.StudioTest
        cls.server.setUpClass()

    @classmethod
    def tearDownClass(cls):
        cls.server.tearDownClass()

    def test_story_and_cut_persist_validate_and_export_only_the_cut(self):
        request = self.server.request
        _, data = request('POST','/api/projects',{'name':'故事与剪辑'})
        p = data['project']
        a = p['scenes'][0]
        a.update(prompt='first shot', chapter='第一幕', camera='特写', purpose='伏笔')
        b = dict(a,id='second',title='第二镜',prompt='second shot')
        p['scenes'].append(b)
        p['timeline_order'] = ['second',a['id']]
        p['story'] = dict(summary='一个秘密',hook='信封',setup='折痕',twist='寄件人是自己',payoff='展开信纸')
        code,data=request('PUT',f'/api/projects/{p["id"]}',p)
        self.assertEqual(code,200,data)
        p=data['project']
        self.assertEqual([s['id'] for s in p['scenes']],[a['id'],'second'])
        self.assertEqual(p['timeline_order'],['second',a['id']])
        self.assertEqual(p['scenes'][0]['purpose'],'伏笔')
        self.assertEqual(p['story']['setup'],'折痕')
        for bad in (['second','second'],['foreign']):
            self.assertEqual(request('PUT',f'/api/projects/{p["id"]}',dict(p,timeline_order=bad))[0],400)
        p['timeline_order'] = [a['id']]
        code,data=request('PUT',f'/api/projects/{p["id"]}',p)
        self.assertEqual(code,200,data)
        _,jobs=request('POST',f'/api/projects/{p["id"]}/generate',{'scene_ids':[a['id']]})
        for _ in range(200):
            _,data=request('GET','/api/state?project='+p['id'])
            selected=[j for j in data['jobs'] if j['id'] in jobs['job_ids']]
            if selected and all(j['status']=='complete' for j in selected):break
            import time
            time.sleep(.1)
        else:self.fail('generation did not complete')
        self.assertEqual(data['project']['timeline_order'],[a['id']])
        self.assertEqual(len(data['project']['scenes']),2)
        code,data=request('POST',f'/api/projects/{p["id"]}/export',{})
        self.assertEqual(code,202,data)  # ungenerated story shot is outside the cut
