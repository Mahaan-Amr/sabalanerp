"""Private checkpoint preparation and capture under the original FD9 owner.

No CLI or admission. A successful child exit alone does not authorize mutation.
"""
import hashlib
import json
import stat
import os
from pathlib import Path
import re
import subprocess

from erp_native_release import observer
from erp_native_checkpoint import check_serving_catalog
from erp_release_operator import BASE, ENV_FILE, ROOT, require
from erp_sms_checkpoint_control import _sms_checkpoint_control
from erp_sms_checkpoint_marker import _checkpoint_marker, _DIRECTORY
from erp_sms_checkpoint_retention import _sms_checkpoint_retention
from erp_sms_checkpoint_watch import _watch_sms_checkpoint
from erp_sms_drain import _held, _nanos, _stopped
from erp_sms_drained_lease import _sms_drained_lease
from erp_sms_owner_sources import _source_guard
from native_checkpoint import _mount, _REMOTE
from native_provision import _write
from native_source import _docker
import native_postgres_transport as transport


def _render_checkpoint(argv, env, graph, identity):
    # Check the final Compose interpolation without launching a container.
    result = subprocess.run(argv[:argv.index('run')] + ['config', '--format', 'json'],
                            cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                            capture_output=True, timeout=30, check=True)
    actual = json.loads(result.stdout)
    transport.inspect_transport(actual, identity)
    transport.verify_fleet_graph(actual['services'])
    original = graph['services']['deployment']
    resolved = actual['services']['deployment']
    expected = original['environment'].copy()
    for key in ('APP_COMMIT', 'DEPLOYMENT_BACKEND_IMAGE', 'DEPLOYMENT_RELEASE_ID'):
        if key in expected and resolved['environment'][key] != expected[key]:
            expected[key] = env[key]
    url, count = re.subn(r'([?&]connection_limit=)[1-9][0-9]*(?=&|$)', r'\g<1>2', expected['DATABASE_URL'])
    require(count == 1)
    url, count = re.subn(r'([?&]application_name=)[^&]+', r'\g<1>sabalanerp-deployment', url)
    require(count == 1)
    expected['DATABASE_URL'] = url
    require(resolved == dict(original, image=env['DEPLOYMENT_BACKEND_IMAGE'], environment=expected))
    return actual


def _edge_archive(session, name):
    """Pin only the original edge capture output, never discover a replacement."""
    require(re.fullmatch(r'state-[a-f0-9]{64}\.tar', name))
    parent = _DIRECTORY / ('erp-edge-' + session['deploymentId'])
    path = parent / name
    host = observer()
    host.trusted(path)
    require(path.resolve(strict=True) == path and os.listdir(parent) == [name])
    info = path.lstat()
    require(stat.S_IMODE(info.st_mode) == 0o400 and info.st_size > 0 and info.st_size % 10240 == 0)
    return path, (info.st_dev, info.st_ino, info.st_size, info.st_ctime_ns, info.st_mtime_ns)


def _owned_preparation(argv, env, heartbeat, *, host, discard=False):
    """Wait for this child and its original pipes, including after a failed renewal."""
    child = subprocess.Popen(argv, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL if discard else subprocess.PIPE, stderr=subprocess.PIPE, pass_fds=(9,) if host else ())
    failed = False
    while True:
        try:
            output, errors = child.communicate(timeout=60)
            break
        except subprocess.TimeoutExpired:
            try:
                require(heartbeat() is True)
            except BaseException:
                failed = True
        except BaseException:
            failed = True
            if child.returncode is not None:
                raise RuntimeError('ERP_SMS_PREPARATION_HOLD') from None
    require(not failed and child.returncode == 0 and not errors and (discard or len(output) <= 8192))
    return output


