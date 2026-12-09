# E4 resource-level ownership matrix

| Resource | Existing owner | E4 right | Forbidden | Proof |
|---|---|---|---|---|
| Envoy executable/systemd | ENVY-E1 | read signed receipt | install/restart | no E1 action in E4 |
| HTTP listener/HCM/routes/log emitter | ENVY-E2 | consume approved log evidence | configuration edits | E4 has no Envoy YAML mutation |
| Envoy log normalization | ENVY-E3 | consume E3 1.3 | rewrite producer data | strict original envelope verification |
| E4 Unix socket/spool/producer registry | ENVY-E4 | local read/write | external service takeover | `SO_PEERCRED`+HMAC; exclusive socket |
| `pqp.envy_sensors` | PQP DBA/ENVY.1A | SELECT only | INSERT or overwrite | `postgres.py` SELECT |
| `pqp.envy_observations`, `pqp.envy_protocol_details` | PQP DBA/ENVY.1A | proposed DBA-approved INSERT | DDL/UPDATE/DELETE | parameterized `postgres.py` |
| `pqp.envy_session_links` | PQP | none | unverified correlation write | database preflight denies writes |
| Existing `pqp.pqp_sessions`, `pqp.pqp_scores`, `pqp_edge_*` | PQP | none | scores, sessions, projection authority | no DML; deny privilege check |
| EIF `envoy-edge-event`, `network-fingerprint-event`, `evidence-correlation-event` | EIF | mapping/replay evidence only | alter contract or invent session/run | handoff proposal only |
| Passive TLS/JA3/JA4 | Suricata | cannot claim visibility | packet collection | code rejects JA fields |
| Bright Data and Multilogin | Existing owners | provider-reported metadata only | change profiles/proxies | no API client |
| CAX checkout / ARB capital | CAX/ARB | none | purchases/capital | zero CAX imports |
| NGINX/firewall/public ports | Platform | read-only regression | route/listener mutation | Unix socket only |

**Crucial limitation:** E4 may authenticate *sender possession of a key*, not prove retailer-edge network fingerprint. E4's local spool is NOT a new authoritative PQP database or EIF bus. The optional PG adapter must be DBA-approved.
