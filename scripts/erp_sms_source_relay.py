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
           'erp_sms_initial_archive', 'erp_sms_initial_source', 'erp_sms_terminal_archive', 'erp_sms_restored_custody', 'erp_sms_initial_admission', 'erp_sms_checkpoint_scope', 'erp_sms_backup_pipe')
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
    for loaded in tuple(sys.modules.values()):
        origin = getattr(loaded, '__file__', None)
        if origin and Path(origin).is_relative_to(base):
            check(Path(origin).parent == base and Path(origin).suffix == '.py'
                  and Path(origin).stem in pins)
verify()
# -B alone permits loading previously compiled bytecode. Resolve every
# cache lookup below the null character device instead, even for nested
# imports. Keep the independent backup bundle entirely cache-free.
null = os.lstat('/dev/null')
check(sys.pycache_prefix == '/dev/null' and stat.S_ISCHR(null.st_mode)
      and null.st_uid == 0 and null.st_rdev == os.makedev(1, 3))
if module in ('erp_sms_backup_pipe', 'erp_sms_checkpoint_scope'):
    check(not os.path.lexists(base / '__pycache__'))
if (module,method) in (('erp_release_operator','_supervise_sms'),('erp_pc03_admin','serve_pc03')):
    check(base.parent.name=='deploy' and base.name=='scripts' and
          base.parent.parent.parent==Path('/var/lib/sabalan-blue-green'))
    sys.path.insert(0,str(base))
else:
    sys.path.append(str(base))
import importlib
entry = importlib.import_module(module)
verify()
result = getattr(entry, method)(*args)
verify()
if method in ('_reader_census', '_read_armed_scope', '_read_checkpoint_scope'):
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


def _operator_modules(commit):
    raw = subprocess.check_output(['git', '--no-replace-objects', 'show',
        commit + ':deploy/scripts/erp_sms_owner_sources.py'], cwd=_ROOT, timeout=10)
    catalog, = [ast.literal_eval(node.value) for node in ast.parse(raw).body
                if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name)
                and node.targets[0].id == '_SOURCES']
    _require(all(re.fullmatch(r'[a-z0-9_-]+\.py', name) for name in catalog)
             and 'erp_reader_census_source.py' in catalog and 'erp_sms_admission_scope.py' in catalog)
    names = tuple(name[:-3] for name in catalog)
    _require(len(set(names)) == len(names) and 'erp_release_operator' in names)
    return names


def _command(commit, backup, scope, *, interruption=False, before=False, armed=False, checkpoint=False, watch=False, terminal_ms=None, restored=None):
    terminal = terminal_ms is not None
    if terminal:
        _require(type(terminal_ms) is int and scope is not None and not (before or watch or armed or interruption or checkpoint))
    names = _BACKUP if backup else _PRIMARY
    if watch:
        _require(not (backup or interruption or before or armed or checkpoint) and len(scope) == 4)
        names = ('erp_sms_admin_channel', 'erp_sms_source_peer', 'erp_sms_biometric_channel', 'erp_sms_stage_channel')
    if interruption or armed:
        _require(not backup and scope is not None and not before and not (interruption and armed))
        names = _operator_modules(commit)
    pins = _pins(commit, names)
    root = ('/root/sabalan-recovery-private/sms-owner-' + commit if backup else
            '/var/lib/sabalan-blue-green/operator-' + commit + '/deploy/scripts')
    method = '_compare_pipe' if backup else '_read_pipe'
    args = ()
    if backup and scope is not None:
        method, args = ('_before_pipe' if before else '_terminal_pipe' if terminal else '_retain_pipe'), scope
    if terminal:
        args = (*args, terminal_ms)
    if restored is not None:
        _require(terminal and type(restored) is tuple and len(restored) == 2)
        if backup:
            method, args = '_restored_pipe', (*args, *restored)
    module = names[-1]
    if watch:
        method, args = '_watch', scope
    if checkpoint:
        _require(backup and not (before or armed or interruption) and len(scope) == 2)
        module, method, args = 'erp_sms_checkpoint_scope', '_read_checkpoint_scope', scope
    if armed:
        module, method, args = 'erp_sms_admission_scope', '_read_armed_scope', (commit, *scope)
    if interruption:
        module, method, args = 'erp_reader_census_source', '_reader_census', scope
    return _ssh_bootstrap(root, pins, module, method, args, backup)


