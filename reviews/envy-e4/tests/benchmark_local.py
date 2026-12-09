"""Representative local 1000-event spool benchmark, NOT production or PG throughput."""
import datetime,hashlib,hmac,json,os,pathlib,resource,secrets,statistics,tempfile,time
from envy_e4.core import sha,sign_event,check_envelope
from envy_e4.spool import DurableSpool

def now():return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds').replace('+00:00','Z')

def run(n=1000):
 with tempfile.TemporaryDirectory() as d:
  root=pathlib.Path(d);keyfile=root/'key';keyfile.write_bytes(b'X'*32);keyfile.chmod(0o600)
  who={'sensor_id':'envoy-linode-gateway','key_id':'benchmark-key','producer_kind':'ENVOY','capture_point':'ENVOY_LISTENER','uid':os.geteuid(),'key_file':str(keyfile),'valid_from':'2026-01-01T00:00:00Z','valid_until':'2027-01-01T00:00:00Z','revoked':False}
  policy={'maxStaleSeconds':2592000,'maxFutureSkewSeconds':300,'maxEnvelopeSkewSeconds':120}
  spoolroot=root/'spool';spoolroot.mkdir(mode=0o700)
  spool=DurableSpool(spoolroot,100000000,50000);samples=[];start=time.perf_counter()
  try:
   for j in range(n):
    ev={'schema_version':'1.3','sensor_id':who['sensor_id'],'producer_event_id':f'seg:{j}','collector_version':'1.3.0','event_time_utc':now(),'observation_point':'ENVOY_LISTENER','connection_role':'ENVOY_GATEWAY_HTTP','provenance':'SOURCE_CLAIMED_ENVOY_ACCESS_LOG','source_authentication':'UNVERIFIED_E4_REQUIRED','visibility':'PARTIAL','collection_status':'SOURCE_CLAIMED','limitations':['NO_RETAILER_TLS'],'attributes':{'method':'GET','protocol':'HTTP/1.1','status':200},'capture_completeness':'UNVERIFIED','producer_id_scope':'SEGMENT','tls_termination_attestation':'NOT_VERIFIED_BY_E3','source_sha256':'f'*64}
    ev['canonical_sha256']=sha(ev)
    w=sign_event(ev,who,b'X'*32,secrets.token_hex(16),now())
    a=time.perf_counter();check_envelope(w,who,policy,os.geteuid());spool.accept_authenticated(w,os.geteuid());samples.append((time.perf_counter()-a)*1000)
   elapsed=time.perf_counter()-start
   result={'scope':'LOCAL_HMAC_VALIDATE_AND_FSYNC_SPOOL_ONLY','environment':'AUTHORING_CONTAINER','events':n,'elapsed_seconds':round(elapsed,3),'events_per_second':round(n/elapsed,1),'p50_ms':round(statistics.median(samples),4),'p95_ms':round(sorted(samples)[int(.95*(len(samples)-1))],4),'p99_ms':round(sorted(samples)[int(.99*(len(samples)-1))],4),'max_rss_kib':resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,'spool_file_count':spool.usage()[0],'spool_bytes':spool.usage()[1],'postgresql_wal_bytes':'NOT_MEASURED','envoy_gateway_latency':'NOT_MEASURED'}
   print(json.dumps(result,indent=2))
  finally:spool.close()
if __name__=='__main__':run()
