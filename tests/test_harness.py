import types
import unittest
from studio.harness import Harness
from studio.harness.kernel import boot


class HarnessTest(unittest.TestCase):
    def test_mount_unmount_rolls_back_effects_and_dependency_order(self):
        host = object()
        harness = Harness(host)
        calls = []
        def base(ctx):
            ctx.provide('example', 42)
            ctx.prompt('instructions', 'Hello')
            ctx.on('ping', lambda event: calls.append(event))
            ctx.defer(lambda: calls.append('disposed'))
        base_plugin = types.SimpleNamespace(NAME='base', REQUIRES=(), setup=base)
        def extension(ctx):
            self.assertEqual(ctx.require('example'), 42)
            ctx.tool({'type':'function', 'function':{'name':'echo','parameters':{'type':'object','properties':{'text':{'type':'string'}},'required':['text'],'additionalProperties':False}}},
                     lambda context, text: {'text':text, 'project':context['project_id']})
        extension_plugin = types.SimpleNamespace(NAME='extension', REQUIRES=('example',), setup=extension)
        harness.mount(base_plugin)
        harness.mount(extension_plugin)
        self.assertEqual(harness.execute('echo', {'text':'中文'}, {'project_id':'one'}), {'text':'中文','project':'one'})
        with self.assertRaises(ValueError):
            harness.execute('echo', {'text':42}, {})
        with self.assertRaises(ValueError):
            harness.unmount('base')
        harness.emit('ping','pong')
        self.assertEqual(calls,['pong'])
        harness.close()
        self.assertEqual(calls,['pong','disposed'])
        self.assertFalse(harness.services or harness.prompts or harness.tools or harness.listeners)

    def test_failed_plugin_has_no_leaked_registrations(self):
        harness=Harness(None)
        def fail(ctx):
            ctx.provide('temporary',1)
            ctx.on('event',lambda value:None)
            raise RuntimeError('setup failure')
        with self.assertRaises(RuntimeError):
            harness.mount(types.SimpleNamespace(NAME='bad',setup=fail))
        self.assertFalse(harness.services or harness.listeners or harness._effects)

    def test_profile_composition_and_unknown_tool_rejection(self):
        from pathlib import Path
        import tempfile,json
        with tempfile.TemporaryDirectory() as temp:
            config=Path(temp)/'profile.json'
            # No mandatory services: boot must rollback.
            config.write_text(json.dumps({'plugins':[{'module':'studio.plugins.prompts'}]}))
            with self.assertRaises(ValueError):
                boot(None,config)
        harness=Harness(None)
        with self.assertRaises(ValueError):
            harness.execute('shell',{'command':'anything'}, {})


class ProfileSmokeTest(unittest.TestCase):
    def test_external_profile_loads_optional_tool(self):
        import subprocess,sys,tempfile,socket,time,json,urllib.request
        from pathlib import Path
        root=Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as temp:
            with socket.socket() as sock:
                sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
            proc=subprocess.Popen([sys.executable,'-m','studio.server','--data-dir',temp,'--port',str(port),
                                   '--agent-profile',str(root/'examples/agent-profile.json')],cwd=root,
                                   stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            try:
                opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
                for _ in range(80):
                    try:
                        value=json.load(opener.open(f'http://127.0.0.1:{port}/api/agent/plugins',timeout=.5));break
                    except OSError:time.sleep(.05)
                else:self.fail('profile server did not start')
                extension=next(p for p in value['plugins'] if p['id']=='style-guide')
                self.assertEqual(extension['tools'],['get_style_guide'])
                self.assertEqual(len(value['plugins']),11)
            finally:
                proc.terminate();proc.wait(timeout=10)
