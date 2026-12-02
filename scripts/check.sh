#!/usr/bin/env bash
# Run all required CPU checks. Does not download models or call a real LLM.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
python3 -m unittest discover -s tests -v
for script in studio/static/*.js; do
  node --check "$script"
done
node --test tests/frontend/*.test.cjs
git diff --check