def _retain_checkpoint(*, lock, session, identity, pin, heartbeat, verify):
    """Use the same export, restricted SSH owner and receipt as deploy.sh."""
    from erp_sms_checkpoint_control import _drained_command
    from erp_sms_lease import _unique

    verify()
    operation = session['deploymentId']
    reports = ROOT / 'reports/deploy'
    stage = {'SERVICES_DRAINED': 'BEFORE_CHECKPOINT', 'REMOTE_CHECKPOINT_VERIFIED': 'AFTER_CHECKPOINT'}[session['phase']]
    suffix = operation + '-' + stage + '.json'
    holds = reports / ('retention-holds-' + suffix)
    receipt = reports / ('remote-retention-' + suffix)
    host = observer()
    host.trusted(reports, True)
    require(not os.path.lexists(receipt) and not os.path.lexists(holds))
    backup, = [line.partition('=')[2] for line in ENV_FILE.read_text().splitlines()
               if line.startswith('DEPLOYMENT_BACKUP_HOST=')]
    require(re.fullmatch('[A-Za-z0-9][A-Za-z0-9.-]*', backup))
    mount = _mount(backup, _REMOTE)
    graph = transport.render_graph(ENV_FILE, identity, ROOT)
    roles = transport.verify_control_graph(operation, graph)
    require(transport.verify_original_roles(identity, graph, pin['release']['operation']) == roles)
    image, = json.loads(_docker('image', 'inspect', session['controlImage']))
    argv, env = _drained_command(session=session, identity=identity, graph=graph,
                                 image_inspect=image, action='export-holds')
    try:
        _render_checkpoint(argv, env, graph, identity)
        verify()
        exported = _owned_preparation(argv, env, heartbeat, host=False)
        require(json.loads(exported, object_pairs_hook=_unique) == {'file': '/app/deployment-reports/' + holds.name})
    finally:
        env.clear()
    verify()
    digest = host.file_digest(holds)
    require(_mount(backup, _REMOTE) == mount and not os.path.lexists(receipt))
    raw = _owned_preparation(['/usr/bin/node', Path(__file__).with_name('backup-retention-host.mjs'),
                              ENV_FILE, operation, stage, receipt, holds],
                             {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}, heartbeat, host=True)
    verify()
    retained = _sms_checkpoint_retention(lock=lock, session=session, stage=stage)
    require(json.loads(raw, object_pairs_hook=_unique) == {
        'file': str(receipt), 'sha256': retained['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256']})
    require(host.file_digest(holds) == digest and _mount(backup, _REMOTE) == mount)
    return retained


def _returned_carriers(raw, session, *, early=False):
    """Transport check only. The caller must observe the journal and both IDs again."""
    require(type(raw) is bytes and 0 < len(raw) <= 8192)
    result = json.loads(raw.decode('ascii'))
    require(type(result) is dict and json.dumps(result, separators=(',', ':'), allow_nan=False).encode() == raw)
    fields = ('deploymentId', 'releaseId', 'targetCommit', 'phase')
    hashes = ('inventorySha256', 'workerReference' if early else 'recoveryReference', 'journalAnchor')
    require(set(result) == {*fields, *hashes, 'carriers', 'format'} and
            result['format'] == ('sabalan-early-rollback-carriers/v1' if early else 'sabalan-enrolled-rollback-carriers/v1') and
            all(result[k] == session[k] for k in fields) and
            all(re.fullmatch('[a-f0-9]{64}', result[k]) for k in hashes))
    carriers = result['carriers']
    require(type(carriers) is list and len(carriers) in ((1, 2) if early else (2,)))
    services = ('backend', 'backend-api-[a-f0-9]{48}')
    if early:
        require(session['phase'] == 'MUTATION_STARTED')
        if len(carriers) == 1:
            services = ('(?:backend|backend-api-[a-f0-9]{48})',)
    ids = set()
    for entry, service in zip(carriers, services, strict=True):
        require(set(entry) == {'service', 'id', 'originalId', 'image', 'row'} and
                re.fullmatch(service, entry['service']) and re.fullmatch('sha256:[a-f0-9]{64}', entry['image']))
        for key in ('id', 'originalId'):
            require(re.fullmatch('[a-f0-9]{64}', entry[key]) and entry[key] not in ids)
            ids.add(entry[key])
        row = entry['row']
        require(type(row) is list and len(row) == 18 and row[:2] == [entry['id'], entry['image']]
                and all(type(row[i]) is str for i in (2, 15, 16))
                and row[3:7] == ['sabalanerp', entry['service'], 'False', 'created']
                and all(type(row[i]) is int and row[i] == 0 for i in (7, 8, 17))
                and all(x is False for x in row[9:14]) and row[14] == '')
    return result


def _reader_closure_exit(child):
    # The supervisor persists code locations only. Each fixed refusal has a
    # distinct line. Never record a child's stderr, stdout or exception text.
    if child.returncode == 1 and not child.stdout:
        def held(stage):
            return child.stderr == (b'BIOMETRIC_CLOSURE_' + stage + b'\nProtected configuration requires '
                                    b'the original verified operations files and deployment lock.\n')

        require(not held(b'OPEN'))
        require(not held(b'SESSION'))
        require(not held(b'ISSUER'))
        require(not held(b'HANDOFF'))
        require(not held(b'CENSUS'))
        require(not held(b'INTENT'))
        require(not held(b'DECISION'))
        require(not held(b'RECHECK'))
        require(not held(b'APPEND'))
        require(not held(b'RETURN'))
    require(child.returncode == 0 and not child.stderr and not child.stdout)


