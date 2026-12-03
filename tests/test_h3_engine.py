"""H3 contracts without model downloads or GPU dependencies.

Actual NVFP4 inference is a separate hardware acceptance check. These tests
exercise operator validation and library initialization with explicit fixtures.
"""
import json
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

from studio import local_runtime
from studio.local_engines import H3_COMPONENTS
from studio.local_engines import minimax_h3
from studio.providers import generate_command


class H3EngineTest(unittest.TestCase):
    def test_manifest_components_offload_and_no_implicit_backend(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            manifest = root / 'models.json'
            (root / 'comfy').mkdir()
            (root / 'comfy/sd.py').touch()
            profile = dict(id='h3', engine='minimax_h3', python=sys.executable,
                           repo_path=str(root), model_path=str(root / 'weights'))
            def load(item):
                manifest.write_text(json.dumps({'version': 1, 'models': [item]}))
                return local_runtime.load_manifest(manifest)['h3']
            self.assertIn('缺少权重组件', local_runtime.configured(load(profile))[1])
            for relative in H3_COMPONENTS.values():
                path = root / 'weights' / relative
                path.parent.mkdir(exist_ok=True, parents=True)
                path.write_bytes(b'explicit synthetic weights')
            self.assertTrue(local_runtime.configured(load(profile))[0])
            for options in [{'offload': False}, {'width': 856}, {'reserve_vram_gb': 0},
                            {'async_offload': True}, {'fast_disk': 'yes'}, {'dtype': 'float16'}]:
                with self.subTest(options=options), self.assertRaises(ValueError):
                    load(dict(profile, options=options))
        with self.assertRaisesRegex(ValueError, '选择视频模型'):
            generate_command({'provider': 'local'}, {}, '/unused.mp4')

    def test_dynamic_offload_initialization_fails_closed(self):
        # This checkpoint has a non-tensor trailer accepted by the upstream
        # AimDO mmap loader. Accidentally using the legacy loader also loses
        # dynamic offload, so initialization must succeed explicitly.
        args = types.SimpleNamespace(vram_headroom=1)
        control = types.SimpleNamespace(init=lambda **kw: calls.append(('init', kw)),
                                        init_devices=lambda devices: calls.append(('devices', list(devices))) or True)
        management = types.SimpleNamespace(get_all_torch_devices=lambda: [types.SimpleNamespace(index=0)])
        patcher = types.SimpleNamespace(CoreModelPatcher='legacy', ModelPatcherDynamic='dynamic')
        memory = types.SimpleNamespace(aimdo_enabled=False)
        modules = {'comfy': types.ModuleType('comfy'), 'comfy.cli_args': types.SimpleNamespace(args=args),
                   'comfy_aimdo': types.ModuleType('comfy_aimdo'), 'comfy_aimdo.control': control}
        modules['comfy'].model_management = management
        modules['comfy'].model_patcher = patcher
        modules['comfy'].memory_management = memory
        modules['comfy_aimdo'].control = control
        calls = []
        with patch.dict(sys.modules, modules):
            minimax_h3.initialize({'reserve_vram_gb': 3.5, 'async_offload': 2, 'fast_disk': True})
            self.assertTrue(memory.aimdo_enabled)
            self.assertEqual(patcher.CoreModelPatcher, 'dynamic')
            self.assertEqual(args.async_offload, 2)
            self.assertTrue(args.fast_disk)
            self.assertEqual(calls[0][1]['simple_vram_headroom'], int(3.5 * 1024**3))
            self.assertEqual(calls[1][1], [(0, 1024**3)])
            control.init_devices = lambda devices: False
            with self.assertRaisesRegex(ValueError, 'AimDO'):
                minimax_h3.initialize({})
