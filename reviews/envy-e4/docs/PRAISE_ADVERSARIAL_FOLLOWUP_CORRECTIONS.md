# Praise adversarial follow-up corrections

Status: unsigned offline engineering candidate for independent review only.

## Finding 1: producer authorization at the database write boundary

The database write API no longer accepts a caller-supplied producer record, key path, or policy object. Its signature accepts only the database connection, signed envelope, kernel-derived peer UID, and DBA approval reference.

Before any database authorization or write operation, the function:

1. Loads policy from the fixed administrator-controlled path `/etc/tcds/envy-e4/policy.json`.
2. Loads the producer registry named by that trusted policy from disk on every event.
3. Resolves exactly one producer by the envelope sensor ID and kernel-derived peer UID.
4. Rejects missing/ambiguous producers and revoked or expired registry records.
5. Verifies the envelope HMAC using only the key path in the approved registry.

Policy and registry files are opened without following symlinks and must be regular, single-link, non-group/world-writable files owned by root or the service UID. The dispatch CLI is constrained to the same fixed policy path. A caller cannot pass a replacement producer/key record to the internal database function.

## Finding 2: TRUNCATE privilege on protected PQP tables

The protected PQP-table preflight now explicitly checks `INSERT, UPDATE, DELETE, TRUNCATE` for every protected PQP table. PostgreSQL TRUNCATE is a distinct table privilege and is not implied by the existing row-level write privilege checks. Any such privilege causes `DB_ROLE_EXCESSIVE_PRIVILEGE` before a write transaction begins.

## Added regression coverage

- Revoked producer registry entry is rejected even when the caller possesses a separate replacement key.
- The database-write API no longer accepts caller-supplied producer or policy objects.
- Registry and policy files reject symlinks and unsafe writable file modes.
- TRUNCATE privilege on a protected PQP table is rejected.

## Verification performed

- E4 unit suite: 57/57 PASS.
- E4 enterprise boundary suite: evaluated separately against a proposed successor baseline in an isolated copy; historical baseline remains unchanged.
- Release manifest: regenerated from the exact candidate files and independently checked.

No PostgreSQL runtime was available in this offline review environment. Praise must rerun the 15 PostgreSQL/E4 integration tests against this exact candidate in the disposable database. No production database, server configuration, service, routing, firewall, signing, staging, or deployment was changed.
