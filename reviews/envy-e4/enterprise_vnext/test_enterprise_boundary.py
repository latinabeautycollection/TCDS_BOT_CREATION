import unittest,json,pathlib,subprocess,sys,tempfile,shutil
D=pathlib.Path(__file__).resolve().parent
class EnterpriseBoundaryTests(unittest.TestCase):
 def test_policy_fails_closed(self):
  p=json.loads((D/'boundary.json').read_text());self.assertTrue(p['fail_closed']);self.assertEqual(p['release_status'],'BUILD_CANDIDATE_NO_GO')
 def test_release_digest_passes(self):
  p=subprocess.run([sys.executable,str(D/'verify_release.py')],capture_output=True,text=True);self.assertEqual(p.returncode,0,p.stderr+p.stdout)
 def test_digest_tampering_detected(self):
  with tempfile.TemporaryDirectory() as t:
   x=pathlib.Path(t)/'copy';shutil.copytree(D.parent,x)
   manifest=json.loads((x/'enterprise_vnext'/'BASELINE_SHA256.json').read_text());rel=next(iter(manifest['files']))
   (x/rel).write_bytes((x/rel).read_bytes()+b'\nTAMPER')
   p=subprocess.run([sys.executable,str(x/'enterprise_vnext'/'verify_release.py')],capture_output=True,text=True)
   self.assertNotEqual(p.returncode,0)
 def test_no_certification_claim(self):
  p=json.loads((D/'boundary.json').read_text());self.assertIn('NO_GO',p['release_status'])
if __name__=='__main__':unittest.main()