def _observer_carrier():
    """Use only the reviewed Windows installation and fixed SSH endpoint."""
    import sys
    source = _ROOT / 'scripts/erp_observer_transport.py'
    pin = '954a23e3b42a994e61fc470b35e33ecc40c87ab52acc7b62d75568a14ff8d22c'
    _require(hashlib.sha256(source.read_bytes()).hexdigest() == pin)
    interpreter = Path(sys.executable)
    for path in (interpreter, source):
        _require(path.is_absolute() and re.fullmatch(r'[a-zA-Z0-9_./:\\-]+', str(path)))
    return '-oProxyCommand=' + str(interpreter) + ' -ISB ' + str(source) + ' ' + pin


def _ssh_bootstrap(root, pins, module, method, args, backup, *, unit=None):
    script = 'root,pins,module,method,args=' + repr((root, pins, module, method, args)) + '\n' + _BOOT
    encoded = base64.b64encode(script.encode('ascii')).decode('ascii')
    remote = ("exec /usr/bin/env -i HOME=/root PATH=/usr/bin:/bin /usr/bin/python3 -ISB -X pycache_prefix=/dev/null -c "
              "'import base64;exec(base64.b64decode(\"" + encoded + "\"))'")
    # The installed edge observer requires the explicit read-only check
    # action. Preserve the SSH bootstrap's exact argv for other purposes.
    if not backup and (module,method) in {
        ('erp_biometric_preparation','primary'), ('erp_sms_admission_scope','_read_armed_scope'),
        ('erp_release_operator','_supervise_sms')}:
        remote += ' check'
    if unit is not None:
        _require(not backup and module == 'erp_release_operator' and method == '_supervise_sms'
                 and re.fullmatch('[a-f0-9]{64}', unit))
        # The SSH child only observes the service. Losing SSH must not
        # restart it, replay a phase or turn its output into an admission.
        remote = ('exec /usr/bin/systemd-run --quiet --wait --collect --service-type=exec '
                  '--property=Restart=no --property=UMask=0077 --property=KillMode=control-group '
                  '--property=StandardOutput=null --property=StandardError=null '
                  '--working-directory=/opt/sabalanerp --unit=sabalan-erp-' + unit + '.service '
                  + remote.removeprefix('exec '))
        _require(len(remote) < 30000)
    # Only the two long-lived observers wait across storage and review gaps.
    # Keep the original authenticated connection. Never reconnect or replay.
    persistent = unit is not None or (module, method) == ('erp_sms_stage_channel', '_watch')
    _require(not persistent or not backup)
    return [r'C:\Windows\System32\OpenSSH\ssh.exe', '-T', '-a', '-x', '-l', 'root',
            '-oBatchMode=yes', '-oIdentitiesOnly=yes', '-oStrictHostKeyChecking=yes',
            '-oUpdateHostKeys=no', '-oClearAllForwardings=yes', '-oControlPath=none',
            '-oConnectTimeout=10', '-oServerAliveInterval=10',
            '-oServerAliveCountMax=9' if persistent else '-oServerAliveCountMax=2',
            *([_observer_carrier()] if persistent else []),
            'sabalan-backup' if backup else 'sabalan-prod', remote]


