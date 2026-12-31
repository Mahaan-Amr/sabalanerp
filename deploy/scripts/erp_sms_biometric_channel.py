"""Private live comparison between a supervised primary and the independent issuer."""
from contextlib import contextmanager, nullcontext
import array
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
        if isinstance(before.get(key), dict) and 'observedAt' in before[key]:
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


def _line(fd, deadline, *, selector=False, guard=None):
    buf = bytearray()
    while len(buf) < 1024:
        left = deadline - time.monotonic()
        _require(left > 0)
        if guard:
            guard()
        if not select.select([fd], [], [], min(left, 0.25) if guard else left)[0]:
            continue
        # The next byte may carry SCM_RIGHTS. Never consume it with read().
        part = os.read(fd, 1 if selector else 1024 - len(buf))
        _require(part)
        buf.extend(part)
        if b'\n' in part:
            _require(buf.count(10) == 1 and buf[-1] == 10)
            return bytes(buf)
    raise ValueError('ERP_REVIEW_FRAME_HOLD')


def _write(frame, check):
    view = memoryview(frame)
    while view:
        # stdout is the original administrative SSH pipe. Avoid holding
        # the borrowed lock across an unbounded write if its reader stalls.
        if not select.select([], [1], [], 0.25)[1]:
            check()
            continue
        count = os.write(1, view[:select.PIPE_BUF])
        _require(count > 0)
        view = view[count:]


def _pinned(path, limit, digest=None):
    info = _node(path)
    _require(stat.S_ISREG(info.st_mode) and info.st_size <= limit and info.st_size > 0)
    data = path.read_bytes()
    _require(len(data) == info.st_size and _node(path).st_ctime_ns == info.st_ctime_ns and
             os.path.samestat(info, path.lstat()) and (digest is None or hashlib.sha256(data).hexdigest() == digest))
    return data


def _preview(command, kind):
    return kind == 'installation-gate' and command in ('installation-drain-check', 'installation-drain')


@contextmanager
def _received_lock(stream):
    fds = array.array('i')
    try:
        marker, records, flags, _ = stream.recvmsg(1, socket.CMSG_SPACE(fds.itemsize), socket.MSG_CMSG_CLOEXEC)
        for level, kind, data in records:
            if (level, kind) == (socket.SOL_SOCKET, socket.SCM_RIGHTS):
                fds.frombytes(data[:len(data) - len(data) % fds.itemsize])
        _require(marker == b'F' and not flags & ~socket.MSG_CMSG_CLOEXEC and len(records) == len(fds) == 1
                 and fds[0] > 2 and not os.get_inheritable(fds[0]))
        yield fds[0]
    finally:
        for fd in fds:
            os.close(fd)


def _assert_borrowed(fd, owner):
    # A separately opened path has the same inode but not the original flock.
    pid, _, _, dev, ino = owner
    info = os.fstat(fd)
    _require(stat.S_ISREG(info.st_mode) and (info.st_dev, info.st_ino) == (dev, ino)
             and not os.get_inheritable(fd) and os.path.samestat(info, Path(f'/proc/{pid}/fd/9').stat()))
    locks = [line for line in Path(f'/proc/self/fdinfo/{fd}').read_text('ascii').splitlines() if line.startswith('lock:')]
    _require(len(locks) == 1)
    match = re.fullmatch(rf'lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+{pid}\s+'
                         rf'([0-9a-f]+):([0-9a-f]+):{ino}\s+0\s+EOF', locks[0])
    _require(match and int(match[1],16) == os.major(dev) and int(match[2],16) == os.minor(dev))


def _archive_review(command):
    # recoveryObservation verifies the remote archive before both live samples.
    return command in ('installation-drained', 'installation-drain-recover', 'installation-prepare', 'installation-stage', 'installation-initialize',
             'early-rollback-carriers', 'enrolled-rollback-carriers')


def _review_seconds(command, kind):
    if command == 'installation-prepare':
        return 268
    if command == 'register-pc03':
        return 32
    if command == 'verify-enrollment' or _archive_review(command) or _preview(command, kind):
        return 148
    return 28


def _sample_seconds(request, fd):
    if fd is not None:
        return 12 if request.get('scope', {}).get('command') == 'register-pc03' else 60
    command = request['command']
    return 60 if command == 'verify-enrollment' or _archive_review(command) else 10


