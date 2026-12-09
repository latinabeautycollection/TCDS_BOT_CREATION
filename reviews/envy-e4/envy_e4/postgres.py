"""DBA-gated, optional psycopg3 adapter for exact ENVY.1A schema.

Only E4-enriched DERIVED observations may be inserted. E3's source claims must
never be promoted to MEASURED, and no session link/score writes are performed.
"""
import json,os,socket
from .approvals import verify_dba_approval
from .core import Reject,sha,check_envelope,load_registry

ALLOWED_SQL_TARGETS=('pqp.envy_sensors','pqp.envy_observations','pqp.envy_protocol_details')
APPROVED_POLICY_PATH='/etc/tcds/envy-e4/policy.json'
PROTECTED_PQP_TABLES=(
    'pqp.pqp_scores','pqp.pqp_sessions','pqp.pqp_edge_events',
    'pqp.pqp_edge_log_ingest','pqp.pqp_edge_http_events',
    'pqp.pqp_edge_fingerprint_events','pqp.envy_session_links',
)


def _reject_protected_pqp_privileges(cur):
    # TRUNCATE is a distinct PostgreSQL privilege; it is not covered by
    # INSERT/UPDATE/DELETE and can destroy protected PQP records.
    for table in PROTECTED_PQP_TABLES:
        cur.execute(
            "SELECT has_table_privilege(current_user,%s,'INSERT, UPDATE, DELETE, TRUNCATE')",
            (table,),
        )
        result=cur.fetchone()
        if not result or result[0]:
            raise Reject('DB_ROLE_EXCESSIVE_PRIVILEGE')

def _check_actual_database_target(conn, doc):
    # Database/role/server are observed from PostgreSQL, not self-reported DSN
    # strings or the caller. Read-only query occurs before any write.
    with conn.cursor() as cur:
        cur.execute("SELECT current_database(), current_user, COALESCE(inet_server_addr()::text, 'local_socket')")
        observed=cur.fetchone()
    if not observed or tuple(observed)!=(doc['database_name'],doc['database_role'],doc['database_host']):
        raise Reject('DBA_APPROVAL_DATABASE_TARGET_MISMATCH')

def _require_signed_dba_approval(approval,conn=None):
    # Security boundary is enforced on *every* database entry point, including
    # direct calls that bypass the dispatcher CLI.
    if not isinstance(approval,str) or not approval.startswith('TCDS-DBA-'):
        raise Reject('DBA_APPROVAL_REQUIRED')
    repository_commit=os.environ.get('E4_DEPLOYED_REPO_COMMIT','')
    if not repository_commit:
        raise Reject('DBA_REPOSITORY_COMMIT_REQUIRED')
    doc=verify_dba_approval(approval,socket.gethostname(),repository_commit)
    if conn is not None:_check_actual_database_target(conn,doc)
    return doc


def connect(db_url,approval):
    _require_signed_dba_approval(approval)
    try:import psycopg
    except ImportError as exc:raise Reject('PSYCOPG3_DEPENDENCY_MISSING') from exc
    conn=psycopg.connect(db_url,autocommit=True,connect_timeout=5,options='-c statement_timeout=5000 -c lock_timeout=1000 -c search_path=pg_catalog')
    try:
        _require_signed_dba_approval(approval,conn)
    except BaseException:
        conn.close()
        raise
    return conn

def preflight(conn):
    # Fail closed on any pre-existing write privilege outside the approved ENVY observation tables.
    with conn.cursor() as c:
        c.execute("SELECT to_regclass('pqp.envy_observations')::text, to_regclass('pqp.envy_protocol_details')::text, to_regclass('pqp.envy_sensors')::text")
        if any(x is None for x in c.fetchone()):raise Reject('MISSING_ENVY_TABLES')
        c.execute("SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls FROM pg_catalog.pg_roles WHERE rolname=current_user")
        role=c.fetchone()
        if not role or any(role):raise Reject('DB_ROLE_EXCESSIVE_PRIVILEGE')
        c.execute("SELECT has_schema_privilege(current_user,'pqp','CREATE')")
        if c.fetchone()[0]:raise Reject('DB_ROLE_EXCESSIVE_PRIVILEGE')
        _reject_protected_pqp_privileges(c)
        for tb in ('pqp.envy_observations','pqp.envy_protocol_details','pqp.envy_sensors','pqp.envy_tls_details','pqp.envy_network_details','pqp.envy_capture_capabilities'):
            c.execute("SELECT has_table_privilege(current_user,%s,'UPDATE,DELETE,TRUNCATE,TRIGGER')",(tb,))
            if c.fetchone()[0]:raise Reject('DB_ROLE_EXCESSIVE_PRIVILEGE')
        c.execute("SELECT has_table_privilege(current_user,'pqp.envy_observations','INSERT'), has_table_privilege(current_user,'pqp.envy_observations','SELECT'), has_table_privilege(current_user,'pqp.envy_protocol_details','INSERT'), has_table_privilege(current_user,'pqp.envy_sensors','SELECT')")
        if not all(c.fetchone()):raise Reject('DB_ROLE_MISSING_REQUIRED_GRANTS')
        c.execute("SELECT conname FROM pg_constraint WHERE conrelid='pqp.envy_observations'::regclass AND conname='envy_observations_sensor_id_producer_event_id_key'")
        if not c.fetchone():raise Reject('DB_IDEMPOTENCY_CONSTRAINT_MISSING')

