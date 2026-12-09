# Production build/install/staging gates

1. Security/DBA independently sign and approve E4 release manifest, producer key registry, and DBA change record. Never generate a signing key inside E4 artifacts.
2. Verify live deployment exact E1/E2/E3/ENVY.1A versions + EIF contracts, including E2 access-log emitter correctness. Protect NGINX/PM2/PostgreSQL/CAX/Multilogin.
3. Run `installer/preflight.sh` (read-only), reconcile spool quotas against actual free storage/inodes. Lock down `/run/tcds`, `/etc/tcds/envy-e4`, `/var/lib/tcds/envy-e4` to the approved service identity and key root files to 0600. Use dedicated service identity and restrict socket access to explicitly permitted service members; do not bind to public TCP/IP.
4. `python -S -m envy_e4.service check --policy /etc/tcds/envy-e4/policy.json`. During isolated staging run `serve`, sign one E3 record through `envy_e4.client`, verify spool fsync receipt and sender identity, restart and replay, test malformed/replay/forged credentials.
5. DBA provisions a least-privilege, non-owner role separately, captures pg_catalog state, tests 001–003 historical lineage and `sql/READ_ONLY_PREFLIGHT.sql`; no E4 DDL. Use signed approval and explicit `--enable-postgres` only on staging. Verify exactly one ENVY observation + protocol row, duplicate same digest, conflicting digest, failed detail insert atomic rollback, and no PQP scores/session changes.
6. Perform E2→E3→E4→PQP stage integration and EIF projection only through PQP-authorized correlator. Never invent missing session or run IDs. Negative tests must reject untrusted client-supplied JA3/JA4.
7. Capture `EXPLAIN (ANALYZE, BUFFERS, WAL, SETTINGS)`, p50/p95/p99, WAL/event, CPU/RSS, spool power-loss recovery, 100k/1M representative loads, NGINX/PQP/CAX regression and rollback receipts.
8. Independent architecture+security+DBA+production sign-off on all 15 gates before any production GO. Staging PASS alone is not 10/10.

**Rollback**: Stop only E4 service, remove E4-owned socket and staged code *after authenticated ownership checks*. Preserve spool evidence and DB records. Never stop Envoy/NGINX/PQP or remove any other domain's files.
