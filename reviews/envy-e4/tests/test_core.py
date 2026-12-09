import datetime,hashlib,hmac,json,os,pathlib,stat,tempfile,time,unittest
from envy_e4.core import *
from envy_e4.spool import DurableSpool

def now():return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds').replace('+00:00','Z')

def event(sensor='envoy-linode-gateway',name='seg:1'):
    e={'schema_version':'1.3','sensor_id':sensor,'producer_event_id':name,'collector_version':'1.3.0',
      'event_time_utc':now(),'observation_point':'ENVOY_LISTENER','connection_role':'ENVOY_GATEWAY_HTTP',
      'provenance':'SOURCE_CLAIMED_ENVOY_ACCESS_LOG','source_authentication':'UNVERIFIED_E4_REQUIRED',
      'visibility':'PARTIAL','collection_status':'SOURCE_CLAIMED','limitations':['NO_RETAILER_TLS'],'attributes':{'method':'GET','protocol':'HTTP/1.1','status':200},
      'capture_completeness':'UNVERIFIED','producer_id_scope':'SEGMENT','tls_termination_attestation':'NOT_VERIFIED_BY_E3','source_sha256':'f'*64}
    e['canonical_sha256']=sha(e);return e

class E4(unittest.TestCase):
 def setUp(self):
    self.t=tempfile.TemporaryDirectory();self.addCleanup(self.t.cleanup)
    root=pathlib.Path(self.t.name);self.key=root/'key';self.key.write_bytes(b'X'*32);self.key.chmod(0o600)
    self.p={'sensor_id':'envoy-linode-gateway','key_id':'key1','producer_kind':'ENVOY','capture_point':'ENVOY_LISTENER','uid':os.geteuid(),'key_file':str(self.key),'valid_from':'2026-01-01T00:00:00Z','valid_until':'2027-01-01T00:00:00Z','revoked':False}
    self.policy={'maxStaleSeconds':2592000,'maxFutureSkewSeconds':300,'maxEnvelopeSkewSeconds':120}
    self.store=root/'spool';self.store.mkdir(mode=0o700)
    self.spool=DurableSpool(self.store,1000000,100);self.addCleanup(self.spool.close)
 def wrap(self,e=None,nonce='0'*32):return sign_event(e or event(),self.p,b'X'*32,nonce,now())
 def accept(self,w):
    check_envelope(w,self.p,self.policy,os.geteuid())
    self.spool.claim_nonce(w['sensor_id'],w['nonce'],time.time())
    return self.spool.commit(w,os.geteuid())
 def test_e3_binding_validated_without_promoting_authority(self):
    e=event();e['e2_config_binding']={'status':'MATCHED_LOCAL_RECEIPT_UNAUTHENTICATED','configSha256':'a'*64,'receiptSha256':'b'*64,'approvalId':'TCDS-ENVY-E2-APPROVED','transactionId':'c'*32,'receiptStatus':'STAGED_INACTIVE','sourceAuthentication':'NOT_ESTABLISHED_E4_REQUIRED'}
    e['canonical_sha256']=sha({k:v for k,v in e.items() if k!='canonical_sha256'})
    self.assertEqual(check_envelope(self.wrap(e),self.p,self.policy,os.geteuid())['e2_config_binding']['sourceAuthentication'],'NOT_ESTABLISHED_E4_REQUIRED')
    e['e2_config_binding']['sourceAuthentication']='VERIFIED'
    e['canonical_sha256']=sha({k:v for k,v in e.items() if k!='canonical_sha256'})
    with self.assertRaisesRegex(Reject,'E2_BINDING_AUTHORITY_INFLATION'):check_envelope(self.wrap(e),self.p,self.policy,os.geteuid())
 def test_e3_binding_rejects_wrong_hash_and_extra_field(self):
    e=event();e['e2_config_binding']={'status':'MATCHED_LOCAL_RECEIPT_UNAUTHENTICATED','configSha256':'BAD','receiptSha256':'b'*64,'approvalId':'TCDS-ENVY-E2-APPROVED','transactionId':'c'*32,'receiptStatus':'STAGED_INACTIVE','sourceAuthentication':'NOT_ESTABLISHED_E4_REQUIRED'}
    e['canonical_sha256']=sha({k:v for k,v in e.items() if k!='canonical_sha256'})
    with self.assertRaisesRegex(Reject,'E2_BINDING_HASH'):check_envelope(self.wrap(e),self.p,self.policy,os.geteuid())
 def test_valid(self):self.assertEqual(self.accept(self.wrap())['status'],'DURABLE')
 def test_same_event_new_nonce_idempotent(self):
    w=self.wrap();self.accept(w)
    self.assertEqual(self.accept(self.wrap(nonce='1'*32))['status'],'DUPLICATE')
 def test_reused_nonce_is_rejected(self):
    self.accept(self.wrap())
    with self.assertRaisesRegex(Reject,'REPLAY_NONCE'):self.accept(self.wrap())
 def test_conflicting_event_id(self):
    e=event();self.accept(self.wrap(e))
    e['attributes']['status']=201;e['canonical_sha256']=sha({k:v for k,v in e.items() if k!='canonical_sha256'})
    with self.assertRaisesRegex(Reject,'CONFLICTING_EVENT_ID'):self.accept(self.wrap(e,nonce='1'*32))
 def test_fake_signature(self):
    w=self.wrap();w['hmac_sha256']='0'*64
    with self.assertRaisesRegex(Reject,'BAD_SIGNATURE'):check_envelope(w,self.p,self.policy,os.geteuid())
 def test_wrong_uid(self):
    with self.assertRaisesRegex(Reject,'SENDER_IDENTITY'):check_envelope(self.wrap(),self.p,self.policy,os.geteuid()+1)
 def test_revoked_key(self):
    self.p['revoked']=True
    with self.assertRaisesRegex(Reject,'REVOKED_OR_EXPIRED'):check_envelope(self.wrap(),self.p,self.policy,os.geteuid())
 def test_wrong_sensor(self):
    e=event(sensor='faker')
    with self.assertRaisesRegex(Reject,'SENSOR_SCOPE'):check_envelope(self.wrap(e),self.p,self.policy,os.geteuid())
 def test_wrong_capture_point(self):
    e=event();e['observation_point']='LINODE_EGRESS';e['canonical_sha256']=sha({k:v for k,v in e.items() if k!='canonical_sha256'})
    with self.assertRaisesRegex(Reject,'CAPTURE_POINT_MISMATCH'):check_envelope(self.wrap(e),self.p,self.policy,os.geteuid())
 def test_hash_tamper(self):
    e=event();e['attributes']['status']=400
    with self.assertRaisesRegex(Reject,'CANONICAL_HASH_MISMATCH'):check_envelope(self.wrap(e),self.p,self.policy,os.geteuid())
 def test_forced_measurement(self):
    e=event();e['source_authentication']='VERIFIED';e['canonical_sha256']=sha({k:v for k,v in e.items() if k!='canonical_sha256'})
    with self.assertRaisesRegex(Reject,'PROVENANCE_INFLATION'):check_envelope(self.wrap(e),self.p,self.policy,os.geteuid())
 def test_ja3_forgery(self):
    e=event();e['attributes']['ja3']='foo';e['canonical_sha256']=sha({k:v for k,v in e.items() if k!='canonical_sha256'})
    with self.assertRaisesRegex(Reject,'UNMEASURED_HANDSHAKE'):check_envelope(self.wrap(e),self.p,self.policy,os.geteuid())
 def test_duplicate_json(self):
    with self.assertRaisesRegex(Reject,'DUPLICATE_JSON_KEY'):parse(b'{"a":1,"a":2}')
 def test_nested_secret(self):
    e=event();e['attributes']['nested']={'authorization':'secret'};e['canonical_sha256']=sha({k:v for k,v in e.items() if k!='canonical_sha256'})
    with self.assertRaisesRegex(Reject,'SENSITIVE_KEY'):check_envelope(self.wrap(e),self.p,self.policy,os.geteuid())
 def test_unsupported_event_version(self):
    e=event();e['schema_version']='2';e['canonical_sha256']=sha({k:v for k,v in e.items() if k!='canonical_sha256'})
    with self.assertRaisesRegex(Reject,'E3_VERSION'):check_envelope(self.wrap(e),self.p,self.policy,os.geteuid())
 def test_bad_nonce(self):
    w=self.wrap();w['nonce']='abc';w['hmac_sha256']=hmac.new(b'X'*32,canonical({k:v for k,v in w.items() if k!='hmac_sha256'}),hashlib.sha256).hexdigest()
    with self.assertRaisesRegex(Reject,'INVALID_NONCE'):check_envelope(w,self.p,self.policy,os.geteuid())
 def test_recovery_pending(self):
    self.accept(self.wrap());files=self.spool.pending();self.assertEqual(len(files),1)
    new=DurableSpool(self.store,1000000,100)
    try:self.assertEqual(len(new.pending()),1);self.assertEqual(new._load(files[0])['state'],'DURABLE')
    finally:new.close()
 def test_postcommit_acknowledge(self):
    self.accept(self.wrap());p=self.spool.pending()[0]
    self.spool.acknowledge(p.name)
    self.assertFalse(p.exists());self.assertTrue((self.store/'acknowledged'/p.name).exists())
 def test_quarantine(self):
    self.accept(self.wrap());p=self.spool.pending()[0];self.spool.quarantine(p.name)
    self.assertEqual(len(self.spool.pending()),0);self.assertEqual(len(list((self.store/'quarantined').glob('*.json'))),1)
 def test_spool_quota(self):
    self.accept(self.wrap())
    small=DurableSpool(self.store,1000000,1)
    try:
      with self.assertRaisesRegex(Reject,'SPOOL_QUOTA'):
       small.commit(self.wrap(event(name='evt2'),nonce='2'*32),os.geteuid())
    finally:small.close()
 def test_pg_adapter_has_no_scores_writes(self):
    from envy_e4 import postgres
    import inspect
    s=inspect.getsource(postgres.dispatch_one)
    self.assertNotIn('INSERT INTO pqp.pqp_scores',s)
    self.assertNotIn('INSERT INTO pqp.pqp_sessions',s)
    self.assertIn('pqp.envy_observations',s)
 def test_producer_registry_validation(self):
    path=pathlib.Path(self.t.name)/'registry.json';path.write_text(json.dumps({'version':'1','producers':[self.p]}));path.chmod(0o600)
    self.assertEqual(load_registry(str(path))['producers'][0]['sensor_id'],self.p['sensor_id'])
 def test_oversized_json(self):
    with self.assertRaisesRegex(Reject,'PAYLOAD_SIZE'):parse(b'X'*70000)

if __name__=='__main__':unittest.main()
