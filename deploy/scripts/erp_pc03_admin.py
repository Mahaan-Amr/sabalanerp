"""Private post-release PC03 administrative SSH owner.

The authenticated launcher pins these files before import. Send one compact
scope JSON line and one canonical base64 installer line on stdin. The two
REVIEW exchanges then use the existing independent workstation wire. No
credential is written to a file, argv or an observation.
"""
from contextlib import contextmanager
import base64
import os
from pathlib import Path
import re
import select
import socket
import stat
import sys
import time

from erp_pc03_session import register_pc03, _digest, _parse, _read, _sha
from erp_sms_biometric_channel import _challenge, _encode, _line, _observe, _pinned, _review_seconds, _write
from erp_sms_owner_sources import _source_guard
from erp_sms_source_peer import _CRED, _node
from native_advisory import InheritedHost
import native_postgres as pg

_ROOT = Path('/opt/sabalanerp')
_REPORTS = _ROOT/'reports/deploy'
_BASE = Path('/var/lib/sabalan-blue-green')
_SOCKET = _BASE/'sms-review.sock'
_LOCK = _ROOT/'.deploy-state/deployment.lock'
_HOLD = 'ERP_PC03_ADMIN_HOLD'
_PROGRAM = "import {registerSessionInput} from './deploy/scripts/erp-pc03-session.mjs'; await registerSessionInput();"
_OBSERVER = """import fs from 'node:fs';
import {observePc03} from './deploy/scripts/biometric-primary-observation.mjs';
const input=fs.readFileSync(0);
let frame;
try {
  const {scope,installer}=JSON.parse(input);
  frame=Buffer.from(installer,'base64');
  input.fill(0);
  if (!frame.length || frame.length>4096) throw Error();
  const result=await observePc03(scope,frame);
  process.stdout.write(JSON.stringify(result));
} finally { frame?.fill(0); input.fill(0); }
"""


def _check(ok):
    if not ok:
        raise RuntimeError(_HOLD)


