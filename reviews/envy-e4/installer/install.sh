#!/usr/bin/env bash
set -euo pipefail
# Only stages inactive E4 code when an external authorized signature is present.
# Does NOT create/start systemd units, open ports or modify PQP/NGINX.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PYTHONPATH="$ROOT"
exec python3 -m envy_e4.stage stage --root "$ROOT" "$@"
