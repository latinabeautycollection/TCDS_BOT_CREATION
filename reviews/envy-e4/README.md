# TCDS ENVY-E4 v1.2.0 — Hardened Freeze Review Candidate

This is an inactive, unsigned staging package. E4 owns authenticated local receipt, durable spool, and optional separately approved ENVY.1A DML. No automatic deployment, routing, database migration or PQP scoring changes.

Local tests: `PYTHONPATH=. python -m unittest discover -s tests -p 'test_*.py' -v`.

**Production GO/NO-GO: NO-GO.** Read `docs/FINAL_FREEZE_BOUNDARIES.md` and `reports/V1_2_FINAL_CERTIFICATION.json` before installation. The current spool design performs full directory inventory scans and is not yet certified for large backlogs.


## Local hardening update (2026-11-02)

The v1.2.0 candidate has an offline staging-manifest compatibility fix and additional regression tests. See `docs/V1_2_1_LOCAL_HARDENING_ADDENDUM.md`. This remains an unsigned review candidate; no staging or production approval is implied.