def _configuration_cut(*, release_input=None, **config):
    # Validation and pin checks may fail before the private pipe takes ownership.
    try:
        return _run_configuration_cut(release_input=release_input, **config)
    finally:
        if type(release_input) is bytearray:
            release_input[:] = bytes(len(release_input))


def _run_configuration_cut(*, lock, session, plan_raw, maintenance, mode, action, approval=None, enrolled_cut=None, reader_cut=None,
                       release_input=None, release_deadline=None, replacement=None):
    """Run the exact configuration bootstrap pinned in the operator's deploy.sh."""
    installing = {'installation-preflight': 'PREFLIGHT', 'installation-inventory': 'TRAFFIC_BLOCKED',
                  'installation-drain-check': 'TRAFFIC_BLOCKED', 'installation-drain': 'TRAFFIC_BLOCKED',
                  'installation-drained': 'TRAFFIC_BLOCKED', 'installation-drain-recover': 'TRAFFIC_BLOCKED',
                  'installation-prepare': 'REMOTE_CHECKPOINT_VERIFIED',
                  'installation-stage': 'MUTATION_STARTED', 'installation-initialize': 'MUTATION_STARTED'}
    replacing = action == 'release-worker-stage'
    rendering = replacing or action == 'release-worker-render'
    require(replacing == (replacement is not None))
    verifying = action == 'verify-enrollment'
    comparing = action == 'pc03-preflight'
    early = action == 'early-rollback-carriers'
    returning = early or action == 'enrolled-rollback-carriers'
    stopping = returning and release_input is not None
    if returning:
        import time
        if stopping:
            require(not early and session['phase'] in ('RELEASE_STARTED','GATES_PASSED') and type(release_input) is dict
                    and set(release_input) == {'stopSha256'} and re.fullmatch('[a-f0-9]{64}', release_input['stopSha256']))
        require(session['phase'] in ('MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED', 'GATES_PASSED')
                and session['bootstrap'] is False and mode == ('legacy' if early else 'protected') and approval is None
                and (not early or session['phase'] == 'MUTATION_STARTED')
                and type(release_deadline) is float
                and session['maintenanceImages']['planSha256'] == maintenance)
    elif comparing:
        require(type(release_input) is bytearray and 0 < len(release_input) <= 4096
                and type(release_deadline) is float and session['phase'] == 'LEASE_ACQUIRED'
                and session['bootstrap'] is False and mode == 'legacy' and approval is None
                and session['maintenanceImages']['planSha256'] == maintenance)
    elif verifying:
        import time
        require(release_input is None and type(release_deadline) is float
                and session['phase'] == 'GATES_PASSED' and session['bootstrap'] is False
                and mode == 'protected' and approval is None and session['maintenanceImages']['planSha256'] == maintenance)
    elif rendering:
        import time
        require(type(release_input) is dict and type(release_deadline) is float
                and session['phase'] == 'RELEASE_STARTED' and session['bootstrap'] is False
                and mode == 'protected' and approval is None and session['maintenanceImages']['planSha256'] == maintenance)
    else:
        require(release_input is None and release_deadline is None)
    partial = action == 'inspect-early-installation'
    inspecting = partial or action == 'inspect-installation'
    env = {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}
    if stopping:
        env['SABALAN_CANDIDATE_STOP_SHA256'] = release_input['stopSha256']
    require(partial == (reader_cut is not None))
    if partial:
        require(enrolled_cut is None and re.fullmatch('[a-f0-9]{64}', reader_cut))
        env['SABALAN_EXPECT_READER_INVENTORY_SHA256'] = reader_cut
    elif inspecting:
        require(type(enrolled_cut) is str and re.fullmatch('[a-f0-9]{64}', enrolled_cut))
        env['SABALAN_EXPECT_ENROLLED_CUT_SHA256'] = enrolled_cut
    else:
        require(enrolled_cut is None)
    if inspecting:
        require(mode == 'protected' and approval is None and session['phase'] == 'MUTATION_STARTED'
                and session['bootstrap'] is False and session['maintenanceImages']['planSha256'] == maintenance)
    elif rendering or verifying or comparing or returning:
        require(enrolled_cut is None and reader_cut is None)
    elif action in installing:
        require(mode == 'legacy' and session['phase'] == installing[action]
                and type(approval) is str and re.fullmatch('[a-f0-9]{64}', approval))
    else:
        require(approval is None and mode in ('legacy', 'protected') and action in ('status', 'record', 'verify'))
    require(re.fullmatch('[a-f0-9]{64}', maintenance) and hashlib.sha256(plan_raw).hexdigest() == maintenance)
    held = lock.check()
    host = observer()
    plan = BASE / ('review-maintenance-' + maintenance + '.json')
    shell = Path(__file__).with_name('deploy.sh')
    shell_pin = json.loads(plan_raw)['operations']['files']['deploy/scripts/deploy.sh']
    host.trusted(shell)
    program = shell.read_bytes()
    require(hashlib.sha256(program).hexdigest() == shell_pin)
    # This is the existing Node program, not shell evaluation. Only the
    # original heredoc is executable, never data from the release session.
    start = b"<<'CONFIGURATION_OWNER_NODE'\n"
    end = b'\nCONFIGURATION_OWNER_NODE\n'
    require(program.count(start) == program.count(end) == 1)
    bootstrap, rest = program.split(start)[1].split(end)
    require(bootstrap.startswith(b"import fs from 'node:fs';") and rest.startswith(b')\n'))

    def check():
        host.trusted(plan)
        require(stat.S_IMODE(plan.lstat().st_mode) == 0o400 and plan.read_bytes() == plan_raw
                and host.file_digest(shell) == shell_pin and lock.check() == held)

    check()
    command = 'legacy' if mode == 'legacy' and action in ('record', 'verify') else action
    argv = ['/usr/bin/node', '--input-type=module', '-', shell.parents[2], plan, maintenance,
                            session['deploymentId'] if inspecting else '', maintenance if inspecting else '',
                            '1', command, ROOT, ROOT / 'reports/deploy/active-deployment-session.json',
                            session['deploymentId'], session['releaseId'], session['targetCommit'], session['phase'],
                            *([approval] if action in installing else [])]
    if returning:
        remaining = release_deadline - time.monotonic()
        require(0 < remaining <= 900)
        child = subprocess.run([*argv, maintenance], input=bootstrap, cwd=ROOT, pass_fds=(9,),
                               capture_output=True, env=env, timeout=remaining)
        check()
        require(time.monotonic() < release_deadline and child.returncode == 0 and not child.stderr)
        if stopping:
            from erp_sms_lease import _unique
            require(len(child.stdout) <= 1024)
            frame = json.loads(child.stdout, object_pairs_hook=_unique)
            require(json.dumps(frame, separators=(',', ':'), allow_nan=False).encode() == child.stdout
                    and set(frame) == {'format','stopSha256','operationId','decisionSha256','expiresAt'}
                    and frame['format'] == 'sabalan-candidate-stop-approval/v1'
                    and frame['stopSha256'] == release_input['stopSha256']
                    and type(frame['expiresAt']) is int and frame['expiresAt'] > time.time_ns()//1_000_000 + 30000
                    and all(re.fullmatch('[a-f0-9]{64}', frame[k]) for k in ('operationId','decisionSha256')))
            return frame
        return _returned_carriers(child.stdout, session, early=early)
    if comparing:
        return _pc03_compare(argv, bootstrap, env, release_input, release_deadline, check)
    if rendering:
        # The pinned bootstrap stays on stdin. Only the seven comparison
        # hashes cross this bounded pipe, never the rendered environment.
        frame = json.dumps(release_input, separators=(',', ':'), allow_nan=False).encode('ascii')
        require(0 < len(frame) <= 1024)
        rfd, wfd = os.pipe2(os.O_CLOEXEC | os.O_NONBLOCK)
        try:
            try:
                require(rfd > 2 and rfd != 9 and os.write(wfd, frame) == len(frame))
            finally:
                os.close(wfd)
            env['SABALAN_RELEASE_RENDER_FD'] = str(rfd)
            remaining = release_deadline - time.monotonic()
            require(0 < remaining <= 900)
            if replacing:
                return _worker_stage(argv, bootstrap, env, rfd, release_deadline, check, replacement)
            child = subprocess.run(argv, input=bootstrap, cwd=ROOT, pass_fds=(9, rfd),
                                   capture_output=True, env=env, timeout=remaining)
        finally:
            os.close(rfd)
        check()
        require(time.monotonic() < release_deadline and child.returncode == 0 and not child.stderr
                and re.fullmatch(rb'[a-f0-9]{64}', child.stdout))
        return child.stdout.decode('ascii')
    if partial:
        # Keep the diagnostic on an inherited pipe. Only the exact classified
        # hold may supply a comparison. Never translate this into a commit.
        read_fd, write_fd = os.pipe2(os.O_CLOEXEC | os.O_NONBLOCK)
        try:
            try:
                env['SABALAN_READER_HOLD_FD'] = str(write_fd)
                child = subprocess.run(argv, input=bootstrap, cwd=ROOT, pass_fds=(9, write_fd),
                                       capture_output=True, env=env, timeout=90)
            finally:
                os.close(write_fd)
            frame = os.read(read_fd, 131)
            require(len(frame) == 130 and not os.read(read_fd, 1))
        finally:
            os.close(read_fd)
        check()
        require(child.returncode == 1 and not child.stdout and re.fullmatch(
            rb'BIOMETRIC_ENROLLMENT_(?:(WORKER|API)_(CENSUS_GAP|CREATED_PEER_EXITED)|PAIR_CREATED)_HOLD\n'
            rb'Protected configuration requires the original verified operations files and deployment lock\.\n',
            child.stderr))
        require(frame[:65] == reader_cut.encode('ascii') + b' ' and re.fullmatch(rb'[a-f0-9]{64}\n', frame[65:]))
        return frame[65:-1].decode('ascii')
    remaining = release_deadline - time.monotonic() if verifying else None
    require(not verifying or 0 < remaining <= 900)
    child = subprocess.run(argv, input=bootstrap, cwd=ROOT, pass_fds=(9,), capture_output=True, env=env, timeout=remaining)
    check()
    require(not verifying or time.monotonic() < release_deadline)
    if action == 'installation-drained':
        return _reader_closure_exit(child)
    expected = b'committed' if inspecting else mode.encode('ascii') if action == 'status' else b''
    require(child.returncode == 0 and not child.stderr and child.stdout == expected)


