-- DBA EXECUTION ONLY. No DDL/DML. Must run under proposed E4 ingestion role.
SELECT current_user, current_database(), current_setting('server_version') AS postgres_version;
SELECT n.nspname, c.relname, c.relkind
 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='pqp' AND c.relname LIKE 'envy_%' ORDER BY c.relname;
SELECT conname, pg_get_constraintdef(oid) FROM pg_catalog.pg_constraint
 WHERE conrelid='pqp.envy_observations'::regclass ORDER BY conname;
SELECT has_table_privilege(current_user,'pqp.pqp_scores','INSERT,UPDATE,DELETE') AS can_mutate_scores,
       has_table_privilege(current_user,'pqp.pqp_sessions','INSERT,UPDATE,DELETE') AS can_mutate_sessions,
       has_table_privilege(current_user,'pqp.envy_observations','INSERT') AS can_insert_envy_observations,
       has_table_privilege(current_user,'pqp.envy_protocol_details','INSERT') AS can_insert_envy_protocol_details;
-- Capture explicit EXPLAIN evidence on disposable staging only:
-- EXPLAIN (ANALYZE, BUFFERS, WAL, SETTINGS) SELECT ... WHERE sensor_id=? AND producer_event_id=?;
