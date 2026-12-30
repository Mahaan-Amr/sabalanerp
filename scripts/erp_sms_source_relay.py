"""Private SSH relay. Storage requires a separate scoped invocation and independent readback."""
from contextlib import ExitStack
import ast
from calendar import timegm
from datetime import datetime
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import threading
import time

_ROOT = Path(__file__).resolve().parents[1]
_PRIMARY = ('erp_sms_admin_channel', 'erp_sms_source_peer', 'erp_sms_primary_pipe')
_BACKUP = ('erp_sms_admin_channel', 'independent_drill_bootstrap', 'independent_drill_restore', 'independent_drill_seed',
           'erp_sms_custody', 'erp_sms_custody_preflight', 'erp_sms_return', 'erp_sms_install_compare',
           'erp_sms_initial_archive', 'erp_sms_initial_source', 'erp_sms_initial_admission', 'erp_sms_backup_pipe')
_BOOT = """
import hashlib, json, os, stat, sys
from pathlib import Path
def check(ok):
    if not ok:
        raise SystemExit(1)
check(sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode
      and os.getresuid() == os.getresgid() == (0,0,0))
base = Path(root)
check(base.resolve(strict=True) == base)
for folder in (base, *base.parents):
    info = folder.lstat()
    check(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
def verify():
    for name,pin in pins.items():
        path = base / (name + '.py')
        info = path.lstat()
        check(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
              and not info.st_mode & 0o022 and hashlib.sha256(path.read_bytes()).hexdigest() == pin)
        if name in sys.modules:
            check(Path(sys.modules[name].__file__) == path)
verify()
check(not os.path.lexists(base / '__pycache__'))
sys.path.append(str(base))
import importlib
entry = importlib.import_module(module)
verify()
result = getattr(entry, method)(*args)
verify()
if method == '_reader_census':
    check(result['hold'] is True)
    frame = (json.dumps(result, sort_keys=True, separators=(',', ':')) + chr(10)).encode('ascii')
    check(len(frame) <= 1024 and os.write(1, frame) == len(frame))
"""


def _require(ok):
    if not ok:
        raise RuntimeError('SMS_SOURCE_CHANNEL_HOLD')


def _pins(commit, names):
    def source(name):
        return subprocess.check_output(
            ['git', '--no-replace-objects', 'show', commit + ':deploy/scripts/' + name + '.py'],
            cwd=_ROOT, stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
    return {name: hashlib.sha256(source(name)).hexdigest() for name in names}


def _command(commit, backup, scope, *, interruption=False, before=False):
    names = _BACKUP if backup else _PRIMARY
    if interruption:
        _require(not backup and scope is not None)
        raw = subprocess.check_output(['git', '--no-replace-objects', 'show',
            commit + ':deploy/scripts/erp_sms_owner_sources.py'], cwd=_ROOT, timeout=10)
        catalog, = [ast.literal_eval(node.value) for node in ast.parse(raw).body
                    if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name)
                    and node.targets[0].id == '_SOURCES']
        _require(all(re.fullmatch(r'[a-z0-9_-]+\.py', name) for name in catalog)
                 and 'erp_reader_census_source.py' in catalog)
        names = tuple(name[:-3] for name in catalog)
    pins = _pins(commit, names)
    root = ('/root/sabalan-recovery-private/sms-owner-' + commit if backup else
            '/var/lib/sabalan-blue-green/operator-' + commit + '/deploy/scripts')
    method = '_compare_pipe' if backup else '_read_pipe'
    args = ()
    if backup and scope is not None:
        method, args = ('_before_pipe' if before else '_retain_pipe'), scope
    module = names[-1]
    if interruption:
        module, method, args = 'erp_reader_census_source', '_reader_census', scope
    script = 'root,pins,module,method,args=' + repr((root, pins, module, method, args)) + '\n' + _BOOT
    encoded = base64.b64encode(script.encode('ascii')).decode('ascii')
    remote = ("exec /usr/bin/env -i HOME=/root PATH=/usr/bin:/bin /usr/bin/python3 -ISB -c "
              "'import base64;exec(base64.b64decode(\"" + encoded + "\"))'")
    return [r'C:\Windows\System32\OpenSSH\ssh.exe', '-T', '-a', '-x', '-l', 'root',
            '-oBatchMode=yes', '-oIdentitiesOnly=yes', '-oStrictHostKeyChecking=yes',
            '-oUpdateHostKeys=no', '-oClearAllForwardings=yes', '-oControlPath=none',
            '-oConnectTimeout=10', '-oServerAliveInterval=10', '-oServerAliveCountMax=2',
            'sabalan-backup' if backup else 'sabalan-prod', remote]