def _pc03_compare(argv, bootstrap, env, frame, deadline, check):
    """The owner keeps its own FD 3. Remap the anonymous pipe only in the child."""
    import time
    shim = ("import os,sys;fd=int(sys.argv[1]);"
            "os.dup2(fd,3) if fd!=3 else os.set_inheritable(3,True);"
            "os.close(fd) if fd!=3 else None;"
            "os.execv('/usr/bin/node',sys.argv[2:])")
    try:
        check()
        rfd, wfd = os.pipe2(os.O_CLOEXEC | os.O_NONBLOCK)
        try:
            try:
                require(rfd > 2 and rfd != 9 and os.write(wfd, frame) == len(frame))
            finally:
                os.close(wfd)
            left = deadline - time.monotonic()
            require(0 < left <= 900)
            child = subprocess.run(['/usr/bin/python3', '-IB', '-c', shim, str(rfd), *argv],
                input=bootstrap, cwd=ROOT, pass_fds=(9, rfd), env=env, timeout=min(90, left),
                stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            require(child.returncode == 0 and not child.stderr and re.fullmatch(rb'[a-f0-9]{64}', child.stdout))
        finally:
            os.close(rfd)
        check()
        require(time.monotonic() < deadline)
        return child.stdout.decode('ascii')
    except Exception:
        raise RuntimeError('ERP_PC03_COMPARISON_HOLD') from None
    finally:
        frame[:] = bytes(len(frame))


def _worker_stage(argv, bootstrap, env, rfd, deadline, check, replacement):
    # Private link to the original systemd owner. Both endpoints are
    # anonymous. A disconnect at any step consumes the attempt.
    import socket
    import time
    from erp_sms_source_peer import _systemd_owner
    owner = _systemd_owner(os.getpid())
    config_hash, stopped, acknowledge = replacement
    require(re.fullmatch('[a-f0-9]{64}', config_hash) and callable(acknowledge))

    def remaining():
        check()
        require(_systemd_owner(os.getpid()) == owner)
        left = deadline - time.monotonic()
        require(0 < left <= 900)
        return left

    stopped()
    parent, channel = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
    with parent, channel:
        fd = channel.fileno()
        require(fd > 2 and fd not in (9, rfd))
        env['SABALAN_WORKER_STAGE_FD'] = str(fd)
        remaining()
        child = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                 cwd=ROOT, env=env, pass_fds=(9, rfd, fd))
        with child:
            try:
                channel.close()
                with child.stdin:
                    require(child.stdin.write(bootstrap) == len(bootstrap))
                child.stdin = None
                parent.settimeout(remaining())
                require(parent.send(config_hash.encode('ascii')) == 64)
                result = None
                for step in ('intent', 'removed', 'created'):
                    parent.settimeout(remaining())
                    data = parent.recv(128)
                    require(child.poll() is None and re.fullmatch(step.encode('ascii') + rb' [a-f0-9]{64}', data))
                    cid = data[-64:].decode('ascii')
                    remaining()
                    result = acknowledge(step, cid)
                    require(result is None if step != 'created' else
                            type(result) is tuple and len(result) == 2 and all(callable(fn) for fn in result))
                    parent.settimeout(remaining())
                    require(child.poll() is None and parent.send(data) == len(data))
                output, error = child.communicate(timeout=remaining())
                require(child.returncode == 0 and not error and output == cid.encode('ascii')
                        and parent.recv(128) == b'')
                remaining()
                result[0]()
                return cid, result
            finally:
                if child.poll() is None:
                    child.kill()
                child.wait()


