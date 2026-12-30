"""Dedicated post-release PC03 owner. No CLI, service control or deployment transition.

The authenticated caller already owns FD9, an approved release/installer scope
and an independent review channel. guard() revalidates that authority and the
pinned operator modules. review(child, public_scope) must service BOTH decisions
under separate custody. Only a verified successful child can close the lease.
"""
import base64
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import sys
import time

from native_advisory import InheritedHost, NativeAdvisory
from native_lease import holder_sql
import native_postgres as pg
from erp_sms_gates_journal import _journal_entries
from erp_sms_source_peer import _node, _unique

_ROOT = Path('/opt/sabalanerp')
_REPORTS = _ROOT / 'reports/deploy'
_COORD = Path('/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data')
_SESSION = _REPORTS / 'active-deployment-session.json'
_JOURNAL = _REPORTS / 'active-deployment.jsonl'
_POINTER = _REPORTS / 'protected-configuration.current.json'
_PREPARED = _REPORTS / 'biometric-registry.prepared.json'
_REGISTRY = _REPORTS / 'biometric-registry/biometric-registry.jsonl'
_PURPOSE = 'biometric-pc03'
_HOLD = 'ERP_PC03_SESSION_HOLD'


def _check(ok):
    if not ok:
        raise RuntimeError(_HOLD)


def _encode(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()


def _sha(data):
    return hashlib.sha256(data).hexdigest()


def _digest(value):
    return isinstance(value, str) and re.fullmatch('[a-f0-9]{64}', value)


def _parse(raw):
    return json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)


