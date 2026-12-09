# ENVY E3 → E4 authority bridge (review candidate)

E3 adds `e2_config_binding` as strictly *local* consistency evidence. E4 accepts this additional object only with an exact seven-field schema and with `status=MATCHED_LOCAL_RECEIPT_UNAUTHENTICATED` and `sourceAuthentication=NOT_ESTABLISHED_E4_REQUIRED`. It must never imply authorized E2 deployment, measured retailer TLS/JA3/JA4, PQP session linkage, or authenticated sensor provenance.

E4 remains the producer transport/HMAC verifier, not an E2 release-authority verifier. E2 release and staging receipt signer provenance must be authenticated separately by an approved trusted release verifier prior to integrated staging. E3 never writes PostgreSQL; E4 must not determine PQP sessions or scoring. EIF projections requiring `session_id` / `run_id` can only be emitted after PQP-owned correlation.

E3 source-event ID is scoped to a log segment. Duplicate handling is keyed by `(sensor_id,producer_event_id)` downstream; segment identity, log rotation, and replay must be integration-tested against the actual emitter.

No production network, routes, firewall, Nginx, PQP or database schema modifications authorized.
