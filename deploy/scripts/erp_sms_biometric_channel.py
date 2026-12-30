"""Private live comparison between a supervised primary and the independent issuer."""
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import select
import socket
import stat
import subprocess
import time

from erp_sms_source_peer import _node, _require, _systemd_owner, _unique, _CRED

_ROOT = Path('/opt/sabalanerp')
_REPORTS = _ROOT / 'reports/deploy'
_SESSION = _REPORTS / 'active-deployment-session.json'
_BASE = Path('/var/lib/sabalan-blue-green')
_SOCKET = _BASE / 'sms-review.sock'
_COMMANDS = ('installation-preflight', 'installation-inventory', 'installation-drain-check',
             'installation-drain', 'installation-drained', 'installation-prepare', 'installation-stage')
_ROLES = {
    'custody': 'backend/dist/services/biometricRegistryRecovery.js',
    'earlyRecovery': 'deploy/scripts/protected-configuration.mjs',
    'interruptionRecovery': 'deploy/scripts/biometric-registry-host.mjs',
    'carrierStaging': 'deploy/scripts/biometric-registry-host.mjs',
    'generationOneHandoff': 'deploy/scripts/protected-configuration.mjs',
    'enrolledRollback': 'deploy/scripts/biometric-registry-host.mjs',
    'publicationGates': 'deploy/scripts/erp_sms_gate_owner.py',
}