def _iso(ms):
    return datetime.fromtimestamp(ms/1000, timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def _identity(scope):
    _check(scope['owner'] == scope['purpose'] == _PURPOSE and scope['phase'] == 'LEASE_ACQUIRED'
           and re.fullmatch('deploy-pc03-[0-9a-f]{32}', scope['deploymentId'])
           and re.fullmatch('[0-9]{8}T[0-9]{6}Z-[0-9a-f]{16}-release', scope['releaseId'])
           and re.fullmatch('[0-9a-f]{40}', scope['targetCommit'])
           and all(_digest(scope[k]) for k in ('bindingSha256','archiveSha256','maintenanceSha256','approvalSha256')))


def _statement(scope, action, holder, *, token=None, expires=None, receipt=None):
    """Fixed-purpose acquisition. A stale active row always vetoes a new add."""
    _identity(scope)
    operation, release, commit = (scope[k] for k in ('deploymentId','releaseId','targetCommit'))
    original = f"""({holder}) AND current_setting('listen_addresses')=''
      AND EXISTS (SELECT FROM public.deployment_operations original
        WHERE original.id='deploy-{release}' AND original."releaseId"='{release}'
          AND original."targetCommit"='{commit}' AND original.phase='COMPLETED'
          AND original."activeKey" IS NULL AND original."completedAt" IS NOT NULL
          AND original."completedAt"<(clock_timestamp() AT TIME ZONE 'UTC')
          AND NOT EXISTS (SELECT FROM public.deployment_operations other
            WHERE other.id NOT IN ('deploy-{release}','{operation}')
              AND other."startedAt">=original."completedAt"))"""
    now = "(clock_timestamp() AT TIME ZONE 'UTC')"
    expiry = 'floor(extract(epoch FROM "leaseExpiresAt")*1000)::bigint'
    if action == 'acquire':
        # The token is generated inside PostgreSQL. Never include a raw token
        # in SQL, argv, journal, review metadata or diagnostic output.
        return f"""INSERT INTO public.deployment_operations
            (id,"activeKey","releaseId","targetCommit",owner,phase,"leaseToken","leaseExpiresAt",
             "heartbeatAt","startedAt","updatedAt","reportJson")
          SELECT '{operation}','production','{release}','{commit}','{_PURPOSE}','LEASE_ACQUIRED',
            encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text,'UTF8')),'hex'),
            {now}+interval '120 seconds',{now},{now},{now},
            jsonb_build_object('purpose','{_PURPOSE}','approvalSha256','{scope['approvalSha256']}')
          WHERE {original} AND NOT EXISTS (SELECT FROM public.deployment_operations
            WHERE "activeKey"='production' OR id='{operation}')
          RETURNING json_build_object('token',"leaseToken",'expires',{expiry});"""
    _check(_digest(token))
    match = f"""id='{operation}' AND "releaseId"='{release}' AND "targetCommit"='{commit}'
      AND owner='{_PURPOSE}' AND "reportJson"->>'purpose'='{_PURPOSE}'
      AND "reportJson"->>'approvalSha256'='{scope['approvalSha256']}'
      AND encode(sha256(convert_to("leaseToken",'UTF8')),'hex')='{_sha(token.encode())}' AND {original}"""
    active = f"""{match} AND phase='LEASE_ACQUIRED' AND "activeKey"='production' AND "completedAt" IS NULL
      AND "leaseExpiresAt">{now}+interval '30 seconds'"""
    if action == 'heartbeat':
        return f"""UPDATE public.deployment_operations SET "updatedAt"={now},"heartbeatAt"={now},
          "leaseExpiresAt"={now}+interval '120 seconds' WHERE {active}
          RETURNING json_build_object('expires',{expiry});"""
    _check(type(expires) is int and expires > 0 and _digest(receipt))
    if action == 'finish':
        return f"""UPDATE public.deployment_operations SET "activeKey"=NULL, phase='COMPLETED',
          "updatedAt"={now},"completedAt"={now},
          "reportJson"="reportJson" || jsonb_build_object('pc03ReceiptSha256','{receipt}')
          WHERE {active} AND {expiry}={expires} RETURNING 1;"""
    _check(action == 'readback')
    return f"""SELECT 1 FROM public.deployment_operations WHERE {match} AND phase='COMPLETED'
      AND "activeKey" IS NULL AND "completedAt"<"leaseExpiresAt" AND {expiry}={expires}
      AND "reportJson"->>'pc03ReceiptSha256'='{receipt}'
      AND NOT EXISTS (SELECT FROM public.deployment_operations WHERE "activeKey"='production');"""


def _query(advisory, scope, action, **kwargs):
    operation = scope['deploymentId']
    binding = advisory.binding(operation)
    _, session, pin = binding
    _check(pin['database'] == 'sabalanerp' and pin['auth'] == 'scram' and pin['operator'] == pin['peerRole']
           and all(scope[k] == pin[k] for k in ('databaseOid','systemIdentifier')))
    sql = _statement(scope, action, holder_sql(operation, pin, session), **kwargs)
    if action != 'readback':
        sql = "BEGIN READ WRITE; SET LOCAL lock_timeout='1s'; SET LOCAL statement_timeout='5s'; " + sql + " COMMIT;"
    args = [pg.PSQL,'-XwqAt','-v','ON_ERROR_STOP=1','-h',pg.SOCKET,'-p','5432','-U',pin['operator'],'-d',
            'dbname=sabalanerp require_auth=scram-sha-256 passfile=/etc/sabalan-postgres/pgpass']
    result = subprocess.run(args, input=sql.encode('ascii'), env=pg.ENV, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, check=True, timeout=10)
    _check(advisory.binding(operation) == binding and result.stdout.count(b'\n') == 1)
    return _parse(result.stdout)


def _read(path, mode=0o600, limit=16*1024**2):
    before = _node(path)
    _check(stat.S_ISREG(before.st_mode) and stat.S_IMODE(before.st_mode) == mode and 0 < before.st_size <= limit)
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW),'rb') as stream:
        _check(os.path.samestat(before, os.fstat(stream.fileno())))
        raw = stream.read(limit+1)
        after = _node(path)
        _check(len(raw) == before.st_size and os.path.samestat(before, after)
               and before.st_ctime_ns == after.st_ctime_ns == os.fstat(stream.fileno()).st_ctime_ns)
    return raw


