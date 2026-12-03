"""Generation adapters. Command execution always uses argv, never a shell."""
import os
import sys
from pathlib import Path


def generate_command(settings, snapshot, output):
    if settings['provider'] == 'local':
        raise ValueError('请在模型配置 → 本机直接推理中选择视频模型')
    if settings['provider'] == 'demo':
        return [sys.executable, str(Path(__file__).with_name('demo.py')),
                '--output', str(output), '--seed', snapshot['seed']]
    script = settings.get('generator_script')
    if not script or not Path(script).is_file():
        raise RuntimeError('未配置生成脚本，请设置 STORY_GENERATOR_SCRIPT，或使用 --provider demo 体验')
    if not os.access(script, os.X_OK):
        raise RuntimeError('生成脚本没有执行权限')
    args = [script, '--prompt', snapshot['prompt'], '--seed', snapshot['seed'],
            '--steps', str(snapshot['steps']), '-o', str(output)]
    inputs = snapshot.get('asset_inputs', {})
    if inputs.get('first_frame_path'):
        args += ['--first-frame', inputs['first_frame_path']]
    return args
