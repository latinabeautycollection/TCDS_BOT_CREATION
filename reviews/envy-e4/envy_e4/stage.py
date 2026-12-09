"""Inactive-only, E4-owned release staging and reversible code rollback.
Organizational Ed25519 signature and operator change approval required.
Never installs E4 as a service, starts it or deletes any spool evidence.
"""
import argparse,ctypes,errno,hashlib,json,os,pathlib,re,shutil,stat,subprocess,sys,tempfile
from .core import Reject,sha,parse

def checked_parent(dest):
    p=pathlib.Path(dest)
    if not p.is_absolute() or '..' in p.parts or p.is_symlink():
        raise Reject('UNSAFE_STAGE_ROOT')
    try:
        resolved=p.parent.resolve(strict=True)
    except OSError as exc:
        raise Reject('STAGE_PARENT_MISSING_OR_UNSAFE') from exc
    if resolved!=p.parent:
        raise Reject('STAGE_PARENT_MISSING_OR_UNSAFE')
    if not p.parent.is_dir():
        raise Reject('STAGE_PARENT_MISSING_OR_UNSAFE')
    st=os.stat(p.parent,follow_symlinks=False)
    if st.st_mode&0o022 or st.st_uid not in (0,os.geteuid()):
        raise Reject('UNSAFE_STAGE_PARENT')
    for ancestor in p.parent.parents:
        ast=os.lstat(ancestor)
        if stat.S_ISLNK(ast.st_mode) or not stat.S_ISDIR(ast.st_mode):
            raise Reject('STAGE_PARENT_MISSING_OR_UNSAFE')
        if ancestor!=pathlib.Path('/') and (ast.st_mode&0o002) and not (ast.st_mode&stat.S_ISVTX):
            raise Reject('UNSAFE_STAGE_PARENT')

def release_files(root):
    """Validate the package's single v1.2 release manifest and exact file inventory."""
    base=pathlib.Path(root)
    if not base.is_dir() or base.is_symlink():
        raise Reject('RELEASE_ROOT_UNSAFE')
    release_dir=base/'release'
    if release_dir.is_symlink() or not release_dir.is_dir():
        raise Reject('RELEASE_MANIFEST_MISSING')
    manifests=sorted(release_dir.glob('MANIFEST*.json'))
    if len(manifests)!=1:
        raise Reject('RELEASE_MANIFEST_AMBIGUOUS')
    manifest=manifests[0]
    if manifest.is_symlink() or not manifest.is_file():
        raise Reject('RELEASE_MANIFEST_UNSAFE')
    data=parse(manifest.read_bytes(),131072)
    if not isinstance(data,dict) or set(data)!={'version','status','files'}:
        raise Reject('MANIFEST_SCHEMA')
    if data['status']!='UNSIGNED_STAGING_CANDIDATE' or data['version']!='1.2.0':
        raise Reject('MANIFEST_VERSION')
    if not isinstance(data['files'],list) or not data['files']:
        raise Reject('MANIFEST_FILES')
    declared={}
    for item in data['files']:
        if not isinstance(item,dict) or set(item)!={'path','sha256','size'}:
            raise Reject('MANIFEST_FILE_SCHEMA')
        rel=item['path']
        if (not isinstance(rel,str) or not rel or rel.startswith('/') or
            '\\\\' in rel or '\\x00' in rel or
            any(part in ('','.','..') for part in rel.split('/'))):
            raise Reject('MANIFEST_PATH_UNSAFE')
        if rel in declared or not isinstance(item['sha256'],str) or not re.fullmatch(r'[a-f0-9]{64}',item['sha256']):
            raise Reject('MANIFEST_FILE_INVALID')
        if type(item['size']) is not int or item['size']<0:
            raise Reject('MANIFEST_FILE_INVALID')
        declared[rel]=(item['sha256'],item['size'])
    physical={}
    for item in base.rglob('*'):
        relpath=item.relative_to(base)
        if '__pycache__' in relpath.parts or relpath.parts[0]=='enterprise_vnext':
            continue
        rel=relpath.as_posix()
        if item.is_symlink():
            raise Reject('RELEASE_SYMLINK')
        if item.is_dir():
            continue
        if not item.is_file():
            raise Reject('RELEASE_SPECIAL_FILE')
        if item==manifest:
            continue
        raw=item.read_bytes()
        physical[rel]=(sha(raw),len(raw))
    if declared!=physical:
        raise Reject('FILE_MANIFEST_MISMATCH')
    return manifest

