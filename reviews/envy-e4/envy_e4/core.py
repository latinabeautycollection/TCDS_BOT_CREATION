"""Strict producer authentication and E3 v1.3 evidence validation (stdlib only)."""
from __future__ import annotations
import datetime as dt, hashlib, hmac, json, os, re, stat, time

class Reject(ValueError):
    def __init__(self,code):self.code=code;super().__init__(code)

def no_duplicates(pairs):
    d={}
    for k,v in pairs:
        if k in d:raise Reject('DUPLICATE_JSON_KEY')
        d[k]=v
    return d

def parse(b,max_bytes=65536):
    if not isinstance(b,bytes) or len(b)>max_bytes:raise Reject('PAYLOAD_SIZE')
    try:return json.loads(b.decode('utf-8'),object_pairs_hook=no_duplicates,parse_constant=lambda _:(_ for _ in ()).throw(Reject('NONFINITE_JSON')))
    except (UnicodeError,json.JSONDecodeError,RecursionError) as exc:raise Reject('BAD_JSON') from exc

def canonical(v):return json.dumps(v,sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()
def sha(v):return hashlib.sha256(v if isinstance(v,bytes) else canonical(v)).hexdigest()
def timestamp(s):
    if not isinstance(s,str) or len(s)>40 or not s.endswith('Z'):raise Reject('INVALID_TIMESTAMP')
    try: d=dt.datetime.fromisoformat(s.replace('Z','+00:00'))
    except ValueError as exc:raise Reject('INVALID_TIMESTAMP') from exc
    if d.utcoffset()!=dt.timedelta(0):raise Reject('INVALID_TIMESTAMP')
    return d.timestamp()

def tree(v,depth=0):
    if depth>8:raise Reject('NESTING_LIMIT')
    if isinstance(v,dict):
        if len(v)>64:raise Reject('FIELDS_LIMIT')
        for k,x in v.items():
            if len(k)>80 or re.sub('[^a-z0-9]','',k.lower()) in ('password','authorization','proxyauthorization','cookie','setcookie','apikey','token','secret','cvv','cardnumber','privatekey','payment'):raise Reject('SENSITIVE_KEY')
            tree(x,depth+1)
    elif isinstance(v,list):
        if len(v)>64:raise Reject('ARRAY_LIMIT')
        for x in v:tree(x,depth+1)
    elif isinstance(v,str):
        if len(v)>2048 or re.search(r'(?i)(bearer\s+|-----BEGIN|(?:password|token|authorization|api[_-]?key|cookie)\s*[:=]|https?://)',v):raise Reject('SENSITIVE_VALUE')
    elif v is not None and type(v) not in (bool,int,float):raise Reject('INVALID_VALUE')

E2_BINDING_FIELDS={'status','configSha256','receiptSha256','approvalId','transactionId','receiptStatus','sourceAuthentication'}
E3_KEYS={'schema_version','sensor_id','producer_event_id','collector_version','event_time_utc','observation_point','connection_role','provenance','source_authentication','visibility','collection_status','limitations','attributes','capture_completeness','producer_id_scope','tls_termination_attestation','source_sha256','canonical_sha256'}
SENSOR_ID=re.compile(r'^[A-Za-z0-9_.:-]{3,128}$')
EVENT_ID=re.compile(r'^[A-Za-z0-9_.:-]{1,128}$')
HEX=re.compile(r'^[a-f0-9]{64}$')

def validate_e3(ev,policy,producer):
    if not isinstance(ev,dict) or not E3_KEYS.issubset(ev) or set(ev)-E3_KEYS-{'e2_config_binding'}:raise Reject('E3_SCHEMA_MISMATCH')
    if 'e2_config_binding' in ev:
        b=ev['e2_config_binding']
        if not isinstance(b,dict) or set(b)!=E2_BINDING_FIELDS:raise Reject('E2_BINDING_SCHEMA')
        if b['status']!='MATCHED_LOCAL_RECEIPT_UNAUTHENTICATED' or b['sourceAuthentication']!='NOT_ESTABLISHED_E4_REQUIRED' or b['receiptStatus']!='STAGED_INACTIVE':raise Reject('E2_BINDING_AUTHORITY_INFLATION')
        for field in ('configSha256','receiptSha256'):
            if not isinstance(b[field],str) or not HEX.fullmatch(b[field]):raise Reject('E2_BINDING_HASH')
        for field,pattern in (('approvalId',r'[A-Z0-9-]{8,64}'),('transactionId',r'[a-f0-9]{32}')):
            if not isinstance(b[field],str) or not re.fullmatch(pattern,b[field]):raise Reject('E2_BINDING_ID')
    tree(ev)
    if ev['schema_version']!='1.3' or ev['collector_version']!='1.3.0':raise Reject('E3_VERSION')
    if not isinstance(ev['sensor_id'],str) or not SENSOR_ID.fullmatch(ev['sensor_id']) or ev['sensor_id']!=producer['sensor_id']:raise Reject('SENSOR_SCOPE')
    if not isinstance(ev['producer_event_id'],str) or not EVENT_ID.fullmatch(ev['producer_event_id']):raise Reject('EVENT_ID')
    if not isinstance(ev['attributes'],dict) or not isinstance(ev['limitations'],list):raise Reject('E3_TYPES')
    if ev['source_authentication']!='UNVERIFIED_E4_REQUIRED' or ev['capture_completeness']!='UNVERIFIED' or ev['tls_termination_attestation']!='NOT_VERIFIED_BY_E3':raise Reject('PROVENANCE_INFLATION')
    if ev['collection_status']!='SOURCE_CLAIMED' or ev['visibility']!='PARTIAL':raise Reject('PROVENANCE_INFLATION')
    if ev['provenance'] not in ('SOURCE_CLAIMED_ENVOY_ACCESS_LOG','PROVIDER_REPORTED'):raise Reject('UNSUPPORTED_PROVENANCE')
    if ev['observation_point']!=producer['capture_point']:raise Reject('CAPTURE_POINT_MISMATCH')
    if (ev['observation_point']=='ENVOY_LISTENER')!=(ev['provenance']=='SOURCE_CLAIMED_ENVOY_ACCESS_LOG'):raise Reject('CAPTURE_PROVENANCE_MISMATCH')
    if ev['provenance']=='PROVIDER_REPORTED' and producer['producer_kind']!='PROXY':raise Reject('PRODUCER_KIND')
    if ev['provenance']=='SOURCE_CLAIMED_ENVOY_ACCESS_LOG' and producer['producer_kind']!='ENVOY':raise Reject('PRODUCER_KIND')
    if any(k in ev['attributes'] for k in ('ja3','ja3s','ja4','ja4s','client_hello','server_hello')):raise Reject('UNMEASURED_HANDSHAKE')
    if not isinstance(ev['canonical_sha256'],str) or not HEX.fullmatch(ev['canonical_sha256']):raise Reject('CANONICAL_HASH')
    if not isinstance(ev['source_sha256'],str) or not HEX.fullmatch(ev['source_sha256']):raise Reject('SOURCE_HASH')
    proof={k:v for k,v in ev.items() if k!='canonical_sha256'}
    if not hmac.compare_digest(sha(proof),ev['canonical_sha256']):raise Reject('CANONICAL_HASH_MISMATCH')
    t=timestamp(ev['event_time_utc']);now=time.time()
    if t>now+policy['maxFutureSkewSeconds'] or now-t>policy['maxStaleSeconds']:raise Reject('EVENT_STALE_OR_FUTURE')
    # E3 raw source_sha256 is a source claim only: the raw source record is not included in E3's envelope.
    return ev

def load_registry(path):
    # The registry is the authority for producer identity and revocation.
    # Open it without following symlinks and reject writable/non-regular files.
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        st=os.fstat(fd)
        if (not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or
            st.st_mode&0o022 or st.st_uid not in (0,os.geteuid())):
            raise Reject('UNSAFE_PRODUCER_REGISTRY')
        raw=os.read(fd,131073)
        if len(raw)>131072:raise Reject('PAYLOAD_SIZE')
        data=parse(raw,131072)
    finally:
        os.close(fd)
    if not isinstance(data,dict) or set(data)!={'version','producers'} or data['version']!='1':raise Reject('REGISTRY_SCHEMA')
    ids=set()
    for p in data['producers']:
        if set(p)!={'sensor_id','key_id','producer_kind','capture_point','uid','key_file','valid_from','valid_until','revoked'}:raise Reject('REGISTRY_FIELDS')
        if p['sensor_id'] in ids or type(p['uid']) is not int or p['revoked'] not in (True,False):raise Reject('REGISTRY_COLLISION')
        ids.add(p['sensor_id'])
        if p['producer_kind'] not in ('ENVOY','PROXY') or p['capture_point'] not in ('ENVOY_LISTENER','BRIGHT_DATA_INTEGRATION'):raise Reject('REGISTRY_KIND')
        if (p['producer_kind']=='ENVOY')!=(p['capture_point']=='ENVOY_LISTENER'):raise Reject('REGISTRY_KIND')
    return data

def key_bytes(filename):
    fd=os.open(filename,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        s=os.fstat(fd)
        if not stat.S_ISREG(s.st_mode) or s.st_nlink!=1 or s.st_mode&0o077 or s.st_uid not in (0,os.geteuid()):raise Reject('UNSAFE_KEY_FILE')
        k=os.read(fd,129)
        if len(k)<32 or len(k)>64:raise Reject('KEY_LENGTH')
        return k
    finally:os.close(fd)

def check_envelope(wrapper,producer,policy,peer_uid,allow_historical=False):
    if not isinstance(wrapper,dict) or set(wrapper)!={'version','sensor_id','key_id','nonce','issued_at','event','hmac_sha256'}:raise Reject('ENVELOPE_SCHEMA')
    if wrapper['version']!='1' or wrapper['sensor_id']!=producer['sensor_id'] or wrapper['key_id']!=producer['key_id'] or peer_uid!=producer['uid']:raise Reject('SENDER_IDENTITY')
    if producer['revoked'] or not (timestamp(producer['valid_from'])<=time.time()<=timestamp(producer['valid_until'])):raise Reject('REVOKED_OR_EXPIRED')
    if not isinstance(wrapper['nonce'],str) or not re.fullmatch('[0-9a-f]{32}',wrapper['nonce']):raise Reject('INVALID_NONCE')
    when=timestamp(wrapper['issued_at'])
    if not allow_historical and abs(time.time()-when)>policy['maxEnvelopeSkewSeconds']:raise Reject('ENVELOPE_CLOCK')
    body={k:v for k,v in wrapper.items() if k!='hmac_sha256'}
    mac=hmac.new(key_bytes(producer['key_file']),canonical(body),hashlib.sha256).hexdigest()
    if not isinstance(wrapper['hmac_sha256'],str) or not hmac.compare_digest(mac,wrapper['hmac_sha256']):raise Reject('BAD_SIGNATURE')
    return validate_e3(wrapper['event'],policy,producer)

def sign_event(event,producer,key,nonce,issued_at):
    w={'version':'1','sensor_id':producer['sensor_id'],'key_id':producer['key_id'],'nonce':nonce,'issued_at':issued_at,'event':event}
    w['hmac_sha256']=hmac.new(key,canonical(w),hashlib.sha256).hexdigest()
    return w
