# E4 v1.2.0 local hardening addendum

Date: 2026-11-02
Status: OFFLINE REVIEW CANDIDATE ONLY; NOT SIGNED; NOT STAGING OR PRODUCTION APPROVED

## Issue found
The supplied v1.2.0 package contained `release/MANIFEST_V1_2.json`, but
`envy_e4/stage.py` only accepted `release/MANIFEST.json`, version `1.0.0`,
and the older `UNSIGNED_STAGING_CANDIDATE_NOT_CERTIFIED` status. The package's
staging path therefore could not validate the release it shipped with. Existing
staging tests used only a synthetic v1.0 manifest and did not exercise the actual
v1.2 candidate.

## Changes made
- Staging now discovers exactly one top-level `release/MANIFEST*.json` and
  validates the v1.2.0 manifest schema/status, file paths, duplicate paths,
  SHA-256 values, file sizes, and exact declared payload inventory.
- The `enterprise_vnext/` directory is treated as verification/evidence tooling,
  not part of the staged runtime payload; it is excluded from both payload
  inventory and staged copy. The signed manifest lists the deployable payload.
- Staging now copies only manifest-declared files plus the manifest, rather than
  every file present in the source tree.
- Staging uses Linux `renameat2(RENAME_NOREPLACE)` to avoid replacing a target
  created concurrently after the initial collision check.
- Signature verification pins the manifest, signature, and public-key inputs
  through no-follow file descriptors while OpenSSL verifies them.
- Staging parent ancestry and rollback receipt file type, ownership, link count,
  and write permissions are checked.
- Added regression coverage for the real v1.2 manifest, unsafe/duplicate paths,
  full-candidate signed inactive staging, exclusion of enterprise verification
  tooling from the staged payload, and safe rollback.
- Refreshed the unsigned candidate release manifest for the changed payload.
  No organizational signing key or production signature was generated.

## Validation
- E4 unit tests: 45 passed.
- Python compilation: passed.
- Full v1.2 candidate signed-stage/rollback integration test: passed using an
  ephemeral test-only Ed25519 key generated inside the test; no test key is
  included in the package.
- Local 1,000-event HMAC/validation/fsync spool benchmark: 143.9 events/s,
  p50 6.7229 ms, p95 10.8899 ms, p99 18.7284 ms, max RSS 144232 KiB.
  This is authoring-container-only and is not PostgreSQL, Envoy, or Linode
  performance evidence.
- Official enterprise baseline verifier: FAILS with expected baseline drift in
  `envy_e4/stage.py`, `release/MANIFEST_V1_2.json`, and `tests/test_stage.py`.
  Original enterprise baseline hashes were not modified.
- Enterprise boundary test: 3 checks pass; the baseline-drift check fails.
- No PostgreSQL server, live Envoy emitter, PQP correlator, Linode host, or
  production services were accessed or modified.

## Remaining gates
- Release owner approval of the baseline transition and organizational signature.
- Real PostgreSQL migration/catalog/least-privilege/transaction/WAL testing on
  disposable DBA-authorized staging.
- Approved E2 emitter -> E3 normalizer -> E4 ingest integration and PQP-owned
  correlation adapter.
- Host-level crash/power-loss/disk-full/inode and retention lifecycle tests.
- 100k/1M-event representative load and Linode capacity tests.
- Independent security, architecture, DBA, and production acceptance.