def _open_trusted_regular(path):
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
    st=os.fstat(fd)
    if (not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or
        st.st_uid not in (0,os.geteuid()) or st.st_mode&0o022):
        os.close(fd)
        raise Reject('UNTRUSTED_SIGNATURE_ASSET')
    return fd

# Provisioned by an administrator after explicit release-owner authorization.
# The CLI-supplied fingerprint is *not* itself an authority.
APPROVED_FINGERPRINT_RECORD='/etc/tcds/trust/envy-e4-release-spki.sha256'

def _authorized_fingerprint():
    fd=_open_trusted_regular(APPROVED_FINGERPRINT_RECORD)
    try:
        raw=os.read(fd,128)
    finally:
        os.close(fd)
    try:
        value=raw.decode('ascii').strip()
    except UnicodeError as exc:
        raise Reject('TRUST_RECORD_INVALID') from exc
    if not re.fullmatch(r'[a-f0-9]{64}',value):
        raise Reject('TRUST_RECORD_INVALID')
    return value

def signature(manifest,sign_path,public_key,approved_spki_sha256):
    if not isinstance(approved_spki_sha256,str) or not re.fullmatch(r"[a-f0-9]{64}",approved_spki_sha256):
        raise Reject("APPROVED_SIGNER_FINGERPRINT_REQUIRED")
    if not __import__('hmac').compare_digest(approved_spki_sha256,_authorized_fingerprint()):
        raise Reject('UNAUTHORIZED_RELEASE_SIGNER')
    # Pin all three inputs by descriptor to avoid path replacement between
    # validation and OpenSSL's read.
    fds=[]
    try:
        for path in (manifest,sign_path,public_key):
            fds.append(_open_trusted_regular(path))
        mfd,sfd,kfd=fds
        # Fingerprint is provided from an independent approval record, NOT from the signed bundle.
        key_der=subprocess.run(['openssl','pkey','-pubin','-in',f'/proc/self/fd/{kfd}','-outform','DER'],capture_output=True,timeout=5,pass_fds=tuple(fds))
        if key_der.returncode or not key_der.stdout or not __import__('hmac').compare_digest(hashlib.sha256(key_der.stdout).hexdigest(),approved_spki_sha256):
            raise Reject('UNAUTHORIZED_RELEASE_SIGNER')
        args=['openssl','pkeyutl','-verify','-pubin','-inkey',f'/proc/self/fd/{kfd}',
              '-rawin','-in',f'/proc/self/fd/{mfd}','-sigfile',f'/proc/self/fd/{sfd}']
        result=subprocess.run(args,capture_output=True,timeout=5,pass_fds=tuple(fds))
        if result.returncode:
            raise Reject('RELEASE_SIGNATURE_INVALID')
    finally:
        for fd in fds:
            try:os.close(fd)
            except OSError:pass

