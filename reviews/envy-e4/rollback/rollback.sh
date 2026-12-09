#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
export PYTHONPATH="$ROOT"
# Removes only E4-owned *inactive code* with matching receipt and exact hashes.
# Does not delete spool, keys, live logs, DB records or any other TCDS domain.
exec python3 -m envy_e4.stage rollback --root "$ROOT" "$@"
