# ENVY-E4 capacity engineering and unresolved acceptance

**Measured** isolated authoring-container event ingest benchmark (1000 events, one sample): HMAC + strict E3 validation + consumed nonce + fsynced durable event receipts. `reports/LOCAL_PERFORMANCE.json` records throughput, p50/p95/p99 and max RSS. This is **not** PostgreSQL write throughput or E2/Envoy gateway latency.

**Illustrative extrapolation, NOT an executed load test:** At approximately 1,561 durable bytes per event including nonce (measured from this workload):

| Events | Approximate spool bytes (decimal) | Caveat |
|---|---:|---|
| 1,000,000 | 1.56 GB | Excludes filesystem inode/directory overhead, WAL and retained receipts |
| 10,000,000 | 15.6 GB | Retention/archival and incremental ack cleanup mandatory |
| 100,000,000 | 156 GB | Not viable on a 160-GB host without external archival/sharding |

Default E4 local policy limits spool to 256 MiB / 10,000 files, **including durable nonce/ack records**. It fails closed rather than silently overrunning the host. The policy will likely hit the file-count limit well before 256 MiB and needs operator-approved sizing based on measured Linode headroom.

**Release blockers:** no organizational signature, no trusted live E1/E2/E3 deployment receipts, no E2-owned emitter integration, no 100K/1M-event Linode benchmark, no fsync/power failure injections, no disposable PostgreSQL performance / privileges tests, no approved retention/archive lifecycle, no active PQP correlation adapter and no signed security/DBA/production certification. The DBA-gated `dispatch.py` is executable code but NOT enabled by default and NOT included in existing PQP service routing.