def _observe_interrupted_readers(*, operator_commit, operation, target):
    # Precompute the pinned command before starting the owner's 90s window.
    _require(re.fullmatch('deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
             and re.fullmatch('[a-f0-9]{40}', target))
    _reviewed(operator_commit)
    command = _command(operator_commit, False, (operation, target), interruption=True)
    used = False

    def observe():
        nonlocal used
        _require(not used)
        used = True
        _reviewed(operator_commit)
        with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, close_fds=True,
                              creationflags=subprocess.CREATE_NO_WINDOW) as child:
            try:
                # stdin stays open so both administrative pipes remain live.
                _require(child.wait(timeout=100) == 0)
                data = child.stdout.read(1025)
            finally:
                if child.poll() is None:
                    child.kill()
        _require(len(data) <= 1024 and data.endswith(b'\n') and data.count(b'\n') == 1)
        result = json.loads(data)
        _require(set(result) == {'deploymentId', 'targetCommit', 'inventorySha256', 'factsSha256', 'missing', 'hold'}
                 and result['deploymentId'] == operation and result['targetCommit'] == target
                 and result['hold'] is True and type(result['missing']) is list and len(result['missing']) <= 1
                 and all(re.fullmatch('backend(?:-api-[a-f0-9]{48})?', role) for role in result['missing'])
                 and all(re.fullmatch('[a-f0-9]{64}', result[k]) for k in ('inventorySha256', 'factsSha256')))
        return result

    return observe


def _compare_live_sms_source(operator_commit):
    _relay(operator_commit, None)


def _utc_ns(value):
    match = re.fullmatch(r'(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\.(\d{3,9})Z', value, re.ASCII)
    _require(match)
    return timegm(datetime.strptime(match[1], '%Y-%m-%dT%H:%M:%S').timetuple()) * 10**9 + int(match[2].ljust(9, '0'))


def _workstation_observation(source, raw, admitted):
    # The backup verifies the exact drain, hold, database and archive.
    # Lease facts travel only from the original owner to this workstation.
    lease = source.pop('lease')
    drain = json.loads(raw)
    checkpoint, identity = source['checkpoint'], source['identity']
    _require(set(lease) == {'startedAt', 'rows', 'pid', 'birth', 'planSha256', 'image', 'tokenSha256'}
             and (lease['planSha256'], lease['image'], drain['worker'], drain['image'], drain['hold']) == admitted
             and type(lease['pid']) is int and 1 < lease['pid'] <= 2**31 - 1
             and re.fullmatch(r'[0-9]+\.[0-9]{6}', lease['birth'])
             and re.fullmatch('[a-f0-9]{64}', lease['tokenSha256'])
             and lease['rows'] == checkpoint['directCatalogReceiptSha256']
             and identity['operator'] != 'sabalan_application_runtime'
             and 0 < _utc_ns(lease['startedAt']) <= _utc_ns(drain['finishedAt']) <= _utc_ns(drain['observedAt']))
    return dict(lease=lease, database=identity, observedAt=drain['observedAt'],
                delivery=hashlib.sha256(raw).hexdigest())