def _published_selection(*, operator_commit, operation, target, manifest_digest, registry_digest,
                     maintenance, comparison):
    # This separate SSH observation must finish before the deployment owner
    # takes FD9. It has no path to acquire a database lease or write a grant.
    _reviewed(operator_commit)
    _require(re.fullmatch('deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
             and re.fullmatch('[a-f0-9]{40}', target)
             and all(re.fullmatch('[a-f0-9]{64}', value)
                     for value in (manifest_digest, registry_digest, maintenance, comparison)))
    def check_selection():
        # This is a separate protected workstation action for the reviewed
        # combined migration. Never select a release from the SSH response.
        _require(target == 'e95bb9b9fe546efff1377e3347a08686d5ea6e03'
                 and manifest_digest == '4e5b8c69618aaa7c84df5d6ab03c65b6dd2161241b743b820c4957c71eef8813')
        _reviewed(operator_commit)
        def git(*args):
            return subprocess.check_output(['git', '--no-replace-objects', *args], cwd=_ROOT,
                                           stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=12)
        _require(git('rev-parse', 'origin/main').strip() == operator_commit.encode('ascii')
                 and not git('status', '--porcelain', '--untracked-files=all')
                 and git('merge-base', target, operator_commit).strip() == target.encode('ascii')
                 and all(git('rev-parse', target + ':' + name) == git('rev-parse', operator_commit + ':' + name)
                         for name in ('backend', 'frontend', 'packages')))

    check_selection()
    published = subprocess.check_output(
        ['git', 'ls-remote', '--exit-code', 'origin', 'refs/heads/main'], cwd=_ROOT,
        stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20)
    _require(published.splitlines() == [(operator_commit + '\trefs/heads/main').encode('ascii')])
    return check_selection


def _pre_drain_scope(*, operator_commit, operation, target, manifest_digest, registry_digest,
                     maintenance, comparison):
    check_selection = _published_selection(operator_commit=operator_commit,operation=operation,target=target,
        manifest_digest=manifest_digest,registry_digest=registry_digest,maintenance=maintenance,comparison=comparison)
    args = operation, manifest_digest, registry_digest, maintenance, comparison
    command = _command(operator_commit, False, args, armed=True)
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, close_fds=True,
                          creationflags=subprocess.CREATE_NO_WINDOW) as child:
        try:
            _require(child.wait(timeout=540) == 0)
            raw = child.stdout.read(1025)
        finally:
            if child.poll() is None:
                child.kill()
    _require(0 < len(raw) <= 1024 and raw.endswith(b'\n') and raw.count(b'\n') == 1)
    result = json.loads(raw)
    _require(raw == (json.dumps(result, sort_keys=True, separators=(',', ':')) + '\n').encode('ascii')
             and set(result) == {'operator_commit', 'operation', 'target', 'plan_sha256',
                                 'control_image', 'worker', 'previous', 'hold_sha256'}
             and (result['operator_commit'], result['operation'], result['target'], result['plan_sha256'])
             == (operator_commit, operation, target, maintenance)
             and result['control_image'] != result['previous']
             and all(re.fullmatch('sha256:[a-f0-9]{64}', result[k]) for k in ('control_image', 'previous'))
             and all(re.fullmatch('[a-f0-9]{64}', result[k]) for k in ('worker', 'hold_sha256')))
    _reviewed(operator_commit)
    # Prepare the pinned backup command before service drain.
    backup = _command(operator_commit, True, (operation, target), checkpoint=True)
    # Borrow this exact observation once. An interrupted read cannot be
    # retried using a different operation, worker or checkpoint.
    def consume(issuer):
        nonlocal result
        current, result = result, None
        _require(current is not None)
        deadline = time.monotonic() + 180
        _reviewed(operator_commit)
        with subprocess.Popen(backup, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, close_fds=True,
                              creationflags=subprocess.CREATE_NO_WINDOW) as child:
            try:
                _require(child.wait(timeout=deadline - time.monotonic()) == 0)
                data = child.stdout.read(68)
            finally:
                if child.poll() is None:
                    child.kill()
        _require(re.fullmatch(rb'"[a-f0-9]{64}"\n', data) and time.monotonic() < deadline)
        checksum = json.loads(data)
        observation = _compare_before_sms(**current, checkpoint_sha256=checksum,
                                          deadline=deadline, issuer=issuer)
        _require(time.monotonic() < deadline)
        return observation, checksum

    def compare():
        return consume(None)

    def issue_for_maintenance():
        check_selection()
        _require(result is not None)
        fixed = result.copy()
        used = False

        def issue(checksum, sources, live):
            nonlocal used
            _require(not used)
            used = True
            _reviewed(operator_commit)
            lease, database = live['lease'], live['database']
            _require(lease['planSha256'] == maintenance and lease['image'] == fixed['control_image']
                     and database['auth'] == 'scram' and database['database'] == 'sabalanerp'
                     and database['operator'] == database['peerRole'] != 'sabalan_application_runtime'
                     and 0 <= time.time_ns() - _utc_ns(live['observedAt']) < 180_000_000_000)
            # Derive the decision from the protected pre-drain selection,
            # independent Git history, locked archive and live transaction.
            # No grant template or proposed digest is accepted from primary.
            grant = dict(format='sabalan-native-sms-tracking-grant/v1', operation=operation,
                         release=operation[7:], target=target, worker=fixed['worker'],
                         previous=fixed['previous'], hold=fixed['hold_sha256'], image=fixed['control_image'],
                         delivery=live['delivery'], checkpoint=checksum, tokenSha256=lease['tokenSha256'],
                         rows=lease['rows'], pid=lease['pid'], birth=lease['birth'],
                         system=database['systemIdentifier'], oid=database['databaseOid'],
                         operator=database['operator'], **sources)
            return (json.dumps(grant, sort_keys=True, separators=(',', ':'), allow_nan=False) + '\n').encode('ascii')

        _, checkpoint = consume(issue)
        _require(used)
        return checkpoint

    return compare, issue_for_maintenance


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
                        plan_sha256, control_image, worker, previous, hold_sha256, deadline, issuer):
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
    sender = None if issuer is None else lambda live: issuer(checkpoint_sha256, sources, live)
    live = _relay(operator_commit, (operation, target, checkpoint_sha256), admitted=admitted,
                  deadline=deadline, sender=sender)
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


