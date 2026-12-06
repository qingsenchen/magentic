"""One managed local inference. JSON files are IPC; stdout is a human-readable log.

The file lock serializes local GPU inference across text and media processes,
including workers surviving a workspace restart. The lock is released by the OS
on process exit. Each worker owns its loaded model and exits after one request.
"""
import argparse
import importlib
import importlib.util
import json
import os
from pathlib import Path
import sys

# Also runnable by an isolated Python that does not have magentic installed.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from studio.local_engines import ENGINES
from studio.platform_support import FileLock


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--request', required=True)
    parser.add_argument('--result', required=True)
    parser.add_argument('--lock', required=True)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    payload = json.loads(Path(args.request).read_text())
    profile = payload['profile']
    spec = ENGINES[profile['engine']]
    # The worker must not fetch remote weights during inference, even if a
    # pipeline has a missing component. Installation is an explicit operation.
    os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1', HF_HUB_DISABLE_TELEMETRY='1')
    if profile.get('repo_path'):
        sys.path.insert(0, profile['repo_path'])
    if args.check:
        missing = []
        packages = list(spec['packages'])
        if profile['options'].get('text_encoder_quantization') == 'int8':
            packages.append('optimum.quanto')
        for name in packages:
            try:
                if importlib.util.find_spec(name) is None:
                    missing.append(name)
            except (ImportError, ValueError):
                missing.append(name)
        result = {'ok': not missing, 'missing_packages': missing, 'message': '依赖入口检查通过；尚未加载权重或验证推理' if not missing else '缺少依赖：' + ', '.join(missing)}
    else:
        if Path(args.result).exists():
            raise ValueError('结果文件已存在')
        print('等待本机推理资源…', flush=True)
        with FileLock(args.lock):
            print('加载模型，直接本机推理…', flush=True)
            module = importlib.import_module('studio.local_engines.' + spec['module'])
            result = module.run(profile, payload['request'])
    target = Path(args.result)
    temporary = target.with_suffix('.tmp')
    temporary.write_text(json.dumps(result, ensure_ascii=False))
    temporary.replace(target)


if __name__ == '__main__':
    main()