def dispatch_one(conn,wrapper,peer_uid,approval):
    """Authenticated, DBA-gated one-event database entry point.

    Accepts only the signed producer envelope and kernel-derived peer UID.
    It loads policy from the fixed administrator-controlled path, reloads the
    producer registry for every write, and resolves the producer itself.
    Callers cannot inject policy, producer, key path, or revoked-state data.
    """
    if not isinstance(wrapper,dict) or set(wrapper)!={'version','sensor_id','key_id','nonce','issued_at','event','hmac_sha256'}:
        raise Reject('ENVELOPE_SCHEMA')
    from .service import policy_load
    policy=policy_load(APPROVED_POLICY_PATH)
    registry=load_registry(policy['registryPath'])
    matches=[p for p in registry['producers']
             if p['sensor_id']==wrapper.get('sensor_id') and p['uid']==peer_uid]
    if len(matches)!=1:raise Reject('UNKNOWN_PRODUCER')
    producer=matches[0]
    ev=check_envelope(wrapper,producer,policy,peer_uid,allow_historical=True)
    if not isinstance(ev,dict):raise Reject('E3_EVENT_REQUIRED')
    _require_signed_dba_approval(approval,conn)
    preflight(conn)
    attrs=ev['attributes'];source=ev['sensor_id'];pid=ev['producer_event_id'];digest=ev['canonical_sha256']

    # Reject bool-as-integer and malformed SQL-bound values before touching PostgreSQL.
    for field in ('status','latency_ms'):
        if field in attrs and attrs[field] is not None and (type(attrs[field]) not in (int,float) or attrs[field]<0):
            raise Reject('INVALID_PROTOCOL_NUMERIC')
    if attrs.get('status') is not None and (type(attrs['status']) is not int or not 100<=attrs['status']<=599):
        raise Reject('INVALID_HTTP_STATUS')
    if attrs.get('protocol') is not None and not isinstance(attrs['protocol'],str):raise Reject('INVALID_PROTOCOL')
    # The record is DERIVED because its fields are E3 normalization products, not independently measured edge facts.
    provenance='DERIVED';sensor_kind='ENVOY' if ev['observation_point']=='ENVOY_LISTENER' else 'PROXY'
    try:
      with conn.transaction():
        with conn.cursor() as c:
            c.execute('SELECT id,kind,capture_point FROM pqp.envy_sensors WHERE name=%s', (source,))
            row=c.fetchone()
            if not row or row[1]!=sensor_kind or row[2]!=ev['observation_point']:raise Reject('SENSOR_DB_BINDING')
            sid=row[0]
            c.execute('SELECT canonical_sha256 FROM pqp.envy_observations WHERE sensor_id=%s AND producer_event_id=%s', (sid,pid))
            prior=c.fetchone()
            if prior:
                if prior[0]!=digest:raise Reject('CONFLICTING_EVENT_ID')
                return 'DUPLICATE'
            # Explicitly no ON CONFLICT DO NOTHING, which would mask conflicting event identities.
            c.execute('''INSERT INTO pqp.envy_observations
            (sensor_id,producer_event_id,observed_at,event_type,observation_point,connection_role,
             request_id,method,provenance,visibility,status,limitation,raw_sha256,canonical_sha256,attributes)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id''',
            (sid,pid,ev['event_time_utc'],'HTTP_ACCESS_LOG' if sensor_kind=='ENVOY' else 'PROXY_PROVIDER_REPORT',ev['observation_point'],ev['connection_role'],attrs.get('request_id'),'E3_NORMALIZATION','DERIVED','PARTIAL','OBSERVED','NOT_AUTHENTICATED_SENSOR_MEASUREMENT;NO_SESSION_CORRELATION',ev['source_sha256'],digest,json.dumps({'source_claimed_provenance':ev['provenance'],'observed_fields':attrs,'authorship':'E4_AUTHENTICATED_SENDER_NOT_SENSOR_MEASUREMENT'})))
            oid=c.fetchone()[0]
            c.execute('''INSERT INTO pqp.envy_protocol_details
              (observation_id,protocol,http_method,http_status,http_version,proxy_provider,proxy_endpoint_label,proxy_exit_ip,proxy_latency_ms,details)
              VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)''',
              (oid,attrs.get('protocol','PROXY'),attrs.get('method'),attrs.get('status'),attrs.get('protocol'),attrs.get('provider'),attrs.get('endpoint_label'),attrs.get('exit_ip'),attrs.get('latency_ms'),json.dumps({'source_unverified':True,'E4_ingest':True})))
    except Exception as exc:
        # A competing transaction may commit the same producer ID after our SELECT.
        # The failed transaction is rolled back before checking its committed digest.
        if getattr(exc,'sqlstate',None)!='23505':raise
        with conn.cursor() as c:
            c.execute('''SELECT o.canonical_sha256 FROM pqp.envy_observations o
                       JOIN pqp.envy_sensors s ON s.id=o.sensor_id
                       WHERE s.name=%s AND o.producer_event_id=%s''',(source,pid))
            existing=c.fetchone()
        if existing and existing[0]==digest:return 'DUPLICATE'
        if existing:raise Reject('CONFLICTING_EVENT_ID') from exc
        raise
    return 'COMMITTED' 
