# ENVY-E4 v1.2 — integration boundary and release conditions

**Code-complete hardening candidate, not a signed production freeze.**

## Ownership
- E1 owns Envoy binary/install. E2 owns HCM, listener, routing, access-log emitter. E3 owns normalizer. E4 owns authenticated local receipt and spool and optional DBA-authorized ENVY.1A observation/protocol inserts.
- PQP owns session/run correlation, EIF projections, scoring and existing `pqp_edge_*`. No direct E4 writes to those tables.
- No CAX, ARB, NGINX, Suricata, Bright Data or Multilogin mutations.
- Repo main commit observed `ef985e28f41a56b5b5d25252aacdb1ab456888b0`, distinct Git tree `66ef202c6989ba92678e2282648af71f77da8a35`; deployed host SHA not established.

## Actual database mapping
- `pqp.envy_sensors`: SELECT by name; verify kind/capture_point.
- `pqp.envy_observations`: INSERT sensor_id, producer_event_id, observed_at, event_type, observation_point, connection_role, request_id, method, provenance=DERIVED, visibility=PARTIAL, status=OBSERVED, limitation, raw_sha256, canonical_sha256, attributes.
- `pqp.envy_protocol_details`: INSERT observation_id, protocol, http_method, http_status, http_version, proxy_provider, proxy_endpoint_label, proxy_exit_ip, proxy_latency_ms, details.
- `pqp.envy_tls_details`, `pqp.envy_network_details`, `pqp.envy_session_links`, `pqp.envy_capture_capabilities`: NO WRITES. E4 does not claim support for these yet.
- No migration is applied. ENVY.1A 001–003 remain independently DBA owned.

## Explicit remaining blockers
1. Disposable PostgreSQL real migration/catalog/role tests, transaction faults, race tests, EXPLAIN ANALYZE and WAL benchmarks.
2. Full E2-owned Envoy access-log emitter integrated with E3, E4 and PQP on a representative host; NGINX/CAX regressions.
3. Spool O(N) scan performance under backlog (local 1000-event test is not sufficient). Establish approved bounded retention and quota-index recovery design before high-volume operation.
4. Independent release signature, verified deployed E1/E2/E3/ENVY.1A hashes, DBA approval and Linode acceptance.
5. Host-level power loss, SIGKILL, disk-full, inode, filesystem race and key rotation acceptance.

**Never claim that HMAC authentication proves retailer-facing TLS or JA3/JA4 measurements.**