def stage(root,target,change_id,sign_path,public_key,approved_spki_sha256=None):
    if not change_id.startswith('TCDS-CHG-'):raise Reject('CHANGE_ID_REQUIRED')
    checked_parent(target)
    manifest=release_files(root)
    signature(manifest,sign_path,public_key,approved_spki_sha256)
    dest=pathlib.Path(target)
    if dest.exists() or dest.is_symlink():raise Reject('STAGING_COLLISION')
    receipt=dest.parent/(dest.name+'.receipt.json')
    if receipt.exists() or receipt.is_symlink():raise Reject('RECEIPT_COLLISION')
    tmp=pathlib.Path(tempfile.mkdtemp(prefix='.envy-e4-',dir=dest.parent))
    try:
        manifest_data=parse(manifest.read_bytes(),131072)
        payload=set(item['path'] for item in manifest_data['files'])
        payload.add(manifest.relative_to(root).as_posix())
        for x in pathlib.Path(root).rglob('*'):
            rel=x.relative_to(root)
            if '__pycache__' in rel.parts or rel.parts[0]=='enterprise_vnext':continue
            if rel.as_posix() not in payload:
                continue
            y=tmp/rel
            if x.is_symlink():raise Reject('RELEASE_SYMLINK')
            if x.is_dir():y.mkdir(parents=True,exist_ok=True,mode=0o700)
            elif x.is_file():
                y.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(x,y);os.chmod(y,0o600)
        # Independently revalidate COPIED bytes and exact inventory before publication.
        # This closes the source-check/copy TOCTOU gap without trusting prior reads.
        try:
            copied_manifest=release_files(tmp)
            if copied_manifest.read_bytes()!=manifest.read_bytes():
                raise Reject('STAGED_MANIFEST_DRIFT')
        except Reject:
            raise
        except (OSError,ValueError) as exc:
            raise Reject('STAGED_PAYLOAD_VERIFICATION_FAILED') from exc
        libc=ctypes.CDLL(None,use_errno=True)
        if not hasattr(libc,'renameat2'):
            raise Reject('ATOMIC_NOREPLACE_UNAVAILABLE')
        rc=libc.renameat2(-100,os.fsencode(tmp),-100,os.fsencode(dest),1)
        if rc!=0:
            err=ctypes.get_errno()
            if err==errno.EEXIST:raise Reject('STAGING_COLLISION')
            raise OSError(err,os.strerror(err))
        # A code-only receipt; durable spool is deliberately never in staging tree.
        record={'target':str(dest),'releaseManifestSha256':sha(manifest.read_bytes()),'changeId':change_id,'scope':'E4_INACTIVE_CODE_ONLY'}
        fd=os.open(receipt,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o600)
        try:
            with os.fdopen(fd,'wb') as f:f.write(json.dumps(record,sort_keys=True).encode());f.flush();os.fsync(f.fileno())
        except BaseException:
            receipt.unlink(missing_ok=True)
            if dest.exists() and not dest.is_symlink():
                shutil.rmtree(dest)
            raise
        dirfd=os.open(dest.parent,os.O_RDONLY|os.O_DIRECTORY)
        try:os.fsync(dirfd)
        finally:os.close(dirfd)
        return record
    finally:
        if tmp.exists():shutil.rmtree(tmp)

def rollback(target,change_id):
    checked_parent(target)
    dest=pathlib.Path(target);receipt=dest.parent/(dest.name+'.receipt.json')
    if dest.is_symlink() or not dest.is_dir() or receipt.is_symlink() or not receipt.is_file():
        raise Reject('ROLLBACK_OWNERSHIP_MISSING')
    receipt_fd=os.open(receipt,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        receipt_stat=os.fstat(receipt_fd)
        if (not stat.S_ISREG(receipt_stat.st_mode) or receipt_stat.st_nlink!=1 or
            receipt_stat.st_uid not in (0,os.geteuid()) or receipt_stat.st_mode&0o022):
            raise Reject('ROLLBACK_RECEIPT_UNTRUSTED')
        raw=os.read(receipt_fd,8193)
        data=parse(raw,8192)
    finally:
        os.close(receipt_fd)
    if data.get('target')!=str(dest) or data.get('changeId')!=change_id or data.get('scope')!='E4_INACTIVE_CODE_ONLY':raise Reject('ROLLBACK_RECEIPT_MISMATCH')
    manifest=release_files(dest)
    if sha(manifest.read_bytes())!=data['releaseManifestSha256']:raise Reject('ROLLBACK_CODE_DRIFT')
    # Never touches /var/lib/tcds/envy-e4; operator must verify E4 daemon stopped.
    shutil.rmtree(dest);receipt.unlink()
    return {'status':'E4_CODE_ONLY_ROLLED_BACK','evidencePreserved':True}

def main():
    ap=argparse.ArgumentParser();ap.add_argument('command',choices=['stage','rollback']);ap.add_argument('--root',default=str(pathlib.Path(__file__).resolve().parents[1]));ap.add_argument('--target',required=True);ap.add_argument('--change-id',required=True);ap.add_argument('--signature',default='/etc/tcds/envy-e4/release-manifest.sig');ap.add_argument('--trusted-key',default='/etc/tcds/trust/tcds-release-public.pem');ap.add_argument('--approved-inactive-only',action='store_true');ap.add_argument('--approved-key-spki-sha256',help='Required for stage: external management-approved DER/SPKI SHA256');a=ap.parse_args()
    if not a.approved_inactive_only:raise Reject('OPERATOR_INACTIVE_APPROVAL_REQUIRED')
    result=stage(a.root,a.target,a.change_id,a.signature,a.trusted_key,a.approved_key_spki_sha256) if a.command=='stage' else rollback(a.target,a.change_id)
    print(json.dumps(result));return 0
if __name__=='__main__':
    try:sys.exit(main())
    except (Reject,OSError) as e:print(json.dumps({'status':'FAIL','code':e.code if isinstance(e,Reject) else 'STAGING_IO_ERROR'}),file=sys.stderr);sys.exit(2)
