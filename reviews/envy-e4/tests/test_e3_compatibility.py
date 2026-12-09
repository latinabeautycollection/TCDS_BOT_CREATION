import hashlib,importlib.util,json,os,pathlib,subprocess,sys,tempfile,unittest,zipfile
from envy_e4.core import check_envelope,sign_event,Reject

class RealE3Compat(unittest.TestCase):
 EXPECTED_E3_SHA256 = "a28b1acdaf5f6c2e8e71c056d2f9708618ce7cc8ab932ccc5d57887f9e182c86"
 def test_real_e3_normalized_envelope(self):
    candidate=pathlib.Path(__file__).resolve().parents[1]/'fixtures/e3_original_normalizer.zip'
    self.assertTrue(candidate.exists(),'the test fixture must contain the corrected E3 release')
    self.assertEqual(hashlib.sha256(candidate.read_bytes()).hexdigest(),self.EXPECTED_E3_SHA256,'E3 compatibility fixture must match the exact corrected freeze candidate')
    with tempfile.TemporaryDirectory() as t:
     with zipfile.ZipFile(candidate) as z:z.extractall(t)
     script='''import json,sys; from envy_e3.telemetry import normalize; x={"method":"GET","protocol":"HTTP/1.1","request_id":"req-123","status":200,"duration_ms":2,"event_time_utc":__import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat().replace("+00:00","Z"),"producer_event_id":"segment-file:3"}; print(json.dumps(normalize(x,"envoy-linode-gateway")))'''
     env={**os.environ,'PYTHONPATH':str(pathlib.Path(t)/'TCDS_ENVY_E3')}
     r=subprocess.run([sys.executable,'-S','-c',script],capture_output=True,text=True,env=env)
     self.assertEqual(r.returncode,0,r.stderr)
     e=json.loads(r.stdout)
     from envy_e4.core import validate_e3
     p={'sensor_id':'envoy-linode-gateway','capture_point':'ENVOY_LISTENER','producer_kind':'ENVOY'}
     policy={'maxStaleSeconds':2592000,'maxFutureSkewSeconds':300}
     self.assertEqual(validate_e3(e,policy,p)['producer_event_id'],'segment-file:3')