def _encode(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()


def _challenge(raw, selector):
    obj = json.loads(raw.decode('ascii'), object_pairs_hook=_unique)
    operation, command, kind = selector
    _require(_encode(obj) + b'\n' == raw and re.fullmatch('[a-f0-9]{64}', obj['nonce'])
             and obj == dict(format='sabalan-biometric-observe/v1', operationId=operation, command=command,
                             kind=kind, nonce=obj['nonce']))
    return obj


def _exchange(receive, sample, send):
    first = receive()
    before = sample()
    send(dict(first, format='sabalan-biometric-observation/v1', **before))
    second = receive()
    _require(first['nonce'] != second['nonce'])
    after = sample()
    for key in ('source', 'readback'):
        if isinstance(before[key], dict) and 'observedAt' in before[key]:
            _require(after[key]['observedAt'] >= before[key]['observedAt'])
            after[key]['observedAt'] = before[key]['observedAt']
    _require(_encode(before) == _encode(after))
    send(dict(second, format='sabalan-biometric-observation/v1', **before))


def _preflight(maintenance, handoff, exists=os.path.lexists):
    for path in (_SESSION, _REPORTS / 'active-deployment.jsonl', _REPORTS / 'protected-configuration.current.json',
                 _REPORTS / 'biometric-registry.prepared.json', _REPORTS / 'biometric-registry/biometric-registry.jsonl',
                 _ROOT / '.deploy-state/biometric-configuration.json', Path('/var/lib/sabalanerp/biometric-registry')):
        _require(not exists(path))
    return dict(source=dict(format='sabalan-biometric-source-observation/v1', target='production',
                repository=str(_ROOT), sessionPath=str(_SESSION), maintenanceSha256=maintenance,
                recoveryHandoff=handoff, rollbackReleaseSet=None, registry='absent', generation=0,
                priorEnrollment='absent', recoveryReference=None, journalAnchor=None, cut=None, heartbeat=None),
                deployment=None, readback=None)


def _line(fd, deadline):
    buf = bytearray()
    while len(buf) < 1024:
        left = deadline - time.monotonic()
        _require(left > 0 and select.select([fd], [], [], left)[0])
        part = os.read(fd, 1024 - len(buf))
        _require(part)
        buf.extend(part)
        if b'\n' in part:
            _require(buf.count(10) == 1 and buf[-1] == 10)
            return bytes(buf)
    raise ValueError('ERP_REVIEW_FRAME_HOLD')


def _write(frame):
    view = memoryview(frame)
    while view:
        count = os.write(1, view)
        _require(count > 0)
        view = view[count:]


def _pinned(path, limit, digest=None):
    info = _node(path)
    _require(stat.S_ISREG(info.st_mode) and info.st_size <= limit and info.st_size > 0)
    data = path.read_bytes()
    _require(len(data) == info.st_size and _node(path).st_ctime_ns == info.st_ctime_ns and
             os.path.samestat(info, path.lstat()) and (digest is None or hashlib.sha256(data).hexdigest() == digest))
    return data


def _measure(scope, selector, check):
    commit, deploy, target, manifest, registry, maintenance, comparison, approval = scope
    operation, command, kind = selector
    check()
    root = _BASE / ('operator-' + commit)
    plan_file = _BASE / ('review-maintenance-' + maintenance + '.json')
    _require(stat.S_IMODE(_node(plan_file).st_mode) == 0o400)
    plan = json.loads(_pinned(plan_file, 8*1024**2, maintenance), object_pairs_hook=_unique)
    operations = plan['operations']
    _require(plan['applicationCommit'] == target and operations['commit'] == commit and
             operations['registryReceipt']['sha256'] == registry)
    files = operations['files']
    record = dict(format='sabalan-biometric-recovery-handoff/v1', maintenanceSha256=maintenance)
    for role, name in _ROLES.items():
        _pinned(root / name, 16*1024**2, files[name])
        record[role] = files[name]
    handoff = hashlib.sha256(_encode(record)).hexdigest()
    if command == 'installation-preflight':
        result = _preflight(maintenance, handoff)
    else:
        module = 'deploy/scripts/biometric-primary-observation.mjs'
        for component in ('biometricWorkstationRegistry','biometricRegistryRecovery',
                          'deploymentHostJournal','deploymentCheckpointStorage'):
            name = 'backend/dist/services/' + component + '.js'
            _pinned(root / name, 16*1024**2, files[name])
        for name, digest in files.items():
            if name.endswith(('.mjs','.cjs','.py')) and name.startswith(('deploy/scripts/', 'backend/scripts/', 'scripts/')):
                _require(re.fullmatch(r'[A-Za-z0-9_.@/-]+', name) and '..' not in Path(name).parts)
                _pinned(root / name, 16*1024**2, digest)
        _require(module in files)
        request = dict(deploymentId=deploy, releaseId=deploy[7:], targetCommit=target, operationId=operation,
                       command=command, kind=kind, maintenanceSha256=maintenance, recoveryHandoff=handoff,
                       sessionPath=str(_SESSION))
        program = """import fs from 'node:fs';
import {observeReaders} from './deploy/scripts/biometric-primary-observation.mjs';
const result=await observeReaders(JSON.parse(fs.readFileSync(0,'utf8')));
process.stdout.write(JSON.stringify(result));"""
        check()
        output = subprocess.run(['/usr/bin/node','--input-type=module','-e',program], input=_encode(request),
            cwd=root, env={'PATH':'/usr/bin:/bin','LC_ALL':'C'}, timeout=10, capture_output=True, check=True)
        _require(not output.stderr and len(output.stdout) <= 34*1024**2)
        result = json.loads(output.stdout, object_pairs_hook=_unique)
        _require(set(result) == {'source','readback','deployment'})
    check()
    return result


def _review_sequence():
    """Only the gate owner may complete its review, in the same Node process."""
    pending = [(command, 'installation-gate') for command in _COMMANDS] + [
        ('installation-stage', 'installation-staged'),
        ('installation-initialize', 'installation-gate'),
        ('installation-initialize', 'installation'),
        ('installation-initialize', 'initial'),
        ('installation-initialize', 'installation-completion'),
        ('enrolled-rollback-carriers', 'enrolled-return')]
    children, operations = {}, {}
    failed = False

    def accept(operation, command, kind, child):
        nonlocal failed
        _require(not failed)
        failed = True
        _require(re.fullmatch('[a-f0-9]{64}', operation) and pending and pending.pop(0) == (command, kind))
        _require(children.setdefault(command, child) == child)
        # Registry preparation belongs to the nested installation request.
        # Its ID is distinct from the gate and its completion decision.
        key = (command, kind in ('installation', 'initial'))
        if key in operations:
            _require(operations[key] == operation)
        else:
            _require(operation not in operations.values())
            operations[key] = operation
        failed = False

    return accept


@contextmanager
def _reviews(scope, unit, admin):
    """Serve only requests from the current lock owner's pinned Node child."""
    _require(hashlib.sha256(_encode(scope)).hexdigest() == unit and len(scope) == 8)
    commit, deploy, target, manifest, registry, maintenance, comparison, approval = scope
    _require(all(re.fullmatch('[a-f0-9]{64}', value) for value in (manifest, registry, maintenance, comparison, approval))
             and re.fullmatch('[a-f0-9]{40}', commit))
    accept_selector = _review_sequence()
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
        previous = os.umask(0o177)
        try:
            listener.bind(str(_SOCKET))
        finally:
            os.umask(previous)
        node = _node(_SOCKET)
        try:
            _require(stat.S_ISSOCK(node.st_mode) and stat.S_IMODE(node.st_mode) == 0o600)
            listener.listen(1)

            def accept(owner):
                with listener.accept()[0] as stream:
                    deadline = time.monotonic() + 28
                    pid, uid, gid = _CRED.unpack(stream.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, _CRED.size))
                    _require(uid == gid == 0 and pid > 1)
                    process = Path('/proc') / str(pid)
                    line = _line(stream.fileno(), deadline)
                    operation, command, kind = line[:-1].decode('ascii').split(' ')
                    selector = (operation, command, kind)
                    root = _BASE / ('operator-' + commit)
                    plan = _BASE / ('review-maintenance-' + maintenance + '.json')
                    phase = {'installation-preflight':'PREFLIGHT','installation-prepare':'REMOTE_CHECKPOINT_VERIFIED',
                             'installation-stage':'MUTATION_STARTED',
                             'installation-initialize':'MUTATION_STARTED'}.get(command,'TRAFFIC_BLOCKED')
                    returning = kind == 'enrolled-return'
                    if returning:
                        session = json.loads(_pinned(_SESSION,1024**2), object_pairs_hook=_unique)
                        phase = session['phase']
                        _require(session['deploymentId'] == deploy and session['targetCommit'] == target and
                                 phase in ('MUTATION_STARTED','MIGRATIONS_APPLIED','RELEASE_STARTED'))
                    expected = ['/usr/bin/node','--input-type=module','-',str(root),str(plan),maintenance,'','','1',
                                command,str(_ROOT),str(_SESSION),deploy,deploy[7:],target,phase,maintenance if returning else approval]
                    def pinned():
                        admin()
                        _require(time.monotonic() < deadline and _systemd_owner(owner[0]) == owner and
                                 os.path.samestat(node, _node(_SOCKET)) and os.path.samefile(process/'exe','/usr/bin/node'))
                        fields = (process/'stat').read_bytes().rsplit(b') ',1)[1].split()
                        _require(int(fields[1]) == owner[0] and fields[0] not in (b'Z',b'X') and
                                 (process/'cgroup').read_bytes() == owner[2] and
                                 (process/'cmdline').read_bytes() == ('\0'.join(expected)+'\0').encode() and
                                 os.path.samefile(process/'fd/9',Path('/proc')/str(owner[0])/'fd/9'))
                        return fields[19]
                    start = pinned()
                    accept_selector(*selector, (pid, start))

                    def check():
                        _require(pinned() == start and not select.select([stream], [], [], 0)[0])

                    def send(frame):
                        check()
                        encoded = _encode(frame) + b'\n'
                        _require(len(encoded) <= 34*1024**2)
                        _write(len(encoded).to_bytes(4, 'big'))
                        _write(encoded)
                        check()

                    check()
                    _write(b'REVIEW ' + line)
                    _exchange(lambda: _challenge(_line(0,deadline), selector),
                              lambda: _measure(scope, selector, check), send)
                    _require(_line(0,deadline) == b'REVIEWED\n')
                    check()
                    stream.sendall(b'REVIEWED\n')

            yield listener, accept
        finally:
            _require(os.path.samestat(node, _node(_SOCKET)))
            os.unlink(_SOCKET)
