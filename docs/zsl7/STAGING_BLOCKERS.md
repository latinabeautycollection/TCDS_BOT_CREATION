# ZSL7 staging blockers

The ZSL7 V1.2 successor build `94a96acf-f654-41d3-b2f8-3c8dadd8164f` has **12 of 48 mandatory controls registered** in staging. All 11 ARB slices and all four advisory-lock probes were verified. Formal certification and activation remain pending.

## Shared routine permissions

The staging review covered 820 role-to-relation checks and found zero direct-write privilege findings. It also found 20 distinct foreign `SECURITY DEFINER` routines callable by all four ZSL7 roles through `PUBLIC`. The report identified seven additional trigger-only routines.

Archived ZSL ingest migrations show that these three routines write audit records or change ingest state and explicitly grant `zsl_ingest_worker` access.

- `zsl.append_audit_event(text, text, jsonb)`
- `zsl.append_ingest_audit_event(uuid, text, text, jsonb)`
- `zsl.transition_ingest_state(uuid, text)`

The staging catalog confirms that ZSL7 roles can execute these signatures through `PUBLIC`. Please confirm the approved caller roles for each shared write routine and identify the migration that should enforce those permissions. Include any production service or scheduled job that depends on an existing grant. That will let us test the targeted grant changes in staging and rerun `cross_domain_rbac_isolation` and `zsl7_write_scope_only`.

The full routine inventory and definition hashes are in `/tmp/zsl7-definer-review.2CtKcI/DEFINER_REVIEW.json` on `acquisition-platform`. The inventory includes PostGIS and other routines that need individual review before any grant changes.

## ZSL6 upstream authority

The verified ZSL6 authority binding is still pending. It is required for the connected ZSL7 certification run.
