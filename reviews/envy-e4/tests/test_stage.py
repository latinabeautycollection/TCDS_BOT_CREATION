import hashlib,json,os,pathlib,subprocess,tempfile,unittest
from envy_e4.stage import stage,rollback,release_files
from envy_e4.core import sha,Reject

def approved_fp(public):
    result=subprocess.run(['openssl','pkey','-pubin','-in',str(public),'-outform','DER'],capture_output=True,check=True)
    digest=hashlib.sha256(result.stdout).hexdigest()
    # Offline test-only trust root. Production code has a fixed admin-owned path.
    from envy_e4 import stage as stage_module
    trust_file=pathlib.Path(tempfile.gettempdir())/('envy-e4-test-trust-'+str(os.getpid()))
    trust_file.write_text(digest+'\n')
    trust_file.chmod(0o600)
    stage_module.APPROVED_FINGERPRINT_RECORD=str(trust_file)
    return digest

def write_manifest(root):
    files=[]
    for item in sorted(root.rglob('*')):
        if item.is_file() and item.name not in ('MANIFEST_V1_2.json',):
            raw=item.read_bytes()
            files.append({'path':item.relative_to(root).as_posix(),'sha256':sha(raw),'size':len(raw)})
    manifest=root/'release/MANIFEST_V1_2.json'
    manifest.write_text(json.dumps({'version':'1.2.0','status':'UNSIGNED_STAGING_CANDIDATE','files':files},sort_keys=True,separators=(',',':')))
    manifest.chmod(0o600)
    return manifest

