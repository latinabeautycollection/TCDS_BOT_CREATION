"""Fail-closed, byte-exact verification of an independently signed DBA approval.

Approval signer material is provisioned out of band; no signing private key is
needed on the runtime host. This function grants no database privileges.
"""
import os, stat, subprocess, time
from .core import Reject, parse, timestamp

APPROVAL_KEYS={'change_id','host','repository_commit','expires_at','scope','approved_by','database_name','database_role','database_host','allowed_operation'}

def verify_dba_approval(approval_id,host,repo_commit,
                        path='/etc/tcds/envy-e4/db-approval.json',
                        trust='/etc/tcds/trust/tcds-dba-public.pem'):
    if not isinstance(repo_commit,str) or not repo_commit:
        raise Reject('APPROVAL_REPOSITORY_COMMIT_MISSING')
    fds=[]
    try:
        for filename in (path,path+'.sig',trust):
            try:
                fd=os.open(filename,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
            except OSError as exc:
                raise Reject('APPROVAL_MATERIAL_UNAVAILABLE') from exc
            fds.append(fd)
            st=os.fstat(fd)
            if (not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or
                st.st_mode&0o022 or st.st_uid not in (0,os.geteuid())):
                raise Reject('UNTRUSTED_APPROVAL_FILE')
        data_fd,sig_fd,key_fd=fds
        blob=os.read(data_fd,8193)
        if len(blob)>8192:raise Reject('APPROVAL_SIZE')
        doc=parse(blob,8192)
        if not isinstance(doc,dict) or set(doc)!=APPROVAL_KEYS:
            raise Reject('APPROVAL_SCHEMA')
        if (doc['change_id']!=approval_id or doc['host']!=host or
            doc['repository_commit']!=repo_commit or
            doc['scope']!='ENVY_E4_PQP_ENVY_ONLY'):
            raise Reject('APPROVAL_SCOPE')
        if not isinstance(doc['approved_by'],str) or not doc['approved_by']:
            raise Reject('APPROVAL_SCHEMA')
        if (doc['allowed_operation']!='ENVY_E4_INSERT_OBSERVATION_PROTOCOL' or
            any(not isinstance(doc[k],str) or not doc[k] or len(doc[k])>128
                for k in ('database_name','database_role','database_host'))):
            raise Reject('APPROVAL_DATABASE_SCOPE')
        if time.time()>timestamp(doc['expires_at']):raise Reject('APPROVAL_EXPIRED')
        # Descriptor-pinned exact bytes; OS pathname replacement cannot swap the
        # file after it is checked but before the cryptographic verification.
        os.lseek(data_fd,0,os.SEEK_SET)
        result=subprocess.run(['openssl','pkeyutl','-verify','-pubin',
            '-inkey',f'/proc/self/fd/{key_fd}','-rawin',
            '-in',f'/proc/self/fd/{data_fd}',
            '-sigfile',f'/proc/self/fd/{sig_fd}'],
            capture_output=True,timeout=5,pass_fds=tuple(fds))
        if result.returncode!=0:raise Reject('APPROVAL_SIGNATURE_INVALID')
        return doc
    finally:
        for fd in fds:
            try:os.close(fd)
            except OSError:pass