def _checkpoint_configuration(session):
    operation = session['deploymentId']
    scripts = Path(__file__).parent
    check = subprocess.run(['/usr/bin/node', scripts / 'protected-configuration.mjs', 'sms-checkpoint-boundary',
                            ROOT, ROOT / 'reports/deploy/active-deployment-session.json', operation,
                            session['releaseId'], session['targetCommit'], session['phase']],
                           pass_fds=(9,), cwd=ROOT, env={'PATH':'/usr/bin:/bin', 'LC_ALL':'C'},
                           stdin=subprocess.DEVNULL, capture_output=True, timeout=36)
    require(check.returncode == 0 and not check.stdout and not check.stderr)


def _capture_drained_checkpoint(*, lock, session, identity, pin, advisory_pid, operator_commit,
                               maintenance, configuration_mode, promotion_recheck, stage, reader_cut=None):
    """Single original owner from the drained edge through the backup child.

    The native release supplies the pre-drain plan pin and configuration mode.
    No scanner replacement, configuration enrollment or application mutation here.
    """
    import time
    from erp_sms_dispatch_guard import _attest_dispatch
    from erp_sms_heartbeat import _sms_heartbeat
    from copy import deepcopy
    from erp_sms_saved_plan import _sms_saved_plan

    owner = os.getpid()
    held = lock.check()
    original = deepcopy((session, identity, pin))
    raw = _sms_saved_plan(lock=lock, session=session, operator_commit=operator_commit, phase='SERVICES_DRAINED')
    sources = _source_guard(plan_raw=raw, operator_commit=operator_commit, lock=lock, session=session)
    require(session['maintenanceImages']['planSha256'] == maintenance
            and session['maintenanceImages']['content']['uploadPolicy'] == 'no-malware-scan'
            and 'preservedClamav' not in session and not session['rollbackReleaseSet'].get('clamav'))
    config = dict(lock=lock, session=session, plan_raw=raw, maintenance=maintenance, mode=configuration_mode)
    if reader_cut is None:
        _configuration_cut(**config, action='status')
    else:
        # The generic status probe deliberately refuses an interrupted
        # inventory. Resume only the closure verified by this live owner.
        require(configuration_mode == 'legacy')
        reader_cut()
        _configuration_cut(**config, action='verify')
        _checkpoint_configuration(session)
        reader_cut()
    heartbeat = _sms_heartbeat(lock=lock, session=session, pin=pin, identity=identity, advisory_pid=advisory_pid,
                               plan_raw=raw, operator_commit=operator_commit, before_retention=True)
    require(heartbeat() is True)
    host = observer()
    files = [ROOT / 'docker-compose.prod.yml', ENV_FILE]
    previous = [host.file_digest(p) for p in files]
    guard, _ = _sms_drained_lease(lock=lock, session=session, identity=identity, advisory_pid=advisory_pid)
    marker = _checkpoint_marker(lock=lock, session=session, pin=pin)

    def verify():
        require(os.getpid() == owner and lock.check() == held and (session, identity, pin) == original)
        sources()
        if reader_cut is not None:
            reader_cut()
        require(previous == [host.file_digest(p) for p in files])
        marker()
        guard()

    verify()
    edge = pin['release']['erpEdge']['head']
    nginx = pin['fleet']['nginx']['container']
    require(all(re.fullmatch('[a-f0-9]{64}', value) for value in (edge, nginx)))
    module = Path(__file__).with_name('erp-edge-fallback.mjs')
    script = """import {pathToFileURL} from 'node:url';
const [file,nginxId,target,head]=process.argv.slice(2);
const {_captureSmsEdge}=await import(pathToFileURL(file));
await _captureSmsEdge({nginxId,target,head});"""
    output = _owned_preparation(['/usr/bin/node', '--input-type=module', '-e', script, 'sms-edge-capture',
                                 module, nginx, session['targetCommit'], edge],
                                {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}, heartbeat, host=True)
    require(re.fullmatch(rb'state-[a-f0-9]{64}\.tar\n', output))
    name = output[:-1].decode('ascii')
    archive = _edge_archive(session, name)
    verify()
    require(heartbeat() is True)
    _attest_dispatch(lock=lock, session=session, pin=pin, advisory_pid=advisory_pid)
    require(heartbeat() is True)
    verify()
    retained = _retain_checkpoint(lock=lock, session=session, identity=identity, pin=pin,
                                         heartbeat=heartbeat, verify=verify)
    bound = _sms_heartbeat(lock=lock, session=session, pin=pin, identity=identity, advisory_pid=advisory_pid,
                           plan_raw=raw, operator_commit=operator_commit)
    require(bound() is True)
    verify()
    _configuration_cut(**config, action='record')
    verify()
    require(_edge_archive(session, name) == archive and retained == _sms_checkpoint_retention(lock=lock, session=session))
    _owned_checkpoint(deadline=time.monotonic() + 180, lock=lock, session=session, identity=identity, pin=pin,
                      advisory_pid=advisory_pid, operator_commit=operator_commit, edge_name=name)
    from erp_sms_checkpoint_phases import _finish_checkpoint

    def unchanged():
        require(os.getpid() == owner and lock.check() == held and (session, identity, pin) == original)
        sources()
        cut = reader_cut() if reader_cut is not None else None
        require(previous == [host.file_digest(p) for p in files] and _edge_archive(session, name) == archive)
        return cut

    remote, begin = _finish_checkpoint(config=config, identity=identity, pin=pin, advisory_pid=advisory_pid,
                              operator_commit=operator_commit, retained=retained, unchanged=unchanged, stage=stage,
                              promotion_recheck=promotion_recheck)
    unchanged()
    def prepare_mutation(approval, window):
        require(reader_cut is not None and configuration_mode == 'legacy')
        unchanged()
        return begin(approval, window)

    return remote, prepare_mutation