class Stage(unittest.TestCase):
 def test_actual_v12_manifest_is_accepted(self):
  root=pathlib.Path(__file__).resolve().parents[1]
  manifest=release_files(root)
  self.assertEqual(manifest.name,'MANIFEST_V1_2.json')

 def test_full_v12_candidate_stages_only_signed_payload(self):
  with tempfile.TemporaryDirectory() as d:
   private=pathlib.Path(d)/'private.pem';public=pathlib.Path(d)/'public.pem';sig=pathlib.Path(d)/'release.sig'
   mf=release_files(pathlib.Path(__file__).resolve().parents[1])
   for cmd in (['openssl','genpkey','-algorithm','Ed25519','-out',str(private)],['openssl','pkey','-in',str(private),'-pubout','-out',str(public)],['openssl','pkeyutl','-sign','-inkey',str(private),'-rawin','-in',str(mf),'-out',str(sig)]):
    result=subprocess.run(cmd,capture_output=True);self.assertEqual(result.returncode,0,result.stderr)
   public.chmod(0o600);sig.chmod(0o600)
   target=pathlib.Path(d)/'staged'
   record=stage(pathlib.Path(__file__).resolve().parents[1],target,'TCDS-CHG-E4-TEST',sig,public,approved_fp(public))
   self.assertTrue((target/'envy_e4/stage.py').is_file())
   self.assertFalse((target/'enterprise_vnext').exists())
   self.assertEqual(record['scope'],'E4_INACTIVE_CODE_ONLY')
   rollback(target,'TCDS-CHG-E4-TEST')

 def test_rejects_mutation_during_stage_copy(self):
  from unittest import mock
  from envy_e4 import stage as stage_module
  with tempfile.TemporaryDirectory() as d:
   root=pathlib.Path(d)/'input';root.mkdir();(root/'release').mkdir();(root/'README.md').write_text('E4 staging test')
   mf=write_manifest(root)
   private=pathlib.Path(d)/'private.pem';public=pathlib.Path(d)/'public.pem';sig=pathlib.Path(d)/'release.sig'
   for cmd in (['openssl','genpkey','-algorithm','Ed25519','-out',str(private)],['openssl','pkey','-in',str(private),'-pubout','-out',str(public)],['openssl','pkeyutl','-sign','-inkey',str(private),'-rawin','-in',str(mf),'-out',str(sig)]):
    r=subprocess.run(cmd,capture_output=True);self.assertEqual(r.returncode,0,r.stderr)
   public.chmod(0o600);sig.chmod(0o600)
   genuine=stage_module.shutil.copyfile
   def corrupt(src,dst):
    genuine(src,dst)
    if pathlib.Path(dst).name=='README.md':pathlib.Path(dst).write_text('CORRUPTED')
   public.chmod(0o600);sig.chmod(0o600)
   target=pathlib.Path(d)/'staged'
   with mock.patch.object(stage_module.shutil,'copyfile',side_effect=corrupt):
    with self.assertRaisesRegex(Reject,'FILE_MANIFEST_MISMATCH'):stage(root,target,'TCDS-CHG-TEST',sig,public,approved_fp(public))
   self.assertFalse(target.exists())
 def test_rejects_correct_signature_with_wrong_approved_fingerprint(self):
  with tempfile.TemporaryDirectory() as d:
   root=pathlib.Path(d)/'input';root.mkdir();(root/'release').mkdir();(root/'README.md').write_text('E4 signing trust test')
   mf=write_manifest(root)
   private=pathlib.Path(d)/'private.pem';public=pathlib.Path(d)/'public.pem';sig=pathlib.Path(d)/'release.sig'
   for cmd in (['openssl','genpkey','-algorithm','Ed25519','-out',str(private)],['openssl','pkey','-in',str(private),'-pubout','-out',str(public)],['openssl','pkeyutl','-sign','-inkey',str(private),'-rawin','-in',str(mf),'-out',str(sig)]):
    r=subprocess.run(cmd,capture_output=True);self.assertEqual(r.returncode,0,r.stderr)
   approved_fp(public)
   with self.assertRaisesRegex(Reject,'UNAUTHORIZED_RELEASE_SIGNER'):
    stage(root,pathlib.Path(d)/'staged','TCDS-CHG-TEST',sig,public,'0'*64)
 def test_rejects_unsafe_manifest_paths_and_duplicate_paths(self):
  with tempfile.TemporaryDirectory() as d:
   root=pathlib.Path(d);(root/'release').mkdir();(root/'README.md').write_text('E4')
   mf=root/'release/MANIFEST_V1_2.json'
   mf.write_text(json.dumps({'version':'1.2.0','status':'UNSIGNED_STAGING_CANDIDATE','files':[{'path':'../escape','sha256':sha((root/'README.md').read_bytes()),'size':2}]}))
   with self.assertRaisesRegex(Reject,'MANIFEST_PATH_UNSAFE'):release_files(root)
   mf.write_text(json.dumps({'version':'1.2.0','status':'UNSIGNED_STAGING_CANDIDATE','files':[{'path':'README.md','sha256':sha((root/'README.md').read_bytes()),'size':2},{'path':'README.md','sha256':sha((root/'README.md').read_bytes()),'size':2}]}))
   with self.assertRaisesRegex(Reject,'MANIFEST_FILE_INVALID'):release_files(root)

 def test_rejects_unsigned_current_candidate(self):
  with tempfile.TemporaryDirectory() as d:
   root=pathlib.Path(d)/'input';root.mkdir();(root/'release').mkdir();(root/'README.md').write_text('E4 staging test')
   write_manifest(root)
   with self.assertRaises((FileNotFoundError,Reject)):
    stage(root,pathlib.Path(d)/'staged','TCDS-CHG-TEST',pathlib.Path(d)/'bad.sig',pathlib.Path(d)/'bad.key','a'*64)

 def test_trusted_signed_inactive_stage_and_safe_rollback(self):
  with tempfile.TemporaryDirectory() as d:
   root=pathlib.Path(d)/'input';root.mkdir();(root/'release').mkdir();(root/'README.md').write_text('E4 staging test')
   mf=write_manifest(root)
   private=pathlib.Path(d)/'private.pem';public=pathlib.Path(d)/'public.pem';sig=pathlib.Path(d)/'test.sig'
   for cmd in (['openssl','genpkey','-algorithm','Ed25519','-out',str(private)],['openssl','pkey','-in',str(private),'-pubout','-out',str(public)],['openssl','pkeyutl','-sign','-inkey',str(private),'-rawin','-in',str(mf),'-out',str(sig)]):
    r=subprocess.run(cmd,capture_output=True);self.assertEqual(r.returncode,0,r.stderr)
   public.chmod(0o600);sig.chmod(0o600)
   target=pathlib.Path(d)/'staged';record=stage(root,target,'TCDS-CHG-TEST',sig,public,approved_fp(public))
   self.assertTrue((target/'README.md').is_file());self.assertEqual(record['scope'],'E4_INACTIVE_CODE_ONLY')
   with self.assertRaisesRegex(Reject,'STAGING_COLLISION'):stage(root,target,'TCDS-CHG-TEST',sig,public,approved_fp(public))
   result=rollback(target,'TCDS-CHG-TEST')
   self.assertTrue(result['evidencePreserved']);self.assertFalse(target.exists())