def _sync():
    fd = os.open(_REPORTS, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _write(path, raw, mode=0o400, prior=None):
    _check(path.parent == _REPORTS and type(raw) is bytes and raw)
    if prior is not None:
        _check(path == _JOURNAL and mode == 0o600 and _read(path) == prior)
    flags = os.O_WRONLY | os.O_NOFOLLOW | (os.O_CREAT | os.O_EXCL if prior is None else os.O_APPEND)
    with os.fdopen(os.open(path,flags,mode),'wb') as stream:
        _check(os.path.samestat(os.fstat(stream.fileno()), _node(path)))
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
    _sync()
    written = (prior or b'') + raw
    _check(_read(path,mode) == written)
    return written


def _event(scope, previous, event, details, phase='LEASE_ACQUIRED'):
    rows = list(_journal_entries(scope['deploymentId'], _check, previous)) if previous else []
    body = dict(sequence=len(rows)+1, at=_iso(time.time_ns()//1000000), deploymentId=scope['deploymentId'],
                phase=phase, event=event, previousHash=rows[-1]['hash'] if rows else None, details=details)
    row = dict(body, hash=_sha(_encode(body)))
    return _write(_JOURNAL, _encode(row)+b'\n', 0o600, previous), row['hash']


def _terminal(scope, anchor, previous, suffix, prepared, pointer):
    _identity(scope)
    _check(suffix.endswith(b'\n') and _digest(anchor) and _digest(previous))
    rows = list(_journal_entries(scope['deploymentId'], _check, suffix, 7, anchor))
    _check([r['event'] for r in rows] == ['started','stored','protected','stored','prepared','completed'])
    operation = rows[0]['details']['operationId']
    current, reference = (rows[n]['details']['reference'] for n in (1,3))
    _check(_digest(operation) and _digest(current) and _digest(reference) and len({current,reference,previous}) == 3)
    for n,row in enumerate(rows):
        details = dict(operationId=operation,actor=scope['owner'],releaseId=scope['releaseId'],previous=previous,
                       workstationId='SABALAN-ACCOUNTING-PC03',action='add')
        if n:
            details['reference'] = current if n < 3 else reference
        if row['event'] == 'stored':
            details['phase'] = 'current' if n == 1 else 'proposed'
        _check(row['phase'] == 'BIOMETRIC_REGISTRY' and row['details'] == details)
    _check(prepared == dict(generation=2,previous=previous,reference=reference,operationId=operation,
                            journalAnchor=rows[4]['hash']) and pointer == dict(generation=2,recoveryReference=reference))
    return dict(operationId=operation,previous=previous,currentBackup=current,journalAnchor=rows[5]['hash'],**pointer)


def _origin(scope, operator_commit):
    original = 'deploy-'+scope['releaseId']
    archive = _read(_REPORTS / (original+'.journal.jsonl'))
    _check(archive.endswith(b'\n') and _sha(archive) == scope['archiveSha256'])
    journal = list(_journal_entries(original, _check, archive))
    _check(journal[0]['event'] == 'deployment-prepared' and journal[0]['phase'] == 'PREFLIGHT'
           and [(r['event'],r['phase']) for r in journal[-4:]] == [
               ('phase-transition','TRAFFIC_OPENED'),('lease-heartbeat','TRAFFIC_OPENED'),
               ('maintenance-deactivation-requested','TRAFFIC_OPENED'),('deployment-finished','COMPLETED')])
    name = 'maintenance-images-'+original+'.json'
    saved = _read(_REPORTS / name,0o400,12*1024**2)
    record = _parse(saved)
    _check(_read(_COORD / name,0o600,12*1024**2) ==
           json.dumps(record,ensure_ascii=True,sort_keys=True,separators=(',', ':'),allow_nan=False).encode())
    raw = base64.b64decode(record['planRawBase64'],validate=True)
    binding = record['binding']
    _check(_sha(raw) == scope['maintenanceSha256'] == binding['planSha256']
           and binding == journal[0]['details']['maintenanceImages']
           and binding['content']['applicationCommit'] == scope['targetCommit']
           and binding['content']['target'] == dict(composeFile='docker-compose.prod.yml',qaPlanSha256=None))
    plan = _parse(raw)
    _check(plan['applicationCommit'] == scope['targetCommit'] and plan['operations']['commit'] == operator_commit)
    root = Path('/var/lib/sabalan-blue-green') / ('operator-'+operator_commit)
    for name in ('erp-pc03-session.mjs','erp_pc03_session.py','biometric-registry-host.mjs','biometric-pc03.mjs'):
        relative = 'deploy/scripts/'+name
        expected = plan['operations']['files'][relative]
        path = root / relative
        _check(_digest(expected) and _sha(_read(path,stat.S_IMODE(_node(path).st_mode))) == expected)
    return root, binding, saved


def _launch(root, scope, frame, review):
    program = "import {registerSessionInput} from './deploy/scripts/erp-pc03-session.mjs'; await registerSessionInput();"
    with subprocess.Popen(['/usr/bin/node','--input-type=module','-e',program], env={'PATH':'/usr/bin:/bin','LC_ALL':'C'},
                          cwd=root, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                          pass_fds=(9,), bufsize=0) as child:
        try:
            public = _encode(scope)+b'\n'
            _check(len(public) < 4096 and child.stdin.write(public) == len(public)
                   and child.stdin.write(frame) == len(frame))
        finally:
            frame[:] = bytes(len(frame))
            child.stdin.close()
        # Never kill a potentially publishing owner or release its advisory
        # while it is still running. A lost review remains a recovery hold.
        _check(review(child,dict(scope)) is True)
        _check(child.wait() == 0)


def _register(scope, frame, operator_commit, guard, review, lock, owner):
    operation = scope['deploymentId']
    original = 'deploy-'+scope['releaseId']
    root, binding, saved = _origin(scope,operator_commit)
    before = _parse(_read(_POINTER,0o400,1024))
    previous = before['recoveryReference']
    prefix = _read(_REGISTRY)
    rows = list(_journal_entries(original,_check,prefix))
    _check(_digest(previous) and before == dict(generation=1,recoveryReference=previous) and prefix.endswith(b'\n')
           and [r['event'] for r in rows] == ['started','stored','prepared','completed','started','stored','completed']
           and _parse(_read(_PREPARED,0o400,1024)) == dict(generation=1,previous=None,reference=previous,
               operationId=rows[0]['details']['operationId'],journalAnchor=rows[2]['hash']))
    anchor = rows[-1]['hash']
    saved_copy = _REPORTS / ('maintenance-images-'+operation+'.json')
    terminal = _REPORTS / (operation+'.journal.jsonl')
    report = _REPORTS / (operation+'.pc03.json')
    for path in (_JOURNAL,_SESSION,saved_copy,terminal,report):
        _check(not os.path.lexists(path))

    def verify():
        _check(guard() is True and lock.check() == owner and not os.path.lexists(_COORD / 'deployment-maintenance.json')
               and _origin(scope,operator_commit) == (root,binding,saved))

    verify()
    _write(saved_copy,saved)
    with NativeAdvisory(lock,operation) as advisory:
        _, _, pin = advisory.binding(operation)
        scope.update(databaseOid=pin['databaseOid'],systemIdentifier=pin['systemIdentifier'])
        verify()
        details = dict(purpose=_PURPOSE,approvalSha256=scope['approvalSha256'],bindingSha256=scope['bindingSha256'],
                       archiveSha256=scope['archiveSha256'],maintenanceImages=binding,
                       protectedConfigurationRequired=True,protectedConfiguration=before)
        journal,_ = _event(scope,None,'deployment-prepared',details,'PREFLIGHT')
        acquired = _query(advisory,scope,'acquire')
        token = acquired['token']
        _check(_digest(token) and type(acquired['expires']) is int)
        session = dict(deploymentId=operation,releaseId=scope['releaseId'],targetCommit=scope['targetCommit'],
                       bootstrap=False,owner=_PURPOSE,purpose=_PURPOSE,phase='LEASE_ACQUIRED',leaseToken=token,
                       controlImage=binding['content']['images']['backend']['image'],maintenanceImages=binding)
        session_bytes = _write(_SESSION,_encode(session)+b'\n',0o600)
        journal,_ = _event(scope,journal,'database-lease-acquired',dict(leaseExpiresAt=_iso(acquired['expires'])))
        verify()
        expires = _query(advisory,scope,'heartbeat',token=token)['expires']
        _check(type(expires) is int and expires >= acquired['expires'] and expires > time.time_ns()//1000000+30000)
        journal, heartbeat = _event(scope,journal,'lease-heartbeat',dict(leaseExpiresAt=_iso(expires)))
        scope.update(leaseExpiresAt=expires,heartbeat=heartbeat)

        def stable():
            verify()
            _check(advisory.check() == advisory.session and _read(_SESSION) == session_bytes and _read(_JOURNAL) == journal
                   and _read(saved_copy,0o400) == saved and expires > time.time_ns()//1000000+30000)

        stable()
        _check(_read(_REGISTRY) == prefix and _parse(_read(_POINTER,0o400)) == before)
        _launch(root,scope,frame,review)
        stable()

        def completed():
            registry = _read(_REGISTRY)
            _check(registry.startswith(prefix))
            result = _terminal(scope,anchor,previous,registry[len(prefix):],_parse(_read(_PREPARED,0o400,1024)),
                               _parse(_read(_POINTER,0o400,1024)))
            path = Path('/var/lib/sabalanerp/biometric-checkpoints') / (result['operationId']+'-evidence.json')
            evidence = _read(path,0o600,65536)
            record = _parse(evidence)
            _check(record['format'] == 'sabalan-biometric-review/v1' and record['kind'] == 'evidence'
                   and record['command'] == 'register-pc03' and record['action'] == 'add'
                   and record['workstationId'] == 'SABALAN-ACCOUNTING-PC03' and record['actor'] == _PURPOSE
                   and record['generation'] == 1 and record['recoveryReference'] == previous
                   and record['operationId'] == result['operationId'] and record['journalAnchor'] == anchor
                   and all(record[k] == scope[k] for k in ('deploymentId','releaseId','targetCommit','bindingSha256',
                           'archiveSha256','maintenanceSha256','phase','leaseExpiresAt','heartbeat','databaseOid','systemIdentifier'))
                   and record['evidence'] == {k:result[k] for k in ('generation','recoveryReference','journalAnchor')})
            return dict(format='sabalan-pc03-registration-terminal/v1',**scope,**result,
                        evidenceSha256=_sha(evidence),registryJournalSha256=_sha(registry))

        receipt = completed()
        raw = _write(report,_encode(receipt)+b'\n')
        finish = dict(token=token,expires=expires,receipt=_sha(raw))
        stable()
        _check(completed() == receipt and _query(advisory,scope,'finish',**finish) == 1)
        _check(_query(advisory,scope,'readback',**finish) == 1)
        stable()
        _check(completed() == receipt and _read(report,0o400) == raw)
        journal,_ = _event(scope,journal,'deployment-finished',dict(purpose=_PURPOSE,pc03ReceiptSha256=_sha(raw)),'COMPLETED')
        _write(terminal,journal,0o600)
        stable()
        _check(_read(terminal) == journal and _read(report,0o400) == raw)
        _JOURNAL.unlink()
        _SESSION.unlink()
        _sync()
        verify()
        _check(not os.path.lexists(_JOURNAL) and not os.path.lexists(_SESSION) and completed() == receipt)
    return receipt


def register_pc03(*, release_id, target_commit, maintenance_sha256, archive_sha256, binding_sha256,
                  approval_sha256, frame, operator_commit, guard, review):
    """Use only the original approved PC03 binding and a separately authorized add."""
    reserved = False
    try:
        scope = dict(deploymentId='deploy-pc03-'+secrets.token_hex(16),releaseId=release_id,targetCommit=target_commit,
                     owner=_PURPOSE,purpose=_PURPOSE,phase='LEASE_ACQUIRED',maintenanceSha256=maintenance_sha256,
                     archiveSha256=archive_sha256,bindingSha256=binding_sha256,approvalSha256=approval_sha256)
        _identity(scope)
        _check(type(frame) is bytearray and 0 < len(frame) <= 4096 and all(c < 128 for c in frame)
               and re.fullmatch('[a-f0-9]{40}',operator_commit) and callable(review) and guard() is True
               and sys.flags.isolated and sys.dont_write_bytecode and sys.platform == 'linux'
               and os.geteuid() == os.getegid() == 0 and Path.cwd() == _ROOT)
        import resource
        resource.setrlimit(resource.RLIMIT_CORE,(0,0))
        lock = InheritedHost()
        owner = lock.check()
        _check(guard() is True and lock.check() == owner)
        admission = _REPORTS / ('pc03-admission-'+release_id+'.json')
        reserved_bytes = _write(admission,_encode(scope)+b'\n')
        reserved = True

        def current():
            return lock.check() == owner and guard() is True and _read(admission,0o400) == reserved_bytes

        return _register(scope,frame,operator_commit,current,review,lock,owner)
    except BaseException:
        if reserved:
            try:
                if lock.check() == owner:
                    _write(_REPORTS / (scope['deploymentId']+'.pc03-hold.json'),
                           _encode(dict(scope,reason=_HOLD))+b'\n')
            except BaseException:
                pass  # The durable admission already prevents retry.
        raise RuntimeError(_HOLD) from None
    finally:
        if type(frame) is bytearray:
            frame[:] = bytes(len(frame))
