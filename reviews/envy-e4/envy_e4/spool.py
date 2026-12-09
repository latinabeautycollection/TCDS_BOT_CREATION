"""Filesystem-backed durable local spool. ACK only after fsync; explicit replay safety."""
import errno, hashlib, json, os, pathlib, stat, time, fcntl, contextlib, ctypes
from .core import Reject,canonical,sha

class DurableSpool:
    def __init__(self,root,max_bytes,max_files):
        self.root=pathlib.Path(root);self.max_bytes=max_bytes;self.max_files=max_files
        # Only operator-provisioned, owner-only roots; never create implicit world-accessible dirs.
        # Refuse symlinked or group/world-writable ancestry, including root parents.
        node=self.root.resolve(strict=True)
        if node!=self.root.absolute():raise Reject('SPOOL_SYMLINK_ANCESTRY')
        for ancestor in (self.root,*self.root.parents):
            a=os.lstat(ancestor)
            if stat.S_ISLNK(a.st_mode) or not stat.S_ISDIR(a.st_mode):raise Reject('SPOOL_UNSAFE_ANCESTRY')
            if ancestor!=pathlib.Path('/') and (a.st_mode&0o002) and not (a.st_mode&stat.S_ISVTX):raise Reject('SPOOL_UNSAFE_ANCESTRY')
        s=os.lstat(root)
        if not stat.S_ISDIR(s.st_mode) or s.st_uid not in (0,os.geteuid()) or s.st_mode&0o077:raise Reject('SPOOL_UNSAFE_ROOT')
        for child in ('pending','acknowledged','quarantined','nonces'):
            p=self.root/child
            p.mkdir(mode=0o700,exist_ok=True)
            st=os.lstat(p)
            if not stat.S_ISDIR(st.st_mode) or st.st_mode&0o077 or st.st_uid!=s.st_uid:raise Reject('SPOOL_UNSAFE_CHILD')
        self.root_fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        self.lock_fd=os.open('.e4-spool.lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600,dir_fd=self.root_fd)
        os.fsync(self.root_fd)
        self._count=0;self._size=0;self._nonce_claims=0
        self.usage(force=True)
    def close(self):
        os.close(self.lock_fd)
        os.close(self.root_fd)
    @contextlib.contextmanager
    def exclusive(self):
        fcntl.flock(self.lock_fd,fcntl.LOCK_EX)
        try:
            self.usage(force=True)
            yield
        finally:
            fcntl.flock(self.lock_fd,fcntl.LOCK_UN)
    def path(self,kind):return self.root/kind
    def usage(self,force=False):
        if not force:return self._count,self._size
        count=total=0
        for sub in ('pending','acknowledged','quarantined','nonces'):
            for x in (self.root/sub).iterdir():
                s=os.lstat(x)
                if not stat.S_ISREG(s.st_mode) or s.st_nlink!=1:raise Reject('SPOOL_TAMPERED')
                count+=1;total+=s.st_size
        self._count=count;self._size=total
        return count,total
    def _write_new(self,parent,name,bytes_):
        parentfd=os.open(parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:
            fd=os.open(name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=parentfd)
            try:
                with os.fdopen(fd,'wb') as f:
                    f.write(bytes_);f.flush();os.fsync(f.fileno())
            except BaseException:
                try:os.unlink(name,dir_fd=parentfd)
                except OSError:pass
                raise
            os.fsync(parentfd)
            self._count+=1;self._size+=len(bytes_)
        finally:os.close(parentfd)
    def _load(self,path):
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
        try:
            st=os.fstat(fd)
            if not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or st.st_size>200000:raise Reject('SPOOL_RECORD_CORRUPT')
            data=os.read(fd,200001)
            record=json.loads(data)
            if sha(canonical({k:v for k,v in record.items() if k!='record_sha256'}))!=record.get('record_sha256'):raise Reject('SPOOL_HASH_CORRUPT')
            return record
        finally:os.close(fd)
    def claim_nonce(self,sensor,nonce,now,max_age=600):
        with self.exclusive():
            return self._claim_nonce_locked(sensor,nonce,now,max_age)
    def _claim_nonce_locked(self,sensor,nonce,now,max_age=600):
        # Consumed before durable event commit; failure requires a new signed nonce.
        folder=self.path('nonces')
        # Prune only nonce receipts older than the allowed authentication window.
        self._nonce_claims+=1
        if self._nonce_claims%256==1:
            for x in folder.iterdir():
                try:
                    st=os.lstat(x)
                    if stat.S_ISREG(st.st_mode) and st.st_nlink==1 and now-st.st_mtime>max_age:
                        x.unlink();self._count-=1;self._size-=st.st_size
                except FileNotFoundError:pass
            self.usage(force=True)
        count,size=self.usage()
        if count>=self.max_files or size+128>self.max_bytes:raise Reject('SPOOL_QUOTA')
        name=hashlib.sha256((sensor+'\0'+nonce).encode()).hexdigest()+'.json'
        try:self._write_new(folder,name,canonical({'sensor_id':sensor,'nonce_sha256':sha(nonce),'claimed_at':now,'record_sha256':sha({'sensor_id':sensor,'nonce_sha256':sha(nonce),'claimed_at':now})}))
        except FileExistsError as exc:raise Reject('REPLAY_NONCE') from exc
    def accept_authenticated(self,envelope,peer_uid,now=None):
        """Commit validated event and nonce under one cross-process lock.

        The event is fsynced before nonce is claimed. If nonce fsync fails, the
        event remains durable but no ACK is returned; client retries with a NEW
        nonce and gets DUPLICATE. This avoids consuming nonces for quota failures.
        """
        now=time.time() if now is None else now
        sensor=envelope['sensor_id'];nonce=envelope['nonce']
        nonce_name=hashlib.sha256((sensor+'\0'+nonce).encode()).hexdigest()+'.json'
        with self.exclusive():
            if (self.path('nonces')/nonce_name).exists():raise Reject('REPLAY_NONCE')
            result=self._commit_locked(envelope,peer_uid)
            # Enforce nonce quota independently; nonce never authorizes a second event.
            count,size=self.usage()
            if count>=self.max_files or size+256>self.max_bytes:
                raise Reject('NONCE_RECEIPT_CAPACITY')
            self._claim_nonce_locked(sensor,nonce,now)
            return result

    def _filename(self,sensor,event_id):return hashlib.sha256((sensor+'\0'+event_id).encode()).hexdigest()+'.json'
    def commit(self,envelope,peer_uid):
        with self.exclusive():
            return self._commit_locked(envelope,peer_uid)
    def _commit_locked(self,envelope,peer_uid):
        ev=envelope['event'];name=self._filename(ev['sensor_id'],ev['producer_event_id'])
        # Global content identity uses the stable (sensor,event_id) pair. A relocated E3 segment is a distinct event.
        key=ev['canonical_sha256']
        for sub in ('pending','acknowledged','quarantined','nonces'):
            x=self.path(sub)/name
            if x.exists():
                existing=self._load(x)
                if existing['event_digest']==key:return {'status':'DUPLICATE','receipt_id':name[:-5]}
                # Don't discard an already valid event; conflicting duplicate is rejected and counted by caller.
                raise Reject('CONFLICTING_EVENT_ID')
        count,size=self.usage()
        v={'version':'1','received_at':time.time(),'peer_uid':peer_uid,'sensor_id':ev['sensor_id'],'event_id':ev['producer_event_id'],'event_digest':key,'envelope':envelope,'state':'DURABLE'}
        v['record_sha256']=sha(v)
        b=canonical(v)
        if count>=self.max_files or size+len(b)>self.max_bytes:raise Reject('SPOOL_QUOTA')
        try:self._write_new(self.path('pending'),name,b)
        except FileExistsError:
            prior=self._load(self.path('pending')/name)
            if prior['event_digest']!=key:raise Reject('CONFLICTING_EVENT_ID')
            return {'status':'DUPLICATE','receipt_id':name[:-5]}
        return {'status':'DURABLE','receipt_id':name[:-5]}
    def pending(self):return sorted(self.path('pending').glob('*.json'))
    def acknowledge(self,name):
        with self.exclusive():return self._move_locked(name,'acknowledged')
    def quarantine(self,name):
        with self.exclusive():return self._move_locked(name,'quarantined')
    def _move_locked(self,name,destination):
        if not isinstance(name,str) or not name.endswith('.json') or len(name)!=69 or any(c not in '0123456789abcdef' for c in name[:-5]):raise Reject('INVALID_SPOOL_NAME')
        source=self.path('pending')/name;target=self.path(destination)/name
        if target.exists():raise Reject('DESTINATION_COLLISION')
        # Linux renameat2 RENAME_NOREPLACE provides atomic no-overwrite move.
        libc=ctypes.CDLL(None,use_errno=True)
        if not hasattr(libc,'renameat2'):raise Reject('RENAMEAT2_UNAVAILABLE')
        rc=libc.renameat2(-100,os.fsencode(source),-100,os.fsencode(target),1)
        if rc!=0:raise OSError(ctypes.get_errno(),os.strerror(ctypes.get_errno()))
        for folder in (self.path('pending'),self.path(destination)):
            fd=os.open(folder,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            try:os.fsync(fd)
            finally:os.close(fd)
