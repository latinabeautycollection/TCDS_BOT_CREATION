# Production dependency reconciliation (read-only)

GitHub repository: `latinabeautycollection/TCDS_BOT_CREATION`, branch `main`. Checked 2026-10-12. Git **commit** `ef985e28f41a56b5b5d25252aacdb1ab456888b0`; separate git **tree** `66ef202c6989ba92678e2282648af71f77da8a35`. These hashes identify repository state, **not live deployment**.

EIF Git blob SHAs:

- Envoy edge schema `c3accaf127d40614560145ddf080a543090bad20`
- Network fingerprint schema `0856c693fe65d0f2d4a87932a545bc1c7a0d50d3`
- Evidence correlation schema `d3ebed9c9bcfe1f0543060a27162da44344979ce`
- `pqp_telemetry_spool.json` `84f6e1d8d9c1358b101695424a70d83861c65ca9`
- `pqp_evidence_completeness.json` `7816d027047466ad2ee3556668779cc073cacf19`

Existing production `apps/pqp-api/src/routes/pqp.ts` already owns `/api/pqp/session/start`, `/api/pqp/edge`, `/api/pqp/score/:sessionId`; E4 creates **no** competing HTTP API. `server.ts` still has `trustProxy: true`; forward-header remediation is PQP/E2-owned and is a blocking cutover dependency. Current `nginx/pqp.conf` directly proxies to `127.0.0.1:8088` on port 80. E2 v1.3 declares `trustedHopApproved=false`, and E3 v1.3 reports an unproven E2 access-log emitter. None of this is changed by E4.

Source archives and SHA-256s: see `reports/INPUT_DEPENDENCY_INVENTORY.json`. E1/E2/E3/ENVY.1A are **candidate artifacts**, not proof that the Linode runs them. No independently signed organizational release receipts were supplied.
