import unittest
from envy_e4.handoff import unattributed_hint
from test_core import event
class Handoff(unittest.TestCase):
 def test_absent_session_preserved(self):
  h=unattributed_hint(event());self.assertIsNone(h['session_id']);self.assertIsNone(h['run_id']);self.assertEqual(h['correlation_status'],'UNATTRIBUTED')
 def test_client_request_id_only_hint(self):
  e=event();e['attributes']['request_id']='unverified-abc';h=unattributed_hint(e)
  self.assertEqual(h['hints']['request_id'],'unverified-abc')