def _observe(program, root, request, check, fd):
    argv = ['/usr/bin/node','--input-type=module','-e',program]
    if fd is not None:
        # Set FD9 only in the short-lived observer, without clobbering a
        # supervisor socket. The observer must die if this SSH owner exits.
        shim = """import ctypes,os,signal,sys
if ctypes.CDLL(None).prctl(1, signal.SIGKILL, 0, 0, 0) != 0 or os.getppid() != int(sys.argv[1]):
    raise SystemExit(1)
fd = int(sys.argv[2])
if fd != 9:
    os.dup2(fd,9)
    os.close(fd)
os.execv('/usr/bin/node',sys.argv[3:])"""
        argv = ['/usr/bin/python3','-ISB','-c',shim,str(os.getpid()),str(fd),*argv]
    # PC03 also borrows FD9, but has a separate short registration lease.
    seconds = _sample_seconds(request, fd)
    extended = seconds == 60 or fd is not None
    deadline = time.monotonic() + seconds
    check()
    with subprocess.Popen(argv, cwd=root, env={'PATH':'/usr/bin:/bin','LC_ALL':'C'},
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          pass_fds=() if fd is None else (fd,)) as child:
        try:
            data = _encode(request)
            while True:
                left = deadline - time.monotonic()
                _require(left > 0)
                try:
                    output, err = child.communicate(input=data, timeout=min(left, 0.25))
                    break
                except subprocess.TimeoutExpired:
                    data = None
                    check()
            check()
            _require(child.returncode == 0 and not err and len(output) <= 34*1024**2)
            return output
        except Exception:
            # No command arguments, channel bytes, error text or identities in the journal.
            if extended:
                try:
                    import syslog
                    reason = ('deadline' if time.monotonic() >= deadline else
                              'child' if child.poll() is not None else 'guard')
                    syslog.syslog(syslog.LOG_ERR, ('ERP_WORKER_OBSERVATION_HOLD ' if fd is not None else
                                                   'ERP_ARCHIVE_OBSERVATION_HOLD ') + reason)
                except Exception:
                    pass
            raise
        finally:
            if child.poll() is None:
                child.kill()


