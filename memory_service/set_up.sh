#!/usr/bin/env bash
# Set up the Python that the engine of the associative memory stores runs in.
#
#   memory_service/set_up.sh
#
# The engine is in this directory (associative_memory/). It needs Python 3.10 or later and one package, numpy.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
if command -v uv >/dev/null; then
  uv venv --quiet --python 3.12 "$here/.venv"
  uv pip install --quiet --python "$here/.venv/bin/python" "numpy>=1.24"
else
  python3 -m venv "$here/.venv"
  "$here/.venv/bin/pip" install --quiet "numpy>=1.24"
fi
(cd "$here" && "$here/.venv/bin/python" -c "import numpy, associative_memory; print('The engine of the associative memory stores is set up.')")