def _owned_checkpoint(*, deadline, lock, session, identity, pin, advisory_pid, operator_commit, edge_name):
    """Single-threaded original owner only, after admission and retention.

    The private control heartbeat must confirm success explicitly. No renewal
    overlaps the quiet checks. Never kill or relaunch a checkpoint on failure.
    """
    import time
    from erp_sms_checkpoint_sync import _checkpoint_sync
    from erp_sms_heartbeat import _sms_heartbeat
    from erp_sms_saved_plan import _sms_saved_plan

    held = lock.check()
    plan_raw = _sms_saved_plan(lock=lock, session=session, operator_commit=operator_commit, phase='SERVICES_DRAINED')
    sources = _source_guard(plan_raw=plan_raw, operator_commit=operator_commit, lock=lock, session=session)
    archive = _edge_archive(session, edge_name)
    heartbeat = _sms_heartbeat(lock=lock, session=session, identity=identity, pin=pin,
                               advisory_pid=advisory_pid, plan_raw=plan_raw, operator_commit=operator_commit)
    require(session['phase'] == 'SERVICES_DRAINED' and len(os.listdir('/proc/self/task')) == 1
            and heartbeat() is True and lock.check() == held)
    sources()
    wait_started, child_side, cancel = _checkpoint_sync(session=session, deadline=deadline)
    try:
        pid = os.fork()
    except BaseException:
        cancel()
        raise
    if pid == 0:
        try:
            _capture_checkpoint(lock=lock, session=session, identity=identity, pin=pin,
                                advisory_pid=advisory_pid, plan_raw=plan_raw, operator_commit=operator_commit,
                                notify_running=child_side())
        except BaseException:
            os._exit(1)
        os._exit(0)

    failed = False
    try:
        wait_started(pid)
    except BaseException:
        failed = True
    # A missing start message cannot authorize a concurrent renewal. Wait
    # for the same child and leave the attempt fenced for reconciliation.
    renew = None if failed else time.monotonic() + 60
    while True:
        try:
            observed, status = os.waitpid(pid, os.WNOHANG)
            if observed == pid:
                break
        except ChildProcessError:
            raise RuntimeError('ERP_SMS_CHECKPOINT_OWNER_HOLD') from None
        except BaseException:
            failed = True
            continue
        try:
            if renew is not None and time.monotonic() >= renew:
                renew = time.monotonic() + 60
                require(lock.check() == held and heartbeat() is True and lock.check() == held)
            time.sleep(1)
        except BaseException:
            failed = True
    require(not failed and os.WIFEXITED(status) and os.WEXITSTATUS(status) == 0 and lock.check() == held)
    require(_sms_saved_plan(lock=lock, session=session, operator_commit=operator_commit,
                            phase='SERVICES_DRAINED') == plan_raw)
    # Keep the protected shell's edge verification before either transition.
    # An exit code from the backup child does not prove that the routing
    # state entered the COMPLETE manifest or that its source stayed intact.
    require(_edge_archive(session, edge_name) == archive)
    digest = hashlib.sha256()
    with os.fdopen(os.open(archive[0], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
        require(os.path.samestat(os.fstat(stream.fileno()), archive[0].lstat()))
        for chunk in iter(lambda: stream.read(1024**2), b''):
            digest.update(chunk)
    require(digest.hexdigest() == edge_name[6:-4] and _edge_archive(session, edge_name) == archive)
    sources()
    verified = subprocess.run(['/usr/bin/node', Path(__file__).with_name('erp-edge-fallback.mjs'),
                               'verify-checkpoint', ROOT, pin['fleet']['nginx']['container'],
                               ROOT / 'reports/deploy/active-deployment-session.json', edge_name],
                              cwd=ROOT, pass_fds=(9,), stdin=subprocess.DEVNULL, capture_output=True,
                              env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}, timeout=45)
    require(verified.returncode == 0 and not verified.stdout and not verified.stderr)
    sources()
    require(_edge_archive(session, edge_name) == archive and lock.check() == held)


def _capture_checkpoint(*, lock, session, identity, pin, advisory_pid, plan_raw, operator_commit, notify_running):
    """The calling process must be the child of the original heartbeat owner."""
    env = {}
    try:
        require(Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0)
        sources = _source_guard(plan_raw=plan_raw, operator_commit=operator_commit, lock=lock, session=session)
        held = lock.check()
        parent = os.getppid()
        require(parent > 1 and os.path.samestat(os.fstat(9), os.stat(f'/proc/{parent}/fd/9')))
        guard, started = _sms_drained_lease(lock=lock, session=session, identity=identity, advisory_pid=advisory_pid)
        marker = _checkpoint_marker(lock=lock, session=session, pin=pin)
        host = observer()
        operation = session['deploymentId']
        worker = pin['fleet']['backend']
        previous = session['rollbackReleaseSet']['backend']
        require(worker['image'] == previous and re.fullmatch('[a-f0-9]{64}', worker['container']))
        start = _nanos(started)
        stopped = _stopped(worker['container'], previous, start)
        source = dict(oid=identity['databaseOid'], systemIdentifier=identity['systemIdentifier'])
        config = ROOT / 'docker-compose.prod.yml'
        files = [config, ENV_FILE]
        pins = [host.file_digest(p) for p in files]
        backup, = [line.partition('=')[2] for line in ENV_FILE.read_text().splitlines()
                   if line.startswith('DEPLOYMENT_BACKUP_HOST=')]
        require(re.fullmatch('[A-Za-z0-9][A-Za-z0-9.-]*', backup))
        mount = _mount(backup, _REMOTE)
        retention = _sms_checkpoint_retention(lock=lock, session=session)
        receipt = retention['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256']
        graph = transport.render_graph(ENV_FILE, identity, ROOT)
        roles = transport.verify_control_graph(pin['release']['operation'], graph)
        require(re.fullmatch(rb'[a-f0-9]{64}\n', roles) and transport.verify_original_roles(identity, graph, operation) == roles)
        image, = json.loads(_docker('image', 'inspect', session['controlImage']))
        bound = dict(session=session, identity=identity, graph=graph, image_inspect=image, retention_sha256=receipt)
        argv, env = _sms_checkpoint_control(**bound)
        require(all(env[key] == value for key, value in retention.items()))
        _render_checkpoint(argv, env, graph, identity)
        transport.verify_backing(transport.fleet_names(), _docker)
        check_serving_catalog(identity)
        guard()
        sources()
        _checkpoint_configuration(session)
        marker()
        require(_held(host, pin['release'], operation, previous, source) == pin['release']['buyerSmsReviewSha256'])
        require(_stopped(worker['container'], previous, start) == stopped)
        require(_sms_checkpoint_retention(lock=lock, session=session) == retention)
        require([host.file_digest(p) for p in files] == pins and _mount(backup, _REMOTE) == mount)
        require(transport.verify_control_graph(pin['release']['operation'], graph) == roles)
        require(not _docker('ps', '--all', '--quiet', '--no-trunc', '--filter',
                            'name=^/sabalan-checkpoint-' + operation + '$'))
        require(transport.verify_original_roles(identity, graph, operation) == roles)
        sources()
        guard()
        require(lock.check() == held and os.getppid() == parent)
        # Exclusive, durable attempt before launch. Never delete an ambiguous
        # record, even if the Docker client did not return a container ID.
        host.trusted(BASE, True)
        _write(BASE / ('checkpoint-attempt-' + operation + '.json'),
               (json.dumps(dict(deploymentId=operation, image=session['controlImage'], retention=receipt,
                                plan=session['maintenanceImages']['planSha256']), sort_keys=True) + '\n').encode(), 0o400)
        child = subprocess.Popen(argv, cwd=ROOT, env=env, close_fds=True, stdin=subprocess.DEVNULL,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        _watch_sms_checkpoint(child=child, lock=lock, notify_running=notify_running, **bound)
        marker()
        sources()
        require(lock.check() == held and os.getppid() == parent and _mount(backup, _REMOTE) == mount)
    except Exception:
        raise RuntimeError('ERP_SMS_CHECKPOINT_OWNER_HOLD') from None
    finally:
        env.clear()
