import json,os,pathlib,socket,struct,tempfile,time,unittest
from envy_e4.core import sha,sign_event
from envy_e4.service import serve_once,policy_load
from envy_e4.spool import DurableSpool
from test_core import event,now
class IPC(unittest.TestCase):
 def test_unix_socket_kernel_credentials(self):
  with tempfile.TemporaryDirectory() as d:
   f=pathlib.Path(d)/'key';f.write_bytes(b'K'*32);f.chmod(0o600)
   p={'sensor_id':'envoy-linode-gateway','key_id':'one','producer_kind':'ENVOY','capture_point':'ENVOY_LISTENER','uid':os.geteuid(),'key_file':str(f),'valid_from':'2026-01-01T00:00:00Z','valid_until':'2027-01-01T00:00:00Z','revoked':False}
   registry={'version':'1','producers':[p]}
   store=pathlib.Path(d)/'store';store.mkdir(mode=0o700)
   spool=DurableSpool(store,1000000,100)
   a,b=socket.socketpair(socket.AF_UNIX)
   try:
    w=sign_event(event(),p,b'K'*32,'3'*32,now())
    a.sendall(json.dumps(w).encode()+b'\n')
    policy={'maxPayloadBytes':65536,'maxStaleSeconds':2592000,'maxFutureSkewSeconds':300,'maxEnvelopeSkewSeconds':120}
    receipt=serve_once(b,registry,policy,spool)
    self.assertEqual(receipt['status'],'DURABLE')
   finally:a.close();b.close();spool.close()