def _relay(operator_commit, scope, *, admitted=None, deadline=None, sender=None, terminal_pin=None, terminal_ms=None, restored_oid=None):
    """Call only from the reviewed checkout during serve_custody. Never retry."""
    try:
        _reviewed(operator_commit)
        before = admitted is not None
        terminal = terminal_pin is not None
        _require(terminal == (terminal_ms is not None))
        if terminal:
            _require(not before and scope is not None and re.fullmatch('[a-f0-9]{64}', terminal_pin))
        _require((not before or scope is not None) and (sender is None or before and callable(sender)))
        observation = None
        verb = b'DRAIN ' if before else b'STORED '
        restored = None
        if restored_oid is not None:
            _require(terminal and re.fullmatch('[1-9][0-9]{0,9}', restored_oid) and int(restored_oid) <= 4294967295)
            restored = (terminal_pin, restored_oid)
        commands = [_command(operator_commit, backup, scope, before=before, terminal_ms=terminal_ms,
                             restored=restored) for backup in (False, True)]
        with ExitStack() as stack:
            if before:
                _require(0 < deadline - time.monotonic() <= 180)
            else:
                _require(deadline is None)
                now = time.monotonic()
                deadline = now + 720
                if terminal:
                    _require(type(terminal_ms) is int)
                    left = (terminal_ms * 1_000_000 - time.time_ns()) / 1e9
                    _require(0 < left <= 900)
                    deadline = min(deadline, now + left)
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
                    if restored is not None:
                        _require(digest == terminal_pin and 'completed' not in source
                                 and source['restoredOid'] == restored_oid != source['identity']['databaseOid'])
                    elif terminal:
                        _require('restoredOid' not in source and digest == terminal_pin)
                        digest = source['completed']
                        _require(re.fullmatch('[a-f0-9]{64}', digest))
                    else:
                        _require('completed' not in source and 'restoredOid' not in source)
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

            if sender is not None:
                _require(observation['delivery'] == stored and independent.returncode == 0)
                issued = sender(observation)
                frame = b'ISSUE ' + hashlib.sha256(issued).hexdigest().encode('ascii') + b' ' + base64.b64encode(issued) + b'\n'
                _require(len(frame) <= 8192 and primary.poll() is None and time.monotonic() < deadline)
                primary.stdin.write(frame)
                primary.stdin.flush()
                del issued, frame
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
