import concurrent.futures,os,pathlib,tempfile,unittest
from envy_e4.spool import DurableSpool
from envy_e4.core import Reject
from envy_e4 import postgres

def race(args):
 root,i=args
 s=DurableSpool(root,10_000_000,1000)
 try:
  w={'sensor_id':'envoy-linode-gateway','nonce':f'{i:032x}','event':{'sensor_id':'envoy-linode-gateway','producer_event_id':'same','canonical_sha256':'f'*64}}
  return s.accept_authenticated(w,os.geteuid())['status']
 finally:s.close()

def nonce_race(args):
 root,i=args
 s=DurableSpool(root,10_000_000,1000)
 try:
  w={'sensor_id':'envoy-linode-gateway','nonce':'0'*32,'event':{'sensor_id':'envoy-linode-gateway','producer_event_id':'same','canonical_sha256':'f'*64}}
  try:return s.accept_authenticated(w,os.geteuid())['status']
  except Reject as ex:return ex.code
 finally:s.close()

class Freeze(unittest.TestCase):
 def test_process_race_16(self):
  with tempfile.TemporaryDirectory() as td:
   root=pathlib.Path(td)/'spool';root.mkdir(mode=0o700)
   with concurrent.futures.ProcessPoolExecutor(max_workers=8) as ex:results=list(ex.map(race,[(root,i) for i in range(16)]))
   self.assertEqual(results.count('DURABLE'),1)
   self.assertEqual(results.count('DUPLICATE'),15)
   self.assertEqual(len(list((root/'pending').glob('*.json'))),1)
 def test_process_nonce_race(self):
  with tempfile.TemporaryDirectory() as td:
   root=pathlib.Path(td)/'spool';root.mkdir(mode=0o700)
   with concurrent.futures.ProcessPoolExecutor(max_workers=8) as ex:results=list(ex.map(nonce_race,[(root,i) for i in range(16)]))
   self.assertEqual(results.count('DURABLE'),1)
   self.assertEqual(results.count('REPLAY_NONCE'),15)
 def test_nonce_not_consumed_when_event_quota_rejected(self):
  with tempfile.TemporaryDirectory() as td:
   root=pathlib.Path(td)/'spool';root.mkdir(mode=0o700)
   s=DurableSpool(root,1024,100)
   try:
    w={'sensor_id':'sensor','nonce':'0'*32,'event':{'sensor_id':'sensor','producer_event_id':'big','canonical_sha256':'f'*64,'attributes':{'data':'x'*2000}}}
    with self.assertRaisesRegex(Reject,'SPOOL_QUOTA'):s.accept_authenticated(w,os.geteuid())
    self.assertEqual(list((root/'nonces').iterdir()),[])
   finally:s.close()
 def test_numeric_db_validation(self):
  e={'provenance':'PROVIDER_REPORTED','sensor_id':'s','producer_event_id':'e','canonical_sha256':'f'*64,'attributes':{'status':True}}
  with self.assertRaisesRegex(Reject,'ENVELOPE_SCHEMA'):
   postgres.dispatch_one(None,e,os.geteuid(),'TCDS-DBA-test')
if __name__=='__main__':unittest.main()
