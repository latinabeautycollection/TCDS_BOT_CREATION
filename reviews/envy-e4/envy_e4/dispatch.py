"""Explicit DBA-approved, optional, one-shot PostgreSQL dispatcher.
No process starts on installation. No PQP correlation or scoring authority.
"""
import argparse,fcntl,json,os,sys,socket
from .core import Reject,load_registry,sha,validate_e3
from .service import policy_load
from .spool import DurableSpool
from .postgres import connect,preflight,dispatch_one,APPROVED_POLICY_PATH
from .approvals import verify_dba_approval

def main():
    ap=argparse.ArgumentParser();ap.add_argument('--policy',required=True);ap.add_argument('--database-url-env',default='ENVY_E4_DATABASE_URL');ap.add_argument('--dba-approval',required=True);ap.add_argument('--max-batch',type=int,default=100);ap.add_argument('--enable-postgres',action='store_true');args=ap.parse_args()
    if not args.enable_postgres:raise Reject('DB_DISPATCH_EXPLICIT_ENABLE_REQUIRED')
    if not 1<=args.max_batch<=500:raise Reject('UNSAFE_BATCH')
    if os.path.abspath(args.policy)!=APPROVED_POLICY_PATH:raise Reject('UNAPPROVED_POLICY_PATH')
    p=policy_load(APPROVED_POLICY_PATH);reg=load_registry(p['registryPath']);dsn=os.environ.get(args.database_url_env)
    if not dsn:raise Reject('DATABASE_URL_MISSING')
    verify_dba_approval(args.dba_approval,socket.gethostname(),os.environ.get('E4_DEPLOYED_REPO_COMMIT',''))
    root=p['spoolRoot'];lock=os.open(root+'/dispatch.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    try:
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError as exc:raise Reject('DISPATCH_ALREADY_RUNNING') from exc
        spool=DurableSpool(root,p['maxSpoolBytes'],p['maxSpoolFiles'])
        try:
            conn=connect(dsn,args.dba_approval)
            try:
                preflight(conn);count=0
                for item in spool.pending()[:args.max_batch]:
                    record=spool._load(item)
                    wrapper=record['envelope']; ev=wrapper['event']
                    # The database entry point independently reloads the approved
                    # registry and resolves the producer; no caller-supplied key record.
                    try:
                        dispatch_one(conn,wrapper,record['peer_uid'],args.dba_approval)
                    except Reject as err:
                        if err.code in ('CONFLICTING_EVENT_ID','SENSOR_DB_BINDING','UNSUPPORTED_PROVENANCE'):
                            spool.quarantine(item.name);continue
                        raise
                    spool.acknowledge(item.name);count+=1
                print(json.dumps({'status':'BATCH_COMMITTED','acknowledged':count,'scope':'ENVY_ONLY_NO_PQP_SESSION_WRITES'}));return 0
            finally:conn.close()
        finally:spool.close()
    finally:os.close(lock)
if __name__=='__main__':
    try:sys.exit(main())
    except (Reject,OSError) as exc:
        print(json.dumps({'status':'FAIL','code':exc.code if isinstance(exc,Reject) else 'IO_ERROR'}),file=sys.stderr);sys.exit(2)
