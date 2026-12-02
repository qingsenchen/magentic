#!/usr/bin/env bash
# 将 YOUR_VIDEO_GENERATOR 替换成自己的生成脚本。保持 argv 原样转发。
set -euo pipefail
: "${YOUR_VIDEO_GENERATOR:?请设置 YOUR_VIDEO_GENERATOR 为生成脚本的绝对路径}"
exec "$YOUR_VIDEO_GENERATOR" "$@"
