#!/usr/bin/env python3
"""Verify immutable baseline file hashes. Never signs or certifies a deployment."""
import pathlib,json,hashlib,sys
root=pathlib.Path(__file__).resolve().parent.parent
manifest=json.loads((pathlib.Path(__file__).parent/'BASELINE_SHA256.json').read_text())
errors=[]
for rel,sha in manifest['files'].items():
 p=root/rel
 if not p.is_file() or hashlib.sha256(p.read_bytes()).hexdigest()!=sha:errors.append(rel)
if errors:
 print('FAIL: baseline drift: '+', '.join(errors));sys.exit(1)
print('PASS: baseline file digests; NOT production certification')