def _approved(scope):
    _check(set(scope) == {'format','target','approved','releaseId','targetCommit','archiveSha256',
                          'maintenanceSha256','operatorCommit','bindingSha256','approvalSha256',
                          'databaseOid','systemIdentifier','validFrom','validUntil'}
           and scope['format'] == 'sabalan-pc03-session/v1' and scope['target'] == 'production'
           and scope['approved'] is True
           and re.fullmatch('[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release',scope['releaseId'])
           and all(re.fullmatch('[a-f0-9]{40}',scope[k]) for k in ('operatorCommit','targetCommit'))
           and all(re.fullmatch('[1-9][0-9]*',scope[k]) for k in ('databaseOid','systemIdentifier'))
           and all(_digest(scope[k]) for k in ('maintenanceSha256','approvalSha256','archiveSha256','bindingSha256'))
           and type(scope['validFrom']) is type(scope['validUntil']) is int
           and scope['validFrom'] <= time.time_ns()//1000000 < scope['validUntil'])


def _bootstrap():
    raw = bytearray()
    deadline = time.monotonic()+15
    frame = bytearray()
    try:
        while raw.count(10) < 2:
            left = deadline-time.monotonic()
            _check(left>0 and len(raw)<8192 and select.select([0],[],[],left)[0])
            data = os.read(0,8192-len(raw))
            _check(data)
            raw.extend(data)
        _check(raw.count(10)==2 and raw[-1]==10)
        boundary = raw.index(10)
        scope = _parse(raw[:boundary])
        _check(_encode(scope)==raw[:boundary])
        _approved(scope)
        frame.extend(base64.b64decode(raw[boundary+1:-1],validate=True))
        _check(0<len(frame)<=4096 and frame.isascii() and base64.b64encode(frame)==raw[boundary+1:-1])
        return scope,frame
    except BaseException:
        frame[:]=bytes(len(frame))
        raise
    finally:
        raw[:]=bytes(len(raw))


@contextmanager
def _deployment_lock():
    import fcntl
    import errno
    try:
        os.fstat(9)
    except OSError as exc:
        _check(exc.errno==errno.EBADF)
    else:
        raise RuntimeError(_HOLD)
    info=_node(_LOCK)
    _check(stat.S_ISREG(info.st_mode) and _LOCK.resolve(strict=True)==_LOCK)
    fd=os.open(_LOCK,os.O_RDWR|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
    if fd!=9:
        try:
            os.dup2(fd,9,inheritable=False)
        finally:
            os.close(fd)
    try:
        _check(os.path.samestat(info,os.fstat(9)))
        fcntl.flock(9,fcntl.LOCK_EX|fcntl.LOCK_NB)
        lock=InheritedHost()
        lock.check()
        yield lock
    finally:
        # Close only our description. Never explicitly unlock a child still
        # holding its inherited copy after an uncertain owner outcome.
        os.close(9)


def _authority(scope,lock):
    original='deploy-'+scope['releaseId']
    name='maintenance-images-'+original+'.json'
    saved=_read(_REPORTS/name,0o400,12*1024**2)
    record=_parse(saved)
    raw=base64.b64decode(record['planRawBase64'],validate=True)
    commit=scope['operatorCommit']
    root=_BASE/('operator-'+commit)
    _check(_sha(raw)==scope['maintenanceSha256']==record['binding']['planSha256']
           and Path(__file__)==root/'deploy/scripts/erp_pc03_admin.py'
           and stat.S_IMODE(_BASE.lstat().st_mode)==0o700)
    plan=_parse(raw)
    session=dict(maintenanceImages=record['binding'],targetCommit=scope['targetCommit'],
                 controlImage=plan['images']['backend']['image'])
    sources=_source_guard(plan_raw=raw,operator_commit=commit,lock=lock,session=session)
    names=['deploy/scripts/'+n for n in ('erp_pc03_admin.py','erp_pc03_session.py','erp-pc03-session.mjs',
           'biometric-pc03.mjs','biometric-primary-observation.mjs','biometric-registry-host.mjs')]
    names.extend('backend/dist/services/'+n+'.js' for n in ('biometricWorkstationRegistry',
                 'biometricRegistryRecovery','deploymentHostJournal','deploymentCheckpointStorage'))
    files=plan['operations']['files']
    birth,held=os.getpid(),lock.check()
    end=time.monotonic()+(scope['validUntil']-time.time_ns()//1000000)/1000

    def guard():
        _approved(scope)
        _check(os.getpid()==birth and time.monotonic()<end and lock.check()==held and Path.cwd()==_ROOT)
        sources()
        for relative in names:
            _check(_digest(files[relative]))
            _pinned(root/relative,16*1024**2,files[relative])
        _pinned(_REPORTS/(original+'.journal.jsonl'),16*1024**2,scope['archiveSha256'])
        _check(_read(_REPORTS/name,0o400,12*1024**2)==saved and lock.check()==held)
        return True

    guard()
    identity=pg.verify()
    _check(identity['database']=='sabalanerp' and identity['auth']=='scram'
           and all(identity[k]==scope[k] for k in ('databaseOid','systemIdentifier')))
    guard()
    return root,guard


def _peer(child,stream,root):
    pid,uid,gid=_CRED.unpack(stream.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,_CRED.size))
    _check(uid==gid==0 and pid==child.pid and pid>1 and child.poll() is None)
    process=Path('/proc')/str(pid)
    fields=(process/'stat').read_bytes().rsplit(b') ',1)[1].split()
    argv=['/usr/bin/node','--input-type=module','-e',_PROGRAM]
    _check(fields[0] not in (b'Z',b'X') and int(fields[1])==os.getpid() and fields[19].isdigit()
           and (process/'cmdline').read_bytes()==('\0'.join(argv)+'\0').encode()
           and os.path.samefile(process/'exe','/usr/bin/node') and os.path.samefile(process/'cwd',root)
           and (process/'cgroup').read_bytes()==Path('/proc/self/cgroup').read_bytes())
    original=os.fstat(9)
    _check(os.path.samestat(original,(process/'fd/9').stat()) and os.path.samestat(original,_node(_LOCK)))
    lines=[line for line in (process/'fdinfo/9').read_text('ascii').splitlines() if line.startswith('lock:')]
    _check(len(lines)==1)
    match=re.fullmatch(rf'lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+{os.getpid()}\s+'
                       rf'([0-9a-f]+):([0-9a-f]+):{original.st_ino}\s+0\s+EOF',lines[0])
    _check(match and int(match[1],16)==os.major(original.st_dev) and int(match[2],16)==os.minor(original.st_dev))
    return fields[19]


def _sample(root,session,selector,frame,check):
    operation,command,kind=selector
    request=dict(scope=dict(session,operationId=operation,command=command,kind=kind),
                 installer=base64.b64encode(frame).decode('ascii'))
    raw=_observe(_OBSERVER,root,request,check,9)
    _check(frame not in raw and request['installer'].encode() not in raw)
    observed=_parse(raw)
    _check(set(observed)=={'source','deployment','registry','archive'})
    source=observed['source']
    _check(set(source)=={'format','target','purpose','approvalSha256','registration','completedDeploymentId',
                         'latestCompletedCommit','cut','heartbeat','journalAnchor','generation','recoveryReference',
                         'holder','advisoryId','pid','birth','fleet'}
           and source['approvalSha256']==session['approvalSha256'] and source['purpose']=='biometric-pc03'
           and source['registration']['actor']==session['owner']
           and all(source['registration'][k]==session[k] for k in ('deploymentId','releaseId','targetCommit',
                   'databaseOid','systemIdentifier','heartbeat','leaseExpiresAt','phase','bindingSha256',
                   'archiveSha256','maintenanceSha256')))
    for key,path in [('deployment','active-deployment.jsonl'),('registry','biometric-registry/biometric-registry.jsonl'),
                     ('archive','deploy-'+session['releaseId']+'.journal.jsonl')]:
        _check(observed[key].encode()==_read(_REPORTS/path))
    active=_parse(_read(_REPORTS/'active-deployment-session.json',0o600,1024**2))
    _check(_digest(active['leaseToken']) and active['leaseToken'].encode() not in raw
           and all(active[k]==session[k] for k in ('deploymentId','purpose','phase','owner','releaseId','targetCommit')))
    check()
    return observed


def _wait_child(listener,child,deadline):
    while True:
        left=deadline-time.monotonic()
        _check(left>0 and child.poll() is None)
        if select.select([listener],[],[],min(left,0.2))[0]:
            return listener.accept()[0]


@contextmanager
def _reviews(scope,root,guard,frame):
    with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as listener:
        previous=os.umask(0o177)
        try:
            listener.bind(str(_SOCKET))
        finally:
            os.umask(previous)
        node=_node(_SOCKET)
        try:
            _check(stat.S_ISSOCK(node.st_mode) and stat.S_IMODE(node.st_mode)==0o600)
            listener.listen(1)
            used=False

            def review(child,session):
                nonlocal used
                _check(not used)
                used=True
                _check(session['purpose']==session['owner']=='biometric-pc03' and session['phase']=='LEASE_ACQUIRED'
                       and re.fullmatch('deploy-pc03-[0-9a-f]{32}',session['deploymentId'])
                       and _digest(session['heartbeat']) and type(session['leaseExpiresAt']) is int
                       and all(scope[k]==session[k] for k in ('releaseId','targetCommit','maintenanceSha256',
                           'bindingSha256','archiveSha256','approvalSha256','databaseOid','systemIdentifier')))
                end=time.monotonic()+(min(session['leaseExpiresAt']-30000,scope['validUntil'])-time.time_ns()//1000000)/1000
                first=None
                nonces=set()
                for kind in ('registration','registration-prepared'):
                    _check(guard() is True)
                    with _wait_child(listener,child,end) as stream:
                        deadline=min(end,time.monotonic()+_review_seconds('register-pc03',kind))
                        identity=_peer(child,stream,root)
                        line=_line(stream.fileno(),deadline,selector=True)
                        selector=tuple(line[:-1].decode('ascii').split(' '))
                        operation,command,stage=selector
                        _check(_digest(operation) and command=='register-pc03' and stage==kind
                               and (first is None or first==(operation,identity)))
                        first=(operation,identity)

                        def check():
                            _approved(scope)
                            _check(time.monotonic()<deadline and os.path.samestat(node,_node(_SOCKET))
                                   and _peer(child,stream,root)==identity and not select.select([stream,listener],[],[],0)[0])
                        check()
                        _write(b'REVIEW '+line,check)
                        measured=None
                        for _ in range(2):
                            challenge=_challenge(_line(0,deadline,guard=check),selector)
                            _check(challenge['nonce'] not in nonces and guard() is True)
                            nonces.add(challenge['nonce'])
                            sample=_sample(root,session,selector,frame,check)
                            _check(guard() is True and (measured is None or measured==_encode(sample)))
                            measured=_encode(sample)
                            encoded=_encode(dict(challenge,format='sabalan-biometric-observation/v1',**sample))+b'\n'
                            _check(len(encoded)<=34*1024**2)
                            check()
                            _write(len(encoded).to_bytes(4,'big'),check)
                            _write(encoded,check)
                            check()
                        _check(_line(0,deadline,guard=check)==b'REVIEWED\n' and guard() is True)
                        check()
                        stream.sendall(b'REVIEWED\n')
                return True

            yield review
        finally:
            _check(os.path.samestat(node,_node(_SOCKET)))
            os.unlink(_SOCKET)


def serve_pc03():
    """Only for the authenticated isolated root bootstrap in the original repository."""
    import resource
    from erp_sms_admin_channel import _admin_session
    admin = _admin_session()
    os.chdir(_ROOT)
    admin()
    frame=bytearray()
    observation=bytearray()
    try:
        _check(sys.platform=='linux' and sys.flags.isolated and sys.dont_write_bytecode
               and os.geteuid()==os.getegid()==0 and Path.cwd()==_ROOT and
               all(stat.S_ISFIFO(os.fstat(fd).st_mode) or stat.S_ISSOCK(os.fstat(fd).st_mode) for fd in (0,1)))
        resource.setrlimit(resource.RLIMIT_CORE,(0,0))
        scope,frame=_bootstrap()
        observation.extend(frame)
        with _deployment_lock() as lock:
            root,guard=_authority(scope,lock)
            with _reviews(scope,root,guard,observation) as review:
                result=register_pc03(release_id=scope['releaseId'],target_commit=scope['targetCommit'],
                                     maintenance_sha256=scope['maintenanceSha256'],archive_sha256=scope['archiveSha256'],
                                     binding_sha256=scope['bindingSha256'],approval_sha256=scope['approvalSha256'],
                                     frame=frame,operator_commit=scope['operatorCommit'],guard=guard,review=review)
            operation=result['deploymentId']
            _check(guard() is True and re.fullmatch('deploy-pc03-[0-9a-f]{32}',operation)
                   and result['format']=='sabalan-pc03-registration-terminal/v1' and result['generation']==2
                   and result['purpose']=='biometric-pc03' and result['approvalSha256']==scope['approvalSha256'])
        _write(b'PC03_REGISTERED '+operation.encode('ascii')+b'\n',lambda:_approved(scope))
    except BaseException:
        raise RuntimeError(_HOLD) from None
    finally:
        frame[:]=bytes(len(frame))
        observation[:]=bytes(len(observation))


def completed_origin(release,commit,target,maintenance):
    from erp_sms_admin_channel import _admin_session
    from erp_pc03_session import _origin
    admin=_admin_session()
    _check(re.fullmatch('[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release',release))
    os.chdir(_ROOT)
    with _deployment_lock() as lock:
        held=lock.check()
        digest=_sha(_read(_REPORTS/('deploy-'+release+'.journal.jsonl')))
        scope=dict(releaseId=release,archiveSha256=digest,targetCommit=target,maintenanceSha256=maintenance)
        _origin(scope,commit)
        identity=pg.verify()
        admin()
        _check(lock.check()==held and not os.path.lexists(_REPORTS/'active-deployment-session.json'))
        result=dict(archiveSha256=digest,databaseOid=identity['databaseOid'],systemIdentifier=identity['systemIdentifier'])
        _write(_encode(result)+b'\n',admin)
