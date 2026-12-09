"""Adversarial concurrency and SQL shape tests; not a substitute for PostgreSQL."""
import concurrent.futures,os,pathlib,tempfile,unittest,inspect
from envy_e4.spool import DurableSpool
from envy_e4.core import Reject
from envy_e4 import postgres

class Hardening(unittest.TestCase):
 def test_concurrent_idempotency_32_workers(self):
  with tempfile.TemporaryDirectory() as td:
   root=pathlib.Path(td)/'spool';root.mkdir(mode=0o700)
   envelope={'event':{'sensor_id':'envoy-linode-gateway','producer_event_id':'same-event','canonical_sha256':'f'*64}}
   def one(_):
    s=DurableSpool(root,1000000,100)
    try:return s.commit(envelope,os.geteuid())['status']
    finally:s.close()
   with concurrent.futures.ThreadPoolExecutor(max_workers=32) as ex:results=list(ex.map(one,range(64)))
   self.assertEqual(results.count('DURABLE'),1)
   self.assertEqual(results.count('DUPLICATE'),63)
   self.assertEqual(len(list((root/'pending').glob('*.json'))),1)
 def test_concurrent_conflict(self):
  with tempfile.TemporaryDirectory() as td:
   root=pathlib.Path(td)/'spool';root.mkdir(mode=0o700)
   def one(i):
    s=DurableSpool(root,1000000,100)
    try:
     try:return s.commit({'event':{'sensor_id':'sensor','producer_event_id':'id','canonical_sha256':str(i%2)*64}},os.geteuid())['status']
     except Reject as ex:return ex.code
    finally:s.close()
   with concurrent.futures.ThreadPoolExecutor(max_workers=16) as ex:results=list(ex.map(one,range(32)))
   self.assertEqual(results.count('DURABLE'),1)
   self.assertIn('CONFLICTING_EVENT_ID',results)
 def test_pg_insert_sql_shape(self):
  s=inspect.getsource(postgres.dispatch_one)
  self.assertIn("'DERIVED','PARTIAL','OBSERVED'",s)
  self.assertIn("getattr(exc,'sqlstate',None)!='23505'",s)
  self.assertNotIn('ON CONFLICT DO NOTHING',s.split('c.execute(')[-1])
 def test_nonce_process_collision(self):
  with tempfile.TemporaryDirectory() as td:
   root=pathlib.Path(td)/'spool';root.mkdir(mode=0o700)
   def one(_):
    s=DurableSpool(root,1000000,100)
    try:
     try:s.claim_nonce('sensor','a'*32,1000);return 'ACCEPT'
     except Reject as ex:return ex.code
    finally:s.close()
   with concurrent.futures.ThreadPoolExecutor(max_workers=16) as ex:results=list(ex.map(one,range(32)))
   self.assertEqual(results.count('ACCEPT'),1)
   self.assertEqual(results.count('REPLAY_NONCE'),31)
if __name__=='__main__':unittest.main()
