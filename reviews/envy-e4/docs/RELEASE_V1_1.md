# ENVY-E4 v1.1.0 — Hardened staging candidate

This is not a production-certified release. E4 owns local authenticated receipt, HMAC validation, bounded durable spool, optional DBA-authorized ENVY.1A observation/protocol insert and an unattributed PQP handoff contract.

Production hard stops: verified PostgreSQL migrations and grants, real SQL performance tests, multi-process power-loss and resource-exhaustion tests, E2→E3→E4→PQP staging integration, organizational signing, target-host acceptance and independent change approval.

Do not enable the optional database dispatcher until DBA authorization and catalog preflight have been verified on a disposable instance.
