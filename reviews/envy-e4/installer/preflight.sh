#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
python3 - "$ROOT" <<'PY'
import sys
sys.path.insert(0,sys.argv[1])
from envy_e4.stage import release_files,signature
from pathlib import Path
try:
 m=release_files(Path(sys.argv[1]))
 signature(m,'/etc/tcds/envy-e4/release-manifest.sig','/etc/tcds/trust/tcds-release-public.pem')
except Exception as err:
 print('BLOCK: '+type(err).__name__)
 raise SystemExit(2)
print('SIGNED_RELEASE_LOCAL_INTEGRITY_PASS; live host, DBA and dependencies still require independent acceptance')
PY
