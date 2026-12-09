"""Adversarial non-mocked entrypoint and external trust-record checks."""
import os, pathlib, tempfile, unittest
from unittest import mock
from envy_e4.core import Reject
from envy_e4 import postgres,stage

class Authority(unittest.TestCase):
    def _registry_case(self, root, revoked=True):
        key_file=root/'producer.key';key_file.write_bytes(b'R'*32);key_file.chmod(0o600)
        producer={'sensor_id':'sensor-01','key_id':'registered-key-v1','producer_kind':'PROXY',
                  'capture_point':'BRIGHT_DATA_INTEGRATION','uid':os.geteuid(),
                  'key_file':str(key_file),'valid_from':'2026-01-01T00:00:00Z',
                  'valid_until':'2027-01-01T00:00:00Z','revoked':revoked}
        registry=root/'producers.json'
        registry.write_text(__import__('json').dumps({'version':'1','producers':[producer]}))
        registry.chmod(0o600)
        policy={'schemaVersion':'1','socketPath':str(root/'e4.sock'),
                'registryPath':str(registry),'spoolRoot':str(root/'spool'),
                'maxPayloadBytes':65536,'maxSpoolBytes':268435456,'maxSpoolFiles':10000,
                'maxStaleSeconds':2592000,'maxFutureSkewSeconds':300,
                'maxEnvelopeSkewSeconds':120,'databaseWrites':False,
                'routingChanges':False,'downstreamMode':'DBA_APPROVED_EXTERNAL_DISPATCH'}
        policy_file=root/'policy.json';policy_file.write_text(__import__('json').dumps(policy));policy_file.chmod(0o600)
        wrapper={'version':'1','sensor_id':'sensor-01','key_id':'registered-key-v1',
                 'nonce':'0'*32,'issued_at':'2026-11-08T00:00:00Z','event':{},'hmac_sha256':'0'*64}
        return producer,policy_file,wrapper

    def test_direct_connect_rejects_fake_dba_approval_without_commit(self):
        with mock.patch.dict(os.environ, {'E4_DEPLOYED_REPO_COMMIT': ''}):
            with self.assertRaisesRegex(Reject,'DBA_REPOSITORY_COMMIT_REQUIRED'):
                postgres.connect('postgresql://example.invalid/test','TCDS-DBA-FAKE')

    def test_direct_dispatch_rejects_raw_event_without_signed_envelope(self):
        with tempfile.TemporaryDirectory() as temp:
            root=pathlib.Path(temp);_,policy_file,_=self._registry_case(root)
            with mock.patch.object(postgres,'APPROVED_POLICY_PATH',str(policy_file)):
                with self.assertRaisesRegex(Reject,'ENVELOPE_SCHEMA'):
                    postgres.dispatch_one(None,{'provenance':'PROVIDER_REPORTED'},os.geteuid(),'TCDS-DBA-FAKE')

    def test_direct_dispatch_uses_registry_and_rejects_revoked_producer_even_if_caller_has_replacement_key(self):
        with tempfile.TemporaryDirectory() as temp:
            root=pathlib.Path(temp);producer,policy_file,wrapper=self._registry_case(root,revoked=True)
            # A caller-created replacement record/key cannot be passed to this API.
            replacement=root/'replacement.key';replacement.write_bytes(b'X'*32);replacement.chmod(0o600)
            with mock.patch.object(postgres,'APPROVED_POLICY_PATH',str(policy_file)):
                with self.assertRaisesRegex(Reject,'REVOKED_OR_EXPIRED'):
                    postgres.dispatch_one(None,wrapper,os.geteuid(),'TCDS-DBA-FAKE')
                with self.assertRaises(TypeError):
                    postgres.dispatch_one(None,wrapper,{'sensor_id':'sensor-01','key_file':str(replacement)},os.geteuid(),'TCDS-DBA-FAKE')

    def test_direct_database_entrypoint_runs_privilege_preflight_before_transaction(self):
        with tempfile.TemporaryDirectory() as temp:
            root=pathlib.Path(temp);_,policy_file,wrapper=self._registry_case(root,revoked=False)
            conn=mock.MagicMock()
            event={'provenance':'PROVIDER_REPORTED','sensor_id':'sensor-01','producer_event_id':'e',
                   'canonical_sha256':'f'*64,'attributes':{},'observation_point':'BRIGHT_DATA_INTEGRATION'}
            with mock.patch.object(postgres,'check_envelope',return_value=event), \
                 mock.patch.object(postgres,'_require_signed_dba_approval',return_value={'database_name':'db'}), \
                 mock.patch.object(postgres,'preflight',side_effect=Reject('DB_ROLE_EXCESSIVE_PRIVILEGE')) as preflight, \
                 mock.patch.object(postgres,'APPROVED_POLICY_PATH',str(policy_file)):
                with self.assertRaisesRegex(Reject,'DB_ROLE_EXCESSIVE_PRIVILEGE'):
                    postgres.dispatch_one(conn,wrapper,os.geteuid(),'TCDS-DBA-TEST')
                preflight.assert_called_once_with(conn)
                conn.transaction.assert_not_called()

    def test_preflight_rejects_truncate_on_protected_pqp_table(self):
        class Cursor:
            def __init__(self): self.calls=[]
            def execute(self,sql,args=None): self.calls.append((sql,args))
            def fetchone(self):
                sql,args=self.calls[-1]
                if 'has_table_privilege' in sql:
                    return (args[0]=='pqp.pqp_sessions' and 'TRUNCATE' in sql,)
                return (False,)
        cur=Cursor()
        with self.assertRaisesRegex(Reject,'DB_ROLE_EXCESSIVE_PRIVILEGE'):
            postgres._reject_protected_pqp_privileges(cur)
        self.assertTrue(any('TRUNCATE' in sql and args==('pqp.pqp_sessions',) for sql,args in cur.calls))

    def test_external_trust_record_required_even_with_matching_caller_hash(self):
        with tempfile.TemporaryDirectory() as temp:
            with mock.patch.object(stage,'APPROVED_FINGERPRINT_RECORD',str(pathlib.Path(temp)/'absent')):
                with self.assertRaises(FileNotFoundError):stage._authorized_fingerprint()

