import json,pathlib,tempfile,unittest
from envy_e4.core import Reject
from envy_e4.service import policy_load
class Policy(unittest.TestCase):
 def test_known_policy_example(self):
  path=pathlib.Path(__file__).resolve().parents[1]/'config/policy.example.json'
  self.assertEqual(policy_load(path)['databaseWrites'],False)
 def test_banned_unknown_key(self):
  path=pathlib.Path(__file__).resolve().parents[1]/'config/policy.example.json'
  v=json.loads(path.read_text());v['publicHttpListener']=True
  with tempfile.TemporaryDirectory() as d:
   f=pathlib.Path(d)/'policy';f.write_text(json.dumps(v));f.chmod(0o600)
   with self.assertRaisesRegex(Reject,'POLICY_SCHEMA'):policy_load(f)