def _measure(scope, selector, check, fd=None, recovery=None):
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
        if command == 'installation-drain-recover':
            _require(recovery is not None and (not recovery) == (kind == 'installation-gate'))
            request['recovery'] = recovery
        _require((fd is not None) == _preview(command, kind))
        program = """import fs from 'node:fs';
import {observeReaders} from './deploy/scripts/biometric-primary-observation.mjs';
const request = JSON.parse(fs.readFileSync(0,'utf8'));
"""
        preview_files = ('deploy/scripts/erp-worker-recovery-preview.mjs',
                         'deploy/scripts/erp-worker-independent-observation.mjs',
                         'deploy/scripts/erp-worker-previous-release.mjs',
                         'deploy/scripts/erp-worker-definition.mjs',
                         'deploy/scripts/canonical-previous-release-configuration.mjs',
                         'deploy/scripts/erp-retained-api-recovery.mjs',
                         'deploy/scripts/erp-retained-api-staging.mjs',
                         'deploy/scripts/erp-api-carrier.mjs',
                         'deploy/scripts/native_postgres_transport.py',
                         'deploy/scripts/maintenance-image-selection.mjs',
                         'deploy/scripts/prebuilt-release-plan.mjs',
                         'deploy/scripts/preserved-clamav.mjs',
                         'backend/scripts/maintenance-image-binding.mjs')
        def pins():
            if fd is not None:
                for name in preview_files:
                    _require(re.fullmatch('[a-f0-9]{64}', files[name]))
                    _pinned(root / name, 16*1024**2, files[name])
        if fd is not None:
            program += """import {previewWorkerRecovery} from './deploy/scripts/erp-worker-recovery-preview.mjs';
let measured;
const result = await observeReaders(request, async input => {
  const preview = await previewWorkerRecovery(input);
  if (measured && measured !== preview.workerDefinitionSha256) throw Error();
  measured = preview.workerDefinitionSha256;
  return preview;
});
if (!measured || ![result.source,result.readback].every(item =>
  item.readerRecovery.workerDefinitionSha256 === measured)) throw Error();
"""
        elif command == 'verify-enrollment':
            program += "const {observeEnrollment}=await import('./deploy/scripts/biometric-enrollment-observation.mjs');const result=await observeEnrollment(request);"
        else:
            program += 'const result = await observeReaders(request);'
        program += 'process.stdout.write(JSON.stringify(result));'
        pins()
        output = _observe(program, root, request, check, fd)
        pins()
        result = json.loads(output, object_pairs_hook=_unique)
        _require(set(result) == {'source','registry' if command == 'verify-enrollment' else 'readback','deployment'})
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
        ('verify-enrollment', 'carrier'), ('verify-enrollment', 'deployment')]
    children, operations = {}, {}
    failed = False

    def accept(operation, command, kind, child, *, return_step=None):
        nonlocal failed
        _require(not failed)
        failed = True
        if command == 'installation-drain-recover':
            # Recovery consumes the forward branch permanently. The issuer
            # validates each step against the complete signed predecessor chain.
            _require(('installation-drain', False) in operations and pending and
                     re.fullmatch('[a-f0-9]{64}', operation) and operation not in operations.values())
            first = command not in children
            if first:
                _require(kind == 'installation-gate' and pending[0] in (
                    ('installation-drained', 'installation-gate'), ('installation-prepare', 'installation-gate')))
                children[command] = child
                pending[:] = [(command, 'reader-recovery-step')]
            else:
                _require(kind == 'reader-recovery-step' and pending == [(command, kind)]
                         and children[command] == child)
            operations[(command, len(operations))] = operation
            failed = False
            return
        if (command, kind) == ('enrolled-rollback-carriers', 'enrolled-return'):
            if return_step in ('api','worker','closed'):
                # One separate observation and child for each action. Only the
                # original, unconsumed forward path may initiate a stop.
                expected = (('verify-enrollment','carrier') if return_step == 'api' else (command,return_step))
                _require(pending and pending[0] == expected and child not in children.values()
                         and re.fullmatch('[a-f0-9]{64}', operation) and operation not in operations.values())
                children[(command,return_step)] = child
                operations[(command,return_step)] = operation
                pending[:] = [] if return_step == 'closed' else [(command,'worker' if return_step == 'api' else 'closed')]
                failed = False
                return
            _require(return_step is None and pending and pending[0] == ('verify-enrollment','carrier'))
            pending[:] = [(command,kind)]
        if (command, kind) == ('early-rollback-carriers', 'early-return'):
            _require(('installation-stage', False) in operations and pending and
                     ('early-rollback-carriers', False) not in operations and
                     ('installation-initialize', True) not in operations)
            pending[:] = [(command,kind)]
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
    # The live administrator channel retains the measured predecessor. The
    # application request cannot choose a namespace or an observation index.
    recovery = {}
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
                    started = time.monotonic()
                    deadline = started + 28
                    pid, uid, gid = _CRED.unpack(stream.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, _CRED.size))
                    _require(uid == gid == 0 and pid > 1)
                    process = Path('/proc') / str(pid)
                    line = _line(stream.fileno(), deadline, selector=True)
                    operation, command, kind = line[:-1].decode('ascii').split(' ')
                    deadline = started + _review_seconds(command, kind)
                    selector = (operation, command, kind)
                    root = _BASE / ('operator-' + commit)
                    plan = _BASE / ('review-maintenance-' + maintenance + '.json')
                    phase = {'installation-preflight':'PREFLIGHT','installation-prepare':'REMOTE_CHECKPOINT_VERIFIED',
                             'installation-stage':'MUTATION_STARTED',
                             'installation-initialize':'MUTATION_STARTED','verify-enrollment':'GATES_PASSED'}.get(command,'TRAFFIC_BLOCKED')
                    returning = kind in ('early-return','enrolled-return')
                    if returning:
                        session = json.loads(_pinned(_SESSION,1024**2), object_pairs_hook=_unique)
                        phase = session['phase']
                        _require(kind != 'early-return' or phase == 'MUTATION_STARTED')
                        _require(session['deploymentId'] == deploy and session['targetCommit'] == target and
                                 phase in ('MUTATION_STARTED','MIGRATIONS_APPLIED','RELEASE_STARTED','GATES_PASSED'))
                    expected = ['/usr/bin/node','--input-type=module','-',str(root),str(plan),maintenance,'','','1',
                                command,str(_ROOT),str(_SESSION),deploy,deploy[7:],target,phase,*([] if command == 'verify-enrollment' else [maintenance if returning else approval])]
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
                    if kind != 'enrolled-return':
                        accept_selector(*selector, (pid, start))

                    preview = _preview(command, kind)
                    if preview:
                        left = deadline - time.monotonic()
                        _require(left > 0 and select.select([stream], [], [], min(3, left))[0])
                    with _received_lock(stream) if preview else nullcontext() as fd:
                        def check():
                            _require(pinned() == start and not select.select([stream], [], [], 0)[0])
                            if fd is not None:
                                _assert_borrowed(fd, owner)

                        def send(frame):
                            check()
                            encoded = _encode(frame) + b'\n'
                            _require(len(encoded) <= 34*1024**2)
                            _write(len(encoded).to_bytes(4, 'big'), check)
                            _write(encoded, check)
                            check()

                        check()
                        _write(b'REVIEW ' + line, check)
                        def measure():
                            nonlocal sample
                            observed = _measure(scope, selector, check, fd, recovery)
                            if kind == 'enrolled-return' and sample is None:
                                source = observed['source']
                                step = 'closed' if 'closedPair' in source else None
                                if 'stop' in source:
                                    _require(step is None and source['stop']['step'] in ('api','worker'))
                                    step = source['stop']['step']
                                accept_selector(*selector, (pid, start), return_step=step)
                            sample = observed
                            return sample
                        sample = None
                        _exchange(lambda: _challenge(_line(0,deadline,guard=check), selector), measure, send)
                        check()
                    _require(_line(0,deadline) == b'REVIEWED\n')
                    _require(pinned() == start and not select.select([stream], [], [], 0)[0])
                    if command == 'installation-drain-recover':
                        if kind == 'installation-gate':
                            worker, = [x for x in sample['source']['fleet'] if x['service'] == 'backend']
                            recovery.update(position=1, worker=worker)
                        else:
                            recovery['position'] += 1
                    stream.sendall(b'REVIEWED\n')

            yield listener, accept
        finally:
            _require(os.path.samestat(node, _node(_SOCKET)))
            os.unlink(_SOCKET)
