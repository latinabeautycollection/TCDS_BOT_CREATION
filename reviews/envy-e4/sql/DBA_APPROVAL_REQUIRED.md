# DBA-owned database write authorization

ENVY.1A 001–003 are immutable and are **not** deployed by E4. The contained `envy_e4/postgres.py` is an optional adapter, not an active service integration. The local Unix-socket receiver never imports psycopg or opens a PostgreSQL connection.

Before enabling dispatcher: (1) reconcile live `pg_catalog` and migration history; (2) the DBA provisions a dedicated non-owner E4 role with SELECT on `pqp.envy_sensors` and INSERT/SELECT on `pqp.envy_observations` and INSERT on `pqp.envy_protocol_details`; (3) verify absolutely no DML grant on `pqp_sessions`, `pqp_scores`, existing `pqp_edge_*`, CAX/ARB; (4) test inserted rows and `envy_append_only` triggers in disposable PostgreSQL; (5) verify provenance is DERIVED with explicit source-claimed attributes; (6) check transaction idempotence under concurrency and rollback of failed detail insertion; (7) measure EXPLAIN/ANALYZE, throughput, WAL, lock waits, indexes and retention. `envy_e4/postgres.py` requires optional `psycopg[binary]>=3.2,<4` and a separately provided `TCDS-DBA-...` approval reference. No DB credentials in artifacts.

**No automatic schema migrations, role creation or Postgres integration on E4 install.**
