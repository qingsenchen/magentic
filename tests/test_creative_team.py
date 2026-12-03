"""Real HTTP routing, model bindings, state transfer, and approval boundaries."""
import json
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import test_integration
from studio.harness import Harness
from studio.plugins import creative_team


class CreativeTeamTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.workspace = test_integration.StudioTest
        cls.workspace.setUpClass()

    @classmethod
    def tearDownClass(cls):
        cls.workspace.tearDownClass()

    def request(self, *args):
        code, result = self.workspace.request(*args)
        self.assertLess(code, 400, result)
        return result

    def exercise(self, steps, message='做一个日漫故事，再以国漫方向整理美术参考。', **extra):
        seen = []

        class Mock(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_POST(handler):
                body = json.loads(handler.rfile.read(int(handler.headers['Content-Length'])))
                index = len(seen)
                seen.append(body)
                response = steps[index](body) if index < len(steps) else {'content': '完成'}
                raw = json.dumps({'choices': [{'message': response, 'finish_reason': 'tool_calls' if response.get('tool_calls') else 'stop'}]}).encode()
                handler.send_response(200)
                handler.send_header('Content-Type', 'application/json')
                handler.end_headers()
                handler.wfile.write(raw)

        mock = ThreadingHTTPServer(('127.0.0.1', 0), Mock)
        threading.Thread(target=mock.serve_forever, daemon=True).start()
        try:
            config = self.request('POST', '/api/model-providers', dict(
                name='Team mock', preset='custom', base_url=f'http://127.0.0.1:{mock.server_port}/v1',
                models=[dict(alias=role, model_name=role) for role in ('planner', 'writer', 'art', 'storyboard')]))
            provider = config['providers'][-1]['id']
            choice = lambda role: dict(provider_id=provider, model_alias=role)
            self.request('PUT', '/api/agent-models', {'default': choice('planner'), 'roles': {
                role: choice(role) for role in ('writer', 'art', 'storyboard')}})
            p = self.request('POST', '/api/projects', {'name': '自动协作'})['project']
            self.request('POST', f'/api/projects/{p["id"]}/chat', {
                'message': message, 'revision': p['revision'],
                'role': 'editor', 'references': [{'kind': 'scene', 'id': p['scenes'][0]['id']}],
                'selected_scene': p['scenes'][0]['id'], **extra})
            for _ in range(200):
                run = self.request('GET', f'/api/projects/{p["id"]}/chat')['runs'][-1]
                if run['status'] != 'running':
                    break
                time.sleep(.05)
            self.assertEqual(run['status'], 'complete', run.get('error'))
            return seen, run, self.request('GET', '/api/state?project=' + p['id']), self.request('GET', f'/api/projects/{p["id"]}/production')
        finally:
            mock.shutdown()
            mock.server_close()

    @staticmethod
    def call(tool_name, **args):
        return {'content': None, 'tool_calls': [{'id': 'step', 'type': 'function', 'function': {
            'name': tool_name, 'arguments': json.dumps(args)}}]}

    @staticmethod
    def project(body):
        context = next(m for m in body['messages'] if m['role'] == 'system' and m['content'].startswith('当前项目与选中分镜'))
        return json.loads(context['content'].split('：', 1)[1])['project']

    def test_llm_handoffs_models_styles_fresh_state_and_confirmation(self):
        seen, run, state, production = self.exercise([
            lambda _: self.call('handoff_agent', agent_id='writer', styles=['anime'], task='设计故事伏笔'),
            lambda b: self.call('update_story', revision=self.project(b)['revision'], markdown='# 场景\n纸鹤留下了一条线索'),
            lambda _: self.call('handoff_agent', agent_id='art', styles=['donghua'], task='整理视觉风格'),
            lambda b: self.call('generate_scenes', revision=self.project(b)['revision'], scene_ids=[self.project(b)['scenes'][0]['id']]),
        ])
        self.assertEqual([b['model'] for b in seen], ['planner', 'writer', 'writer', 'art'])
        self.assertIn('当前智能体：编剧', seen[1]['messages'][0]['content'])
        self.assertIn('风格顾问：日漫', seen[1]['messages'][0]['content'])
        self.assertIn('风格顾问：国漫', seen[3]['messages'][0]['content'])
        self.assertNotIn('风格顾问：日漫', seen[3]['messages'][0]['content'])
        self.assertEqual(self.project(seen[3])['story']['markdown'], '# 场景\n纸鹤留下了一条线索')
        self.assertEqual(state['jobs'], [])
        self.assertEqual(production['approvals'][0]['status'], 'pending')
        active = [e['content']['agent_id'] for e in run['events'] if e['kind'] == 'agent_active']
        self.assertEqual(active, ['planner', 'writer', 'art'])
        self.assertEqual(run['agent_role'], 'planner')
        self.assertEqual(run['references'][0]['kind'], 'scene')
        self.assertTrue(any('用户拖入的元素引用' in m.get('content', '') for m in seen[3]['messages'] if m['role'] == 'user'))

    def test_invalid_agent_and_duplicate_styles_are_recoverable(self):
        seen, run, _, _ = self.exercise([
            lambda _: self.call('handoff_agent', agent_id='unknown', styles=[], task='bad'),
            lambda _: self.call('handoff_agent', agent_id='writer', styles=['anime', 'anime'], task='bad'),
            lambda _: self.call('handoff_agent', agent_id='storyboard', styles=['hollywood', 'hongkong'], task='分解镜头'),
        ])
        results = [e['content'] for e in run['events'] if e['kind'] == 'tool_result']
        self.assertEqual([r['ok'] for r in results], [False, False, True])
        self.assertEqual([b['model'] for b in seen], ['planner', 'planner', 'planner', 'storyboard'])

    def test_handoffs_share_a_bounded_budget(self):
        seen, run, _, _ = self.exercise([
            lambda _: self.call('handoff_agent', agent_id='writer', styles=[], task='继续') for _ in range(5)
        ])
        results = [e['content'] for e in run['events'] if e['kind'] == 'tool_result']
        self.assertEqual([r['ok'] for r in results], [True, True, True, True, False])
        self.assertIn('4次', results[-1]['error'])
        self.assertEqual(len(seen), 6)

    def test_mixed_handoff_batch_cannot_mutate_the_project(self):
        def mixed(body):
            handoff = self.call('handoff_agent', agent_id='art', styles=[], task='设计')
            rename = self.call('rename_project', name='不应被改写', revision=self.project(body)['revision'])
            rename['tool_calls'][0]['id'] = 'rename'
            handoff['tool_calls'].extend(rename['tool_calls'])
            return handoff
        seen, run, state, _ = self.exercise([mixed])
        results = [e['content'] for e in run['events'] if e['kind'] == 'tool_result']
        self.assertEqual([r['ok'] for r in results], [False, False])
        self.assertEqual(seen[1]['model'], 'planner')
        self.assertEqual(state['project']['name'], '自动协作')
        self.assertEqual(len([e for e in run['events'] if e['kind'] == 'agent_active']), 1)

    def test_workspace_request_is_a_persisted_ui_intent_without_project_changes(self):
        _, run, state, _ = self.exercise([
            lambda _: self.call('open_workspace', workspace='create'),
        ])
        result = next(e['content'] for e in run['events'] if e['kind'] == 'tool_result')
        self.assertEqual(result['result'], {'workspace_request': 'create'})
        self.assertEqual(state['project']['revision'], 0)
        self.assertEqual(state['jobs'], [])

    def test_explicit_mentions_choose_initial_model_and_style_for_one_turn(self):
        seen, run, _, _ = self.exercise([], message='@编剧 @日漫 写一段对白。')
        self.assertEqual(seen[0]['model'], 'writer')
        self.assertEqual(run['agent_role'], 'writer')
        self.assertIn('当前智能体：编剧', seen[0]['messages'][0]['content'])
        self.assertIn('风格顾问：日漫', seen[0]['messages'][0]['content'])
        self.assertEqual(run['events'][0]['content']['styles'], ['日漫'])
        self.assertIn('@编剧 @日漫', run['user_text'])


class CreativePluginTest(unittest.TestCase):
    def test_mentions_only_recognize_explicit_registered_tokens(self):
        from studio.agents import AGENTS, STYLES
        team = creative_team.CreativeTeam(AGENTS, STYLES)
        self.assertEqual(team.mentions('@writer @hongkong 写对白'), ('writer', ['hongkong']))
        self.assertEqual(team.mentions('联系 writer@example.com，再讨论编剧 @不存在'), (None, []))
        self.assertEqual(team.mentions('@编剧，写对白 @日漫。'), ('writer', ['anime']))
        for text in ('@编剧 @导演 写故事', '@日漫 @国漫 @港剧 写故事'):
            with self.assertRaises(ValueError): team.mentions(text)

    def test_profile_extension_validation_and_disposal(self):
        h = Harness(None)
        h.mount(creative_team, {'styles': [dict(id='noir', name='黑色电影', description='光影与悬念', instructions='低调布光') ]})
        result = h.execute('handoff_agent', dict(agent_id='art', styles=['noir'], task='设计场景'), {})
        self.assertEqual(result['handoff']['styles'], ['noir'])
        self.assertIn('低调布光', h.service('creative_team').prompt('art', ['noir']))
        h.close()
        self.assertFalse(h.services or h.tools or h.prompts)
        with self.assertRaises(ValueError):
            h.mount(creative_team, {'styles': [dict(id='anime', name='重复', description='重复', instructions='重复')]})
        self.assertFalse(h.services or h.tools)
