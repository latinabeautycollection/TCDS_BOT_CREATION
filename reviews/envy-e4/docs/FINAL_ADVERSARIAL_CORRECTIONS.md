# Final E4 adversarial correction candidate — unsigned

1. The prior `connect()` and `dispatch_one()` accepted a plausible string
   starting `TCDS-DBA-`, even when these functions were invoked directly,
   bypassing the dispatcher CLI. Both entrypoints now independently require
   verification of an actual signed, scoped, unexpired DBA approval, matching
   the observed host and deployed repository commit. This verification remains
   fail-closed if the approval file, authorized public key or commit are absent.
2. `stage()` previously accepted a caller-selected expected signer fingerprint.
   A caller who supplied a new public key and matching fingerprint could have
   established its own trust. It now also requires an independent, root/admin
   provisioned `/etc/tcds/trust/envy-e4-release-spki.sha256` record. The supplied fingerprint must match that record
   and the actual verified public key. Do not package or self-generate that
   approval record as part of the release.
3. Existing stage post-copy verification, E3/E4 contract compatibility, HMAC,
   spool and PQP ownership boundaries remain in place.

The production DBA approval record still requires independently approved
scope for the actual database target and release; the current code validates
its existing `ENVY_E4_PQP_ENVY_ONLY` scope, host, commit, change and expiration.
A DBA must verify database name, server identity, grants and tables in the
actual catalog. No database write, migration or service deployment is authorized.

The historical baseline is retained unchanged. This is an unsigned offline
review candidate pending signed release transitions and real integration tests.

4. Signed DBA authorization now additionally requires exact `database_name`,
   `database_role`, `database_host` and `allowed_operation` fields. The adapter
   compares name, role and observed server address (or `local_socket`) with
   `current_database()`, `current_user` and `inet_server_addr()` before database
   writes. This is deliberately incompatible with older, underspecified approval
   JSON; the DBA must issue a *new* properly scoped and signed record.
5. Approval verification pins the approval JSON, signature and public key to
   open file descriptors before OpenSSL verifies their exact bytes.
