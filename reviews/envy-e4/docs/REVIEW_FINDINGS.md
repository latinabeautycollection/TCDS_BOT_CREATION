# First-iteration E4 independent adversarial findings and mitigations

| ID | Severity | Observed in first implementation | Correction | Remaining risk |
|---|---|---|---|---|
| E4-F01 | P0 | Linear spool inventory rescans per event; 1000-event local throughput 117.8/s | Cached quota state with 256-event reconcile; rerun 2231.4/s | Staging on Linode still needed; multiwriter assumption must be enforced |
| E4-F02 | P0 | Signed envelope can be reused under same nonce | Durable nonce claim prior to ACK; replay test | HMAC key theft / trusted UID compromise cannot be solved with hashes |
| E4-F03 | P0 | Historical dispatch would fail short ingress clock skew | Revalidate HMAC with historical timestamp mode only for already durable spool | Requires verified spool integrity and authorized key rotation |
| E4-F04 | P0 | Optional DB adapter's implicit transaction mode risk | Connection autocommit true, explicit `conn.transaction()` inserts; no early ACK | Actual pg engine execution blocked |
| E4-F05 | P1 | Revocation and sender identity are separate from measurement validity | Explicit source-claimed provenance; DERIVED DB record, no MEASURED promotion | E2 live emitter trust not yet proven |
| E4-F06 | P1 | Broad public HTTP ingress would duplicate PQP API | Local AF_UNIX endpoint only; E4 never registers PQP API route | Production Unix group/service permissions must be approved |
| E4-F07 | P1 | Unknown schema grants and historical migrations | DBA approval and pg_catalog grant checks; SQL is additive-free | Live DB state unknown; DBA must provision restricted role |
| E4-F08 | P1 | NGINX/PQP `trustProxy:true` and first XFF are existing risks | No E4 route edits; separate PQP/E2 cutover blocker | Requires PQP-owner remediation before gateway cutover |
| E4-F09 | P1 | E3 stable event ID is segment scoped | Explicit scope carried into spool, uniqueness/digest conflict checks | Durable segment manifest authority is E3/E4 future work |
| E4-F10 | P1 | No independent organizational signing keys in inputs | Key-free package with release signature enforcement on staging | Signature and host acceptance still BLOCKED |
| E4-F11 | P1 | E4 API initially allowed unbounded registered client waits | Payload 64 KiB, UNIX-only 0600 socket, 5-second socket timeout, sequential admission | Rate limiter and deliberate client-flood test on staging still required |
| E4-F12 | P1 | Source raw SHA cannot be recomputed without raw log | `canonical_sha256` independently recomputed, raw hash explicitly source-claimed | Upstream raw artifact verified via E2/E3 approved emitter in integration |

This register records design/code observations from E4 development, not defects observed running in production. Previous packages and GitHub `main` were inspected read-only.