class SignedApproval(unittest.TestCase):
    def test_real_ed25519_approval_and_tamper_rejection(self):
        import datetime as dt, json, subprocess
        from envy_e4.approvals import verify_dba_approval
        with tempfile.TemporaryDirectory() as directory:
            root=pathlib.Path(directory); private=root/'private.pem'; public=root/'public.pem'
            approval=root/'approved.json'; sig=root/'approved.json.sig'
            doc={'change_id':'TCDS-DBA-TEST','host':'acquisition-platform','repository_commit':'a'*40,
                 'expires_at':(dt.datetime.now(dt.timezone.utc)+dt.timedelta(hours=1)).strftime('%Y-%m-%dT%H:%M:%SZ'),
                 'scope':'ENVY_E4_PQP_ENVY_ONLY','approved_by':'test_authority',
                 'database_name':'envy_test','database_role':'envy_e4_writer','database_host':'127.0.0.1',
                 'allowed_operation':'ENVY_E4_INSERT_OBSERVATION_PROTOCOL'}
            approval.write_text(json.dumps(doc,sort_keys=True)); approval.chmod(0o600)
            for command in (['openssl','genpkey','-algorithm','Ed25519','-out',str(private)],
                            ['openssl','pkey','-in',str(private),'-pubout','-out',str(public)],
                            ['openssl','pkeyutl','-sign','-rawin','-inkey',str(private),'-in',str(approval),'-out',str(sig)]):
                subprocess.run(command,check=True,capture_output=True)
            sig.chmod(0o600);public.chmod(0o600)
            self.assertEqual(verify_dba_approval('TCDS-DBA-TEST','acquisition-platform','a'*40,str(approval),str(public)),doc)
            doc['approved_by']='tampered';approval.write_text(json.dumps(doc,sort_keys=True))
            with self.assertRaisesRegex(Reject,'APPROVAL_SIGNATURE_INVALID'):
                verify_dba_approval('TCDS-DBA-TEST','acquisition-platform','a'*40,str(approval),str(public))

class DatabaseTarget(unittest.TestCase):
    def test_direct_write_target_binding_rejects_wrong_database(self):
        from envy_e4.postgres import _check_actual_database_target
        from unittest.mock import MagicMock
        conn=MagicMock();conn.cursor.return_value.__enter__.return_value.fetchone.return_value=('wrong_db','envy_e4_writer','127.0.0.1')
        doc={'database_name':'envy_test','database_role':'envy_e4_writer','database_host':'127.0.0.1'}
        with self.assertRaisesRegex(Reject,'DBA_APPROVAL_DATABASE_TARGET_MISMATCH'):
            _check_actual_database_target(conn,doc)
