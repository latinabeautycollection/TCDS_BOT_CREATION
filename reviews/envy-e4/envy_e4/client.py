"""Local E3-to-E4 Unix-socket sender. Keys supplied externally, never packaged."""
import argparse,datetime, json,os,secrets,socket,sys,stat
from .core import key_bytes,load_registry,parse,sign_event,Reject,canonical

def main():
    ap=argparse.ArgumentParser();ap.add_argument('--e3-jsonl',required=True);ap.add_argument('--registry',required=True);ap.add_argument('--sensor-id',required=True);ap.add_argument('--socket',required=True)
    a=ap.parse_args();reg=load_registry(a.registry)
    matches=[p for p in reg['producers'] if p['sensor_id']==a.sensor_id and p['uid']==os.geteuid()]
    if len(matches)!=1:raise Reject('SENDER_NOT_REGISTERED')
    p=matches[0];key=key_bytes(p['key_file'])
    count=0
    fd=os.open(a.e3_jsonl,os.O_RDONLY|os.O_NOFOLLOW)
    st=os.fstat(fd)
    if not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or st.st_size>67108864:
        os.close(fd);raise Reject('UNSAFE_E3_INPUT')
    with os.fdopen(fd,'rb') as f:
        for line in f:
            if len(line)>65536:raise Reject('E3_LINE_TOO_LARGE')
            ev=parse(line,65536)
            w=sign_event(ev,p,key,secrets.token_hex(16),datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds').replace('+00:00','Z'))
            with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as s:
                s.settimeout(8);s.connect(a.socket);s.sendall(canonical(w)+b'\n');resp=b''
                while not resp.endswith(b'\n') and len(resp)<8192:
                    chunk=s.recv(8192-len(resp))
                    if not chunk:break
                    resp+=chunk
            result=parse(resp,8192)
            if result.get('status') not in ('DURABLE','DUPLICATE'):
                print(json.dumps({'status':'FAILED','reason':result.get('code','UNSPECIFIED'),'accepted':count}),file=sys.stderr);return 2
            count+=1
    print(json.dumps({'status':'LOCAL_DURABLE_ONLY','count':count,'e4_to_db':'NOT_ACKNOWLEDGED'}));return 0
if __name__=='__main__':
    try:sys.exit(main())
    except (Reject,OSError,ValueError) as ex:print(json.dumps({'status':'FAIL','reason':str(ex)}),file=sys.stderr);sys.exit(2)
