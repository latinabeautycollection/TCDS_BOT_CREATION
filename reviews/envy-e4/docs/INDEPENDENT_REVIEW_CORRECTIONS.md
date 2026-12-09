# E4 independent integration-review corrections

Status: corrected offline review candidate; unsigned; not approved for staging or deployment.

## Corrections applied

1. The PostgreSQL write entry point now accepts the signed producer envelope and producer/policy/peer-UID context rather than a caller-supplied normalized event. It re-runs E3 schema validation, producer identity/UID checks, event freshness checks and HMAC verification before database access.
2. The PostgreSQL write entry point now runs the least-privilege database preflight itself before opening the write transaction. The dispatcher no longer owns the only copy of these checks.
3. The E3 compatibility fixture now contains the exact corrected E3 freeze-candidate archive and pins its SHA-256 in the compatibility test.
4. Regression tests cover raw-event direct-call rejection, direct-entrypoint envelope revalidation, and preflight enforcement before any write transaction.

## Verification performed

- E4 unit tests: 56/56 passed.
- E3 compatibility test against the exact corrected E3 archive: passed.
- Release manifest integrity: 64/64 files verified.
- Enterprise boundary tests against the proposed successor baseline: 4/4 passed in a disposable copy.

## Scope and limitations

These are offline source-level checks. They do not constitute PostgreSQL runtime certification, release signing, staging approval, production authorization, or combined E1-E4 certification. The original E4 archive and historical baseline are preserved unchanged. This corrected candidate is a new, separately identified review candidate.


## Praise adversarial follow-up corrections

- The PostgreSQL write entry point no longer accepts caller-supplied policy or producer records. It loads policy from the fixed administrator-controlled `/etc/tcds/envy-e4/policy.json` path and reloads the approved producer registry for each write and resolves the producer by envelope sensor ID and kernel-derived peer UID. Revoked/expired records are rejected before DBA checks or database access. Registry files are opened without following symlinks and must be regular, single-link, non-group/world-writable files owned by root or the service UID.
- Protected PQP table preflight now rejects INSERT, UPDATE, DELETE, and TRUNCATE privileges. TRUNCATE is checked explicitly because it is a distinct PostgreSQL table privilege.
- Regression tests cover a revoked registry entry despite a caller possessing a replacement key, API attempts to pass caller-supplied producer data, and TRUNCATE privilege on a protected PQP table.
