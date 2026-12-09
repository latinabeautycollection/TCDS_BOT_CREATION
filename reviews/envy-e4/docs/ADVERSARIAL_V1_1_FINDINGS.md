# E4 v1.1 Adversarial Hardening Findings

- P0 CONFIRMED: original PostgreSQL INSERT listed 15 columns/placeholders but supplied 14 parameters; it placed limitation text in the status position. Corrected to `OBSERVED`, with 15 bound parameters. Real PostgreSQL test remains BLOCKED.
- P0 CONFIRMED: spool used cached quotas and read-before-exclusive-create without a cross-process lock. Added flock serialization, full usage reconciliation, and exclusive create. 32-worker threaded race tests pass.
- P0 CONFIRMED: PostgreSQL read-before-insert did not classify concurrent unique violations. Added SQLSTATE 23505 recovery after rollback and same-digest versus conflicting-digest verification.
- P1 CONFIRMED: concurrent spool initialization raced mkdir; now exist_ok with post-creation ownership checks.
- P1 CONFIRMED: spool move used an overwrite-capable rename. Now Linux renameat2 RENAME_NOREPLACE and fsync of both directories; unsupported systems fail closed.
- P0 BLOCKED: real PostgreSQL grants, migrations, transactional inserts, query plans, WAL, and race tests.
- P0 BLOCKED: E2 live emitter, E4/PQP projection, release signing, Linode staging and independent approvals.
- P1 OPEN: process crash at every filesystem sync boundary, spool lifecycle retention, resource exhaustion and source capture attestation.
- No changes to production PQP, CAX, ARB, NGINX, E1/E2/E3, or Suricata source files.
