"""Unix socket, SO_PEERCRED + per-producer HMAC E4 ingest, no public listeners."""
import argparse,json,os,pathlib,signal,socket,struct,sys,time,stat
from .core import Reject,check_envelope,load_registry,parse
from .spool import DurableSpool

def policy_load(path):
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        st=os.fstat(fd)
        if (not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or
            st.st_mode&0o022 or st.st_uid not in (0,os.geteuid())):
            raise Reject('UNSAFE_POLICY_FILE')
        raw=os.read(fd,65537)
        if len(raw)>65536:raise Reject('PAYLOAD_SIZE')
        p=parse(raw,65536)
    finally:
        os.close(fd)
    required={'schemaVersion','socketPath','registryPath','spoolRoot','maxPayloadBytes','maxSpoolBytes','maxSpoolFiles','maxStaleSeconds','maxFutureSkewSeconds','maxEnvelopeSkewSeconds','databaseWrites','routingChanges','downstreamMode'}
    if not isinstance(p,dict) or set(p)!=required or p['schemaVersion']!='1' or p['databaseWrites'] is not False or p['routingChanges'] is not False or p['downstreamMode']!='DBA_APPROVED_EXTERNAL_DISPATCH':raise Reject('POLICY_SCHEMA')
    for k,lo,hi in [('maxPayloadBytes',1024,65536),('maxSpoolBytes',1048576,1073741824),('maxSpoolFiles',1,100000),('maxStaleSeconds',60,31536000),('maxFutureSkewSeconds',0,300),('maxEnvelopeSkewSeconds',1,300)]:
        if type(p[k]) is not int or not lo<=p[k]<=hi:raise Reject('POLICY_BOUNDS')
    for k in ('socketPath','registryPath','spoolRoot'):
        if not isinstance(p[k],str) or not os.path.isabs(p[k]) or '..' in pathlib.Path(p[k]).parts:raise Reject('POLICY_PATH')
    return p

def receive(conn,max_bytes):
    buf=bytearray()
    while len(buf)<=max_bytes:
        chunk=conn.recv(min(8192,max_bytes+1-len(buf)))
        if not chunk:break
        buf+=chunk
        if b'\n' in chunk:break
    if len(buf)>max_bytes or b'\n' not in buf:raise Reject('MESSAGE_LENGTH')
    msg,tail=bytes(buf).split(b'\n',1)
    if tail:raise Reject('MULTIPLE_MESSAGES')
    return parse(msg,max_bytes)

def serve_once(conn,registry,policy,spool):
    # Linux Unix domain socket credentials bound by kernel; never trust JSON-supplied UID.
    cred=conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,struct.calcsize('3i'))
    _pid,uid,_gid=struct.unpack('3i',cred)
    wrapper=receive(conn,policy['maxPayloadBytes'])
    identity=wrapper.get('sensor_id') if isinstance(wrapper,dict) else None
    matches=[p for p in registry['producers'] if p['sensor_id']==identity and p['uid']==uid]
    if len(matches)!=1:raise Reject('UNKNOWN_PRODUCER')
    event=check_envelope(wrapper,matches[0],policy,uid)
    return spool.accept_authenticated(wrapper,uid)

def main():
    ap=argparse.ArgumentParser();ap.add_argument('command',choices=['check','serve','status']);ap.add_argument('--policy',required=True);args=ap.parse_args()
    p=policy_load(args.policy);reg=load_registry(p['registryPath'])
    if args.command=='check':print(json.dumps({'status':'VALID_POLICY','producer_count':len(reg['producers'])}));return 0
    spool=DurableSpool(p['spoolRoot'],p['maxSpoolBytes'],p['maxSpoolFiles'])
    try:
        if args.command=='status':
            count,size=spool.usage();counts={sub:len(list(spool.path(sub).glob('*.json'))) for sub in ('pending','acknowledged','quarantined','nonces')};print(json.dumps({'status':'LOCAL_SPOOL_ONLY','file_count':count,'bytes':size,'by_state':counts,'downstream':'DBA_APPROVAL_REQUIRED'}));return 0
        location=pathlib.Path(p['socketPath'])
        if location.exists() or location.is_symlink():raise Reject('SOCKET_ALREADY_OWNED')
        if location.parent.is_symlink() or not location.parent.is_dir() or location.parent.stat().st_mode&0o077 or location.parent.stat().st_uid not in (0,os.geteuid()):raise Reject('SOCKET_PARENT_UNSAFE')
        s=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
        try:
            s.bind(p['socketPath']);os.chmod(p['socketPath'],0o600);s.listen(32);s.settimeout(1)
            print(json.dumps({'status':'SERVING_LOCAL_ONLY','socket':p['socketPath']}),file=sys.stderr,flush=True)
            active=True
            def stop(*_):nonlocal active;active=False
            signal.signal(signal.SIGTERM,stop);signal.signal(signal.SIGINT,stop)
            while active:
                try:conn,_=s.accept()
                except socket.timeout:continue
                with conn:
                    conn.settimeout(5)
                    try:result=serve_once(conn,reg,p,spool)
                    except Reject as exc:result={'status':'REJECTED','code':exc.code}
                    except (OSError,ValueError):result={'status':'ERROR','code':'LOCAL_IO_FAILURE'}
                    try:conn.sendall(json.dumps(result,separators=(',',':')).encode()+b'\n')
                    except OSError:pass  # Client disconnect must not terminate the E4 daemon
        finally:s.close();location.unlink(missing_ok=True)
    finally:spool.close()
    return 0
if __name__=='__main__':
    try:sys.exit(main())
    except Reject as exc:print(json.dumps({'status':'FAIL','code':exc.code}),file=sys.stderr);sys.exit(2)
