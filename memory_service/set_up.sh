#!/usr/bin/env bash
# Set up the Python that the service for associative memory stores runs in.
#
#   memory_service/set_up.sh [where the engine comes from]
#
# The engine is hermes-sophia. Give a directory on this computer to use that copy as it is (changes to it are used
# the next time the service starts), or give nothing to install it from its public repository.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
engine="${1:-git+https://github.com/jbpayton/hermes-sophia}"
if command -v uv >/dev/null; then
  uv venv --quiet --python 3.12 "$here/.venv"
  install=(uv pip install --quiet --python "$here/.venv/bin/python")
else
  python3 -m venv "$here/.venv"
  install=("$here/.venv/bin/pip" install --quiet)
fi
"${install[@]}" "fastapi>=0.110" "uvicorn>=0.29" "pyyaml>=6" "numpy>=1.24"
if [ -d "$engine" ]; then "${install[@]}" --editable "$engine"; else "${install[@]}" "$engine"; fi
"$here/.venv/bin/python" -c "import hermes_sophia, fastapi, uvicorn, yaml; print('The service for associative memory stores is set up. The engine is in', hermes_sophia.__path__[0])"