def _compare_before_sms(*, operator_commit, operation, target, checkpoint_sha256,
                        plan_sha256, control_image, worker, previous, hold_sha256):
    # Fixed out of band from the admitted image selection and pre-drain fleet.
    # Return observations only after both authenticated sessions have succeeded.
    admitted = (plan_sha256, control_image, worker, previous, hold_sha256)
    _require(all(re.fullmatch('[a-f0-9]{64}', pin) for pin in (plan_sha256, worker, hold_sha256))
             and control_image != previous
             and all(re.fullmatch('sha256:[a-f0-9]{64}', image) for image in (control_image, previous)))
    _require(re.fullmatch('deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
             and re.fullmatch('[a-f0-9]{40}', target) and re.fullmatch('[a-f0-9]{64}', checkpoint_sha256))
    _reviewed(operator_commit)
    # Load only the pinned Git blob, without a module search or bytecode cache.
    path = _ROOT / 'scripts/erp_sms_reviewed_sources.py'
    raw = subprocess.check_output(
        ['git', '--no-replace-objects', 'show', operator_commit + ':scripts/erp_sms_reviewed_sources.py'],
        cwd=_ROOT, stdin=subprocess.DEVNULL, timeout=10)
    _require(path.read_bytes() == raw)
    review = dict(__file__=str(path), __name__='erp_sms_reviewed_sources')
    exec(compile(raw, str(path), 'exec'), review)
    sources = review['_reviewed_sms_sources'](operator_commit, target)
    live = _relay(operator_commit, (operation, target, checkpoint_sha256), admitted=admitted)
    return dict(live=live, sources=sources)


def _retain_live_sms_source(*, operator_commit, operation, target, checkpoint_sha256):
    # The protected workstation supplies these from the admitted operation
    # and verified remote checkpoint before opening either SSH connection.
    _require(re.fullmatch('deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
             and re.fullmatch('[a-f0-9]{40}', target) and re.fullmatch('[a-f0-9]{64}', checkpoint_sha256))
    return _relay(operator_commit, (operation, target, checkpoint_sha256))


def _reviewed(operator_commit):
    _require(os.name == 'nt' and re.fullmatch('[a-f0-9]{40}', operator_commit))
    head = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=_ROOT, timeout=10)
    _require(head.strip() == operator_commit.encode('ascii'))
    reviewed = subprocess.check_output(
        ['git', '--no-replace-objects', 'show', operator_commit + ':scripts/erp_sms_source_relay.py'],
        cwd=_ROOT, timeout=10)
    _require(reviewed == Path(__file__).read_bytes())


def _relay(operator_commit, scope, *, admitted=None):
    """Call only from the reviewed checkout during serve_custody. Never retry."""
    try:
        _reviewed(operator_commit)
        before = admitted is not None
        _require(not before or scope is not None)
        observation = None
        verb = b'DRAIN ' if before else b'STORED '
        commands = [_command(operator_commit, backup, scope, before=before) for backup in (False, True)]
        with ExitStack() as stack:
            deadline = time.monotonic() + (180 if before else 720)
            def start(command):
                proc = stack.enter_context(subprocess.Popen(
                    command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                    close_fds=True, creationflags=subprocess.CREATE_NO_WINDOW))
                def terminate():
                    if proc.poll() is None:
                        proc.kill()
                stack.callback(terminate)
                timer = threading.Timer(max(0, deadline - time.monotonic()), terminate)
                timer.daemon = True
                timer.start()
                stack.callback(timer.cancel)
                return proc

            primary, independent = map(start, commands)
            seen = set()
            installation = stored = None
            while True:
                request = independent.stdout.readline(73)
                _require(primary.poll() is None and independent.poll() is None and time.monotonic() < deadline)
                if request == b'CLOSE\n':
                    _require(seen and (scope is None or stored is not None))
                    break
                _require(stored is None)
                if request.startswith(verb):
                    _require(scope is not None and installation is not None
                             and request == verb + installation.encode('ascii') + b'\n')
                    stored = installation
                    continue
                _require(re.fullmatch(rb'READ [0-9a-f]{64}\n', request) and request not in seen)
                seen.add(request)
                primary.stdin.write(request)
                primary.stdin.flush()
                limit = 96 * 1024**2
                response = primary.stdout.readline(limit + 1)
                _require(0 < len(response) <= limit and response.isascii() and response.endswith(b'\n')
                         and json.loads(response)['nonce'] == request[5:-1].decode('ascii')
                         and primary.poll() is None and independent.poll() is None)
                if before:
                    source = json.loads(response)
                    checkpoint = source['checkpoint']
                    _require(set(source) == {'nonce','checkpoint','identity','drain','hold','lease'}
                             and (checkpoint['deploymentId'], checkpoint['targetCommit'], checkpoint['checksum']) == scope)
                    raw = base64.b64decode(source['drain'], validate=True)
                    _require(0 < len(raw) <= 65536)
                    current = _workstation_observation(source, raw, admitted)
                    _require(observation is None or observation == current)
                    observation = current
                    installation = current['delivery']
                    # Strip all lease facts before forwarding the canonical archive request.
                    response = (json.dumps(source, sort_keys=True, ensure_ascii=True, allow_nan=False,
                                           separators=(',', ':')) + '\n').encode('ascii')
                    del source, raw, checkpoint
                elif scope is not None:
                    source = json.loads(response)
                    catalog = source['catalog']
                    _require((catalog['deploymentId'], catalog['targetCommit'], source['checkpoint']['checksum'])
                             == scope and source['reference'] == catalog and catalog['productionAdmission'] is False)
                    raw = base64.b64decode(source['installation'], validate=True)
                    _require(0 < len(raw) <= 16384)
                    digest = hashlib.sha256(raw).hexdigest()
                    _require(installation is None or installation == digest)
                    installation = digest
                    del source, raw, catalog
                independent.stdin.write(response)
                independent.stdin.flush()
                del response

            def close_backup():
                _require(independent.poll() is None and time.monotonic() < deadline)
                independent.stdin.write(b'ACK\n')
                independent.stdin.close()
                _require(independent.stdout.read(1) == b'' and independent.wait(timeout=10) == 0
                         and time.monotonic() < deadline)

            if scope is not None:
                # The backup's final bootstrap verification runs after ACK/EOF.
                # Keep the original primary SSH session open until that exit.
                _require(stored == installation and re.fullmatch('[a-f0-9]{64}', stored))
                close_backup()
                _require(primary.poll() is None and time.monotonic() < deadline)
                primary.stdin.write(verb + stored.encode('ascii') + b'\n')
                primary.stdin.flush()
                _require(primary.stdout.readline(7) == b'BOUND\n'
                         and primary.poll() is None and time.monotonic() < deadline)

            _require(primary.poll() is None and time.monotonic() < deadline)
            primary.stdin.write(b'CLOSE\n')
            primary.stdin.close()
            _require(primary.stdout.readline(5) == b'ACK\n' and primary.stdout.read(1) == b''
                     and primary.wait(timeout=10) == 0 and time.monotonic() < deadline)
            if scope is None:
                # Compare retains the original primary-first close sequence.
                close_backup()
            if before:
                _require(observation['delivery'] == stored and time.monotonic() < deadline)
                return observation
            return stored
    except Exception:
        raise RuntimeError('SMS_SOURCE_CHANNEL_HOLD') from None
