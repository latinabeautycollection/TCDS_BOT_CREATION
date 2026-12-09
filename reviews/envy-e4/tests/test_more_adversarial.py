import unittest
from envy_e4.core import *
from test_core import event,now
import test_core
class More(unittest.TestCase):
 def test_stale(self):
  t=test_core.E4('test_valid');t.setUp()
  try:
   e=event();e['event_time_utc']='2021-01-01T00:00:00Z';e['canonical_sha256']=sha({k:v for k,v in e.items() if k!='canonical_sha256'})
   with self.assertRaisesRegex(Reject,'EVENT_STALE_OR_FUTURE'):check_envelope(t.wrap(e),t.p,t.policy,t.p['uid'])
  finally:t.doCleanups()
 def test_signature_binding_to_event(self):
  t=test_core.E4('test_valid');t.setUp()
  try:
   w=t.wrap();w['event']['producer_event_id']='changed'
   with self.assertRaisesRegex(Reject,'BAD_SIGNATURE'):check_envelope(w,t.p,t.policy,t.p['uid'])
  finally:t.doCleanups()
 def test_no_correlated_identity_hallucination(self):
  from envy_e4.handoff import unattributed_hint
  h=unattributed_hint(event())
  self.assertEqual(h['correlation_status'],'UNATTRIBUTED');self.assertIsNone(h['run_id'])
