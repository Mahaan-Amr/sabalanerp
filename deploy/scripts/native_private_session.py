"""Native transfer bound to the protected shell, its host lock and original session."""
import os
import hashlib
import json
import stat
import sys
from pathlib import Path
import re
import select

import native_advisory
import native_owner_bridge
import native_private_operator
from docker_engine_controller import require


_SCRIPT = Path(__file__).resolve().with_name('deploy.sh')


def _flock(process):
    info = (process / 'fdinfo' / '9').read_text()
    records = re.findall(r'^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+(\d+\s+\S+\s+0\s+EOF)$',
                         info, re.M)
    require(len(records) == 1)
    return records[0]


def _script_open(fds):
    for fd in fds.iterdir():
        try:
            if fd.samefile(_SCRIPT):
                return True
        except FileNotFoundError as error:
            # An unrelated shell descriptor can close between readdir and stat.
            if error.filename != str(fd) or fd.name in ('7', '8', '9'):
                raise
    return False


class _Parent:
    def __init__(self):
        self.pid = os.getppid()
        self.host = native_advisory.InheritedHost()
        self.pipes = tuple(os.fstat(fd).st_ino for fd in (0, 1))
        require(self.pipes[0] != self.pipes[1])
        self.check()

    def check(self):
        self.host.check()
        parent = Path(f'/proc/{self.pid}')
        fds = parent / 'fd'
        require(self.pid > 1 and os.getppid() == self.pid and parent.stat().st_uid == 0
                and (parent / 'exe').samefile('/bin/sh')
                and (fds / '9').samefile('/proc/self/fd/9'))
        # Reopening the same inode does not inherit the open description's flock.
        require(_flock(parent) == _flock(Path('/proc/self')))
        argv = (parent / 'cmdline').read_bytes().split(b'\0')
        require((parent / 'cwd' / os.fsdecode(argv[1])).samefile(_SCRIPT)
                and _script_open(fds))
        for fd, inode in enumerate(self.pipes):
            pipe = f'pipe:[{inode}]'
            peer = str(7 + fd)
            flags = re.search(r'^flags:\s+([0-7]+)$', (parent / 'fdinfo' / peer).read_text(), re.M)
            require(os.readlink(Path(f'/proc/self/fd/{fd}')) == pipe
                    and os.readlink(fds / peer) == pipe
                    and flags and int(flags[1], 8) & os.O_ACCMODE == 1 - fd)
        require(os.getppid() == self.pid)

    def send(self, status):
        self.check()
        require(select.select([], [1], [], 5)[1])
        require(not select.select([0], [], [], 0)[0])
        require(os.write(1, status) == len(status))

    def receive(self, maximum, timeout):
        # The shell must send one atomic line (well below PIPE_BUF) per reply.
        # Other shell children can inherit the pipe writer. EOF alone cannot
        # identify loss of the original deployment shell during a long wait.
        parent_fd = os.pidfd_open(self.pid)
        try:
            self.check()
            ready, _, _ = select.select([0, parent_fd], [], [], timeout)
            require(ready == [0])
            frame = os.read(0, maximum + 1)
        finally:
            os.close(parent_fd)
        self.check()
        return frame


def run(*, images, serving_release, serving_commit, directory, indexes, image,
        backup_host, maximum_bytes, inspect_only=False, transfer=False):
    """Trusted inputs only. Parent writes fd7 and reads fd8. Both retain fd9."""
    try:
        parent = _Parent()
        serving = dict(images=images.copy(), serving_release=serving_release, serving_commit=serving_commit)
        plan = native_private_operator.prepare(**serving, directory=directory, indexes=indexes,
                                               image=image, backup_host=backup_host, maximum_bytes=maximum_bytes)
        if transfer:
            from native_ingress_install import observer_addresses
            addresses = observer_addresses()
            require(addresses[1] == backup_host)
        parent.send(b'READY\n')
        if inspect_only:
            require(parent.receive(6, 10) == b'CLOSE\n')
            parent.send(b'CLOSED\n')
            return
        frame = parent.receive(261, 600)
        capture = re.fullmatch(rb'CAPTURE ([a-zA-Z0-9_-]{1,50}) ([a-zA-Z0-9_-]{1,160}) ([a-f0-9]{40})\n', frame)
        require(capture)
        bridge = native_owner_bridge.capture(*(part.decode('ascii') for part in capture.groups()), **serving)
        # Parent checks use a separate, unguarded host to avoid recursion.
        bridge.host.guard_parent(parent.check)
        plan.bind(bridge)
        parent.send(b'BOUND\n')
        if transfer:
            frame = re.fullmatch(rb'TRANSFER ([a-f0-9]{64})\n', parent.receive(74, 7200))
            require(frame)
            returned = _finish_transfer(parent, plan, bridge, frame[1].decode('ascii'), addresses)
            # Context exit must have stopped the destination, verified the
            # original holder and archived the journal before notifying sh.
            if returned is True:
                parent.send(b'RESTORED\n')
            return
        validate = re.fullmatch(rb'VALIDATE ([a-f0-9]{64})\n', parent.receive(74, 7200))
        require(validate)
        plan.validate_private(bridge, validate[1].decode('ascii'))
        parent.send(b'PRIVATE_RESET_MAINTENANCE_HELD\n')
    except Exception as error:
        import traceback
        locations = [(Path(f.filename).name, f.lineno) for f in traceback.extract_tb(error.__traceback__)]
        print('NATIVE_SESSION_BLOCKED', type(error).__name__, locations, file=sys.stderr)
        raise RuntimeError('private session blocked') from None


def _runtime_directories():
    import grp
    import subprocess
    from native_provision import _write
    import native_postgres as pg

    rules = Path('/etc/tmpfiles.d/sabalan-ingress.conf')
    content = b'd /run/sabalan-ingress 0750 root www-data -\nd /run/sabalan-policy 0750 root www-data -\n'
    _write(rules, content, 0o644)
    subprocess.run(['/usr/bin/systemd-tmpfiles', '--create', rules], check=True,
                   timeout=5, capture_output=True, env=pg.ENV)
    for name in ('sabalan-ingress', 'sabalan-policy'):
        path = Path('/run') / name
        pg.owned(path, stat.S_ISDIR, 0o750, 0, grp.getgrnam('www-data').gr_gid)
        require(not any(path.iterdir()))


def _check_apps(bridge, identity):
    from native_source_fence import recovery, owner, DIRECTORY
    from native_source import _docker
    import native_postgres_transport as transport
    import native_postgres as pg

    ids = _docker('ps', '--no-trunc', '-q').decode().split()
    ids = [cid for cid in ids if cid != bridge.containers['postgres'][0]]
    require(len(ids) == 3)
    fleet = json.loads(_docker('inspect', '--type=container', *ids))
    roles = recovery.identities(fleet, False, native=True)
    require(all(row['image'] == bridge.containers[name][1] for name, row in roles.items()))
    items = {v['Config']['Labels']['com.docker.compose.service']: v for v in fleet}
    recovery.verify_native_mounts(items)
    root = bridge.host.path.parent.parent
    graph = transport.render_graph(root / 'deploy/.env.prod', identity, root)
    backend = items['backend']
    transport.verify_original_roles(identity, graph, bridge._operation, running=backend)
    require(backend['HostConfig']['GroupAdd'] == [str(identity['socketGid'])])
    for key, value in [('APP_COMMIT', bridge._commit), ('DEPLOYMENT_RELEASE_ID', bridge._release)]:
        require([e for e in backend['Config']['Env'] if e.startswith(key + '=')] == [key + '=' + value])
    claim, raw = owner.read_state(DIRECTORY / 'deployment-runtime-native.json')
    owner.verify_standalone(claim, host=pg.SOCKET)
    require(owner.encode(claim) == raw and claim['clusterIdentifier'] == identity['systemIdentifier']
            and claim['initialDatabase']['oid'] == identity['databaseOid'])
    recovery.verify_fd9(DIRECTORY, backend['State']['Pid'], claim)
    recovery.verify_guardian(backend['State']['Pid'], claim)
    require(pg.verify() == identity)
    return roles


def _check_gates(bridge, target, phase):
    from native_source_fence import recovery, DIRECTORY
    import native_postgres as pg
    import subprocess

    require(phase in ('GATES_PASSED', 'TRAFFIC_OPENED'))
    lease = target.renew
    pin = bridge.pin
    owner = lease._sql.holder(pin, target.owner[1])
    sql = f"""SELECT "reportJson"::text FROM public.deployment_operations
               WHERE id='{bridge._operation}' AND "activeKey"='production' AND "completedAt" IS NULL
                 AND phase='{phase}' AND "releaseId"='{bridge._release}' AND "targetCommit"='{bridge._commit}'
                 AND sha256(convert_to("leaseToken",'UTF8'))=decode('{lease._sql._digest}','hex')
                 AND "leaseExpiresAt" > clock_timestamp() AT TIME ZONE 'UTC' + interval '20 seconds'
                 AND ({owner});"""
    row = subprocess.run([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET, '-p', '5432',
                          '-U', pin['operator'], '-d',
                          f"dbname={pin['database']} require_auth=scram-sha-256 passfile={pg.BASE}/pgpass"],
                         input=sql.encode('ascii'), capture_output=True, timeout=8, env=pg.ENV)
    require(row.returncode == 0 and 0 < len(row.stdout) <= 8388608)
    report = json.loads(row.stdout)
    file = bridge.host.path.parent.parent / 'reports/deploy' / (bridge._operation + '.json')
    raw = file.read_bytes()
    require(raw == (DIRECTORY / 'deployment-report.json').read_bytes() and report == json.loads(raw))
    gates = report['gates']
    require(report['format'] == 'sabalan-deployment-report' and report['version'] == 2
            and report['mode'] == 'RELEASE' and report['deploymentId'] == bridge._operation
            and report['releaseId'] == bridge._release and report['targetCommit'] == bridge._commit
            and report['applicationTopology'] == 'erp-only' and len(gates) == len(recovery.REQUIRED_GATES)
            and all(g['passed'] is True for g in gates)
            and {g['name'] for g in gates} == recovery.REQUIRED_GATES)
    require(lease._advisory.check() == target.owner[1])
    return hashlib.sha256(raw).hexdigest()


def _handback(bridge, target, journal, identity, isolated, control, restore, *, before_control=False):
    """Only before an admission intent and after a protected drain."""
    import subprocess
    from native_source_fence import runtime_lock, DIRECTORY, owner, _docker, _control
    import native_postgres as pg

    require(not os.path.lexists('/run/sabalan-policy/admitted'))
    require(_docker('ps', '--no-trunc', '-q').decode().split() == [bridge.containers['postgres'][0]])
    with target.lock, runtime_lock() as lock:
        target.check()
        _control(lock)
        owner.assert_closed(DIRECTORY)
        marker, _ = owner.read_state(DIRECTORY / 'deployment-maintenance.json')
        require(marker['deploymentId'] == bridge._operation and marker['releaseId'] == bridge._release
                and pg.verify() == identity and isolated() == control)
        pin = bridge.pin
        phase = 'REMOTE_CHECKPOINT_VERIFIED' if before_control else 'ROLLBACK_STARTED'
        sql = f"""SELECT ({target.renew._sql.holder(pin, target.owner[1])})
            AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
            AND NOT EXISTS (SELECT FROM pg_stat_activity
                WHERE pid NOT IN (pg_backend_pid(), {target.owner[1][0]})
                  AND backend_type IN ('client backend','logical replication worker','parallel worker','walsender'))
            AND EXISTS (SELECT FROM public.deployment_operations WHERE id='{bridge._operation}'
                AND phase='{phase}' AND "activeKey"='production' AND "completedAt" IS NULL
                AND sha256(convert_to("leaseToken",'UTF8'))=decode('{target.renew._sql._digest}','hex')
                AND "leaseExpiresAt" > clock_timestamp() AT TIME ZONE 'UTC' + interval '20 seconds');"""
        result = subprocess.run([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET, '-p', '5432',
                                 '-U', pin['operator'], '-d',
                                 f"dbname={pin['database']} require_auth=scram-sha-256 passfile={pg.BASE}/pgpass"],
                                input=sql.encode('ascii'), capture_output=True, timeout=8, env=pg.ENV)
        require(result.returncode == 0 and result.stdout == b't\n')
        journal.record('RETURN_TO_SOURCE_INTENT', sha256=control)
        target.check()
        target.transferred = True
        target.stop.set()

    def after_advisory():
        from native_private_start import _inactive
        from native_source_fence import probe
        with runtime_lock() as lock:
            _control(lock)
            owner.assert_closed(DIRECTORY)
            require(isolated() == control and pg.verify() == identity)
            probe()
            subprocess.run(['/usr/bin/systemctl', 'disable', '--now', pg.UNIT], env=pg.ENV,
                           timeout=20, check=True, capture_output=True)
            _inactive()
            raw = (pg.DATA / 'global/pg_control').read_bytes()
            require(len(raw) == 8192 and int.from_bytes(raw[:8], 'little') == int(pin['systemIdentifier'])
                    and int.from_bytes(raw[8:12], 'little') == 1300
                    and int.from_bytes(raw[16:20], 'little') == 1
                    and not os.path.lexists(pg.DATA / 'postmaster.pid'))
            probe()
            require(isolated() == control)
            restore()
            journal.record('RETURNED_BEFORE_CONTROL' if before_control else 'RETURNED_FOR_PROTECTED_ROLLBACK',
                           sha256=control)
            journal.complete = True

    return after_advisory


def _finish_transfer(parent, plan, bridge, token, addresses):
    import asyncio
    import subprocess
    import time
    from native_source_fence import recovery, DIRECTORY
    from native_ingress_install import prepare_admission
    from native_boundary import _external, _leaf_digest
    import native_postgres as pg

    with plan.hold_destination(bridge, token) as (verify, target, switch, transfer):
        # switch begins with the live comparison under both holders.
        switch(True)
        with target.lock:
            identity = pg.verify()
        try:
            _runtime_directories()
            parent.send(b'PRIVATE\n')
            require(parent.receive(7, 15) == b'COMMIT\n')
        except Exception:
            # A proven private inverse is only valid before source retirement.
            switch(False)
            raise
        deadline = time.monotonic() + 900
        journal, clean_stop, control, captured, retire, restore, acknowledged = transfer(addresses)
        if not acknowledged:
            journal.handback = _handback(bridge, target, journal, identity, clean_stop, control,
                                         restore, before_control=True)
            return True
        target.check()
        subprocess.run(['/usr/bin/systemctl', 'enable', pg.UNIT], env=pg.ENV, check=True,
                       capture_output=True, timeout=8)
        pg.verify_units()
        require(subprocess.check_output(['/usr/bin/systemctl', 'is-enabled', pg.UNIT],
                                        timeout=5, env=pg.ENV) == b'enabled\n')
        target.check()
        parent.send(f"CONTROL {identity['socketGid']}\n".encode('ascii'))
        frame = parent.receive(9, 900)
        if frame == b'ROLLBACK\n':
            journal.handback = _handback(bridge, target, journal, identity, clean_stop, control, restore)
            return
        require(frame == b'GATES\n')
        target.check()
        try:
            apps = _check_apps(bridge, identity)
            with target.lock:
                target.check()
                gates = _check_gates(bridge, target, 'GATES_PASSED')
            # Prove both private vhosts under the application maintenance
            # marker while the isolated source can still be handed back.
            for domain, health in [('sabalanerp.com', b'200'), ('inquiry.sabalanerp.com', b'410')]:
                for path, code in [('/healthz', health), ('/', b'503'), ('/api/ready', b'503')]:
                    require(subprocess.check_output(
                        ['/usr/bin/curl', '-q', '--noproxy', '*', '-sS', '--max-time', '5',
                         '--unix-socket', recovery.EDGE_SOCKET + '/upstream.sock',
                         '-o', '/dev/null', '-w', '%{http_code}', 'https://' + domain + path],
                        env=pg.ENV, timeout=6) == code)
        except Exception:
            # Only the original shell may drain and advance to ROLLBACK_STARTED.
            target.check()
            require(clean_stop() == control and time.monotonic() < deadline
                    and not os.path.lexists('/run/sabalan-policy/admitted'))
            parent.send(b'RETURNABLE\n')
            require(parent.receive(9, max(0, deadline - time.monotonic())) == b'ROLLBACK\n')
            journal.handback = _handback(bridge, target, journal, identity, clean_stop, control, restore)
            return
        target.check()
        require(time.monotonic() < deadline)
        journal.record('APPLICATION_VERIFIED', sha256=gates, fleet=apps)
        enrollment = prepare_admission(target, journal, captured, clean_stop, control, gates)
        address, observer = addresses
        digest = _leaf_digest()

        def public_health():
            require(asyncio.run(_external(observer, 'readiness')) == {'readiness': [
                ['sabalanerp.com', address, 301, 200, digest],
                ['inquiry.sabalanerp.com', address, 301, 410, digest]]})

        public_health()
        require(_check_apps(bridge, identity) == apps)
        with target.lock:
            target.check()
            require(time.monotonic() < deadline)
            # The application marker is still mandatory on both origins.
            # Keep the read-only, disconnected source and its live holder until
            # the real nginx workers and independent observer have responded.
            require(_check_gates(bridge, target, 'GATES_PASSED') == gates)
            retire()
            target.check()
            require(time.monotonic() < deadline)
            journal.record('OPEN_INTENT', sha256=gates)
            parent.send(b'HELD\n')
            require(parent.receive(5, 20) == b'OPEN\n')
            require(_check_gates(bridge, target, 'TRAFFIC_OPENED') == gates
                    and target.fence[0]() == gates and time.monotonic() < deadline)
            # The protected controller now owns terminal heartbeat and finish.
            # Keep the original advisory process until its terminal row is observed.
            parent.send(b'ADMIT\n')
            require(parent.receive(5, 120) == b'DONE\n')
            require(target.renew._advisory.check() == target.owner[1]
                    and clean_stop() == control and not os.path.lexists(DIRECTORY / 'deployment-maintenance.json'))
            require(_check_apps(bridge, identity) == apps)
            require(recovery.owner.encode(recovery.ingress_evidence(enrollment)) == enrollment)
            recovery.probe_ingress(False)
            public_health()
            _terminal(bridge, target)
            target.transferred = True
            target.stop.set()
            journal.record('TRANSFER_COMPLETED', sha256=gates)
            journal.complete = True
    parent.send(b'COMPLETE\n')


def _terminal(bridge, target):
    import subprocess
    import native_postgres as pg
    pin = bridge.pin
    sql = f"""SELECT phase='COMPLETED' AND "completedAt" IS NOT NULL AND "activeKey" IS NULL
          AND "releaseId"='{bridge._release}' AND "targetCommit"='{bridge._commit}'
          AND NOT EXISTS (SELECT FROM public.deployment_operations WHERE "activeKey" IS NOT NULL)
          AND ({target.renew._sql.holder(pin, target.owner[1])})
          FROM public.deployment_operations WHERE id='{bridge._operation}';"""
    result = subprocess.run([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET, '-p', '5432',
                             '-U', pin['operator'], '-d',
                             f"dbname={pin['database']} require_auth=scram-sha-256 passfile={pg.BASE}/pgpass"],
                            input=sql.encode('ascii'), capture_output=True, timeout=8, env=pg.ENV)
    require(result.returncode == 0 and result.stdout == b't\n')
    require(target.renew._advisory.check() == target.owner[1])


def _launch(args):
    import fcntl
    # Copy away from all destination slots before mapping either pipe.
    require(os.geteuid() == 0 and ((args[0] == '--native-preflight' and len(args) == 7)
            or (args[0] == '--native-transfer' and len(args) == 11 and args[7] == '--maintenance-images')))
    request, reply = os.pipe(), os.pipe()
    copies = [fcntl.fcntl(fd, fcntl.F_DUPFD_CLOEXEC, 10)
              for fd in (request[0], reply[1], request[1], reply[0])]
    for fd, source in enumerate(copies, 5):
        os.dup2(source, fd, inheritable=True)
    os.execv('/bin/sh', ['/bin/sh', str(_SCRIPT), '--native-piped', *args])


def _armed_release(receipt, sha):
    import native_postgres as pg
    state = Path('/opt/sabalanerp/.deploy-state')
    path = Path(receipt)
    require(path.parent == state and re.fullmatch(r'runtime-[a-f0-9]{64}\.json', path.name))
    pg.owned(path, stat.S_ISREG, 0o600)
    raw = path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == sha)
    return json.loads(raw)


def _preflight_proof(receipt, sha, session_path, operation, release, commit):
    # This observation is only for a reaped child before BOUND. It cannot
    # grant authority to transfer, acquire, open traffic or clear maintenance.
    from datetime import datetime
    from native_source_fence import DIRECTORY, owner, recovery
    from native_source import _direct

    journal = json.load(sys.stdin)
    entry, = journal['entries']
    require(journal['ok'] is True and entry['event'] == 'deployment-prepared'
            and entry['deploymentId'] == operation and entry['phase'] == 'PREFLIGHT')
    session = json.loads(Path(session_path).read_bytes())
    require(session['deploymentId'] == operation and session['releaseId'] == release
            and session['targetCommit'] == commit and session['phase'] == 'PREFLIGHT'
            and session['bootstrap'] is False and 'purpose' not in session)
    arm = _armed_release(receipt, sha)
    require(not os.path.lexists(Path(receipt).parent / 'erp-blue-green/ingress-transition.json'))
    serving = arm['release']
    images = {name: item['image'] for name, item in arm['fleet'].items()}
    bridge = native_owner_bridge.capture(operation, release, commit, images=images,
        serving_release=serving['release'], serving_commit=serving['commit'])
    require(bridge.pin['systemIdentifier'] == serving['system'] and bridge.pin['databaseOid'] == serving['oid'])
    prepared = datetime.fromisoformat(entry['at'].replace('Z', '+00:00'))
    for name, item in arm['fleet'].items():
        require(bridge.containers[name][0] == item['container']
                and datetime.fromisoformat(bridge._snapshot[1][name].replace('Z', '+00:00')) < prepared)
    require(_direct(bridge.containers['postgres'][0], bridge.pin, f'''
        SELECT NOT EXISTS (SELECT FROM public.deployment_operations
                            WHERE "activeKey" IS NOT NULL OR id = '{operation}');
    ''') == b't\n')
    names = set(os.listdir(DIRECTORY))
    recovery.require_normal(names - {'inquiry-stopped'}, owner.read_state(DIRECTORY / 'state.json')[0])
    require('runtime-recovery-closed.json' not in names)
    for name, fmt in [('deployment-bootstrap-native.json', 'sabalan-bootstrap-native/v1'),
                      ('deployment-file-adoption-native.json', 'sabalan-protected-file-adoption-native/v1')]:
        boundary, _ = owner.read_state(DIRECTORY / name)
        if boundary is not None or name in names:
            require(isinstance(boundary, dict) and boundary.get('format') == fmt
                    and boundary.get('phase') == 'QUIESCENT' and boundary.get('nativeReaped') is True
                    and boundary.get('databaseQuiet') is True)
    claim, raw = owner.read_state(DIRECTORY / 'deployment-runtime-native.json')
    owner.verify_standalone(claim)
    require(hashlib.sha256(raw).hexdigest() == arm['activeSha256'])
    bridge.host.check()


def _inputs(receipt, sha, packages, indexes, image, limit):
    import native_host_chain
    from native_postgres_transport import pinned_overlays
    pinned_overlays(_SCRIPT.parents[2])
    import native_postgres as pg

    arm = _armed_release(receipt, sha)
    state = Path(receipt).parent
    images = {k: arm['fleet'][k]['image'] for k in ('backend', 'frontend', 'nginx', 'postgres')}
    host, = (line.split('=', 1)[1] for line in (state.parent / 'deploy/.env.prod').read_text().splitlines()
             if line.startswith('DEPLOYMENT_BACKUP_HOST='))
    native_host_chain.verify(Path(packages), Path(indexes))
    with Path(image).open('rb') as stream:
        require(hashlib.file_digest(stream, 'sha256').hexdigest() == pg.IMAGE_SHA)
    return dict(images=images, serving_release=arm['release']['release'],
                serving_commit=arm['release']['commit'], directory=packages, indexes=indexes,
                image=image, backup_host=host, maximum_bytes=int(limit))


def _backup_lock(action, operation, process):
    """Keep the original host and PostgreSQL lock owners bound across backup children."""
    import subprocess
    import native_postgres as pg
    from native_lease import holder_sql
    from native_provision import _write
    require(re.fullmatch(r'deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}-backup', operation))
    host = native_advisory.InheritedHost()
    receipt = host.path.parent / ('backup-advisory-' + operation + '.json')
    pid = int(process)
    require(pid > 1)
    if action == 'hold-backup':
        require(os.getppid() == pid)
        parent = os.pidfd_open(pid)
        try:
            require(os.getppid() == pid)
            with native_advisory.NativeAdvisory(host, operation) as guard:
                session = guard.check()
                require(os.getppid() == pid)
                proof = dict(holder=os.getpid(), session=session)
                _write(receipt, json.dumps(proof).encode(), 0o400)
                while not select.select([parent], [], [], 5)[0]:
                    require(os.getppid() == pid and guard.check() == session)
        finally:
            os.close(parent)
        return
    require(action in ('check-backup', 'check-backup-start', 'check-backup-drain', 'check-backup-quiet'))
    pg.owned(receipt, stat.S_ISREG, 0o400)
    proof = json.loads(receipt.read_bytes())
    require(proof['holder'] == pid)
    pin, uid, gid = pg.preflight()
    server = pg.process(uid, gid)
    condition = holder_sql(operation, pin, proof['session'])
    if action != 'check-backup':
        phase = 'REMOTE_CHECKPOINT_VERIFIED' if action == 'check-backup-start' else 'TRAFFIC_BLOCKED'
        from native_postgres_transport import pinned_overlays
        from native_source_fence import probe
        pinned_overlays()
        probe()
        session = json.load(sys.stdin)
        release = operation.removeprefix('deploy-')
        require(session['deploymentId'] == operation and session['releaseId'] == release
                and session['phase'] == phase
                and re.fullmatch('[a-f0-9]{64}', session['leaseToken']))
        digest = hashlib.sha256(session['leaseToken'].encode('ascii')).hexdigest()
        condition += f""" AND EXISTS (SELECT FROM public.deployment_operations
            WHERE id='{operation}' AND "releaseId"='{release}' AND phase='{phase}'
              AND "activeKey"='production' AND "completedAt" IS NULL
              AND sha256(convert_to("leaseToken",'UTF8'))=decode('{digest}','hex')
              AND "leaseExpiresAt" > clock_timestamp() AT TIME ZONE 'UTC' + interval '30 seconds')"""
        if action == 'check-backup-start':
            condition += f""" AND EXISTS (SELECT FROM public.deployment_operations
                WHERE id='{operation}' AND "checkpointJson"->>'deploymentId'=id
                  AND "checkpointJson"->>'releaseId'="releaseId"
                  AND "checkpointJson"->>'targetCommit'="targetCommit"
                  AND "checkpointJson" @> '{{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}}'::jsonb)"""
    if action == 'check-backup-quiet':
        # Unix socket clients have no IP. Exclude only this probe and the
        # exact advisory holder, and reject other writers or prepared work.
        condition += f""" AND NOT EXISTS (SELECT FROM pg_prepared_xacts)
            AND NOT EXISTS (SELECT FROM pg_stat_activity
                WHERE pid NOT IN (pg_backend_pid(), {proof['session'][0]})
                  AND backend_type IN ('client backend','logical replication worker','parallel worker','walsender'))
            AND (SELECT 100.0 * count(*) / current_setting('max_connections')::int
                 FROM pg_stat_activity) < 85"""
    sql = 'BEGIN READ ONLY; SELECT (' + condition + '); ROLLBACK;'

    result = subprocess.run([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET, '-p', '5432',
                             '-U', pin['operator'], '-d',
                             f"dbname={pin['database']} require_auth=scram-sha-256 passfile={pg.BASE}/pgpass"],
                            input=sql.encode('ascii'), capture_output=True, timeout=8, env=pg.ENV)
    require(result.returncode == 0 and result.stdout == b't\n' and pg.process(uid, gid) == server)
    os.kill(pid, 0)
    host.check()


def _backup_runtime():
    """Only a live, armed host enrollment may select the backup transport."""
    from native_source_fence import recovery, owner
    from native_postgres_transport import pinned_overlays
    host = native_advisory.InheritedHost()
    state = host.path.parent
    recovery.units(True)
    pinned_overlays()
    pin, directory, pid = recovery.observe(False)
    require('native' in pin['release'])
    armed = state / ('runtime-' + pin['activeSha256'] + '.json')
    require(recovery.readiness(pin, owner.read_state(armed)[0], os.listdir(directory)) == 'ARMED')
    host.check()
    return host, pin, directory, pid


def _rollback_postgres(release):
    """Retain the verified Docker rollback image, never label the host runtime as an image."""
    import subprocess
    import native_postgres as pg
    from native_source import _docker
    operation = release['operation']
    require(re.fullmatch(r'deploy-[A-Za-z0-9_-]{1,120}', operation)
            and re.fullmatch('[a-f0-9]{40}', release['commit']))
    identity = pg.verify()
    require(identity['systemIdentifier'] == release['system'] and identity['databaseOid'] == release['oid'])
    sql = f"""BEGIN READ ONLY;
        SELECT "checkpointJson"->'rollbackReleaseSet'->>'postgres'
          FROM public.deployment_operations
         WHERE id='{operation}' AND phase='COMPLETED' AND "completedAt" IS NOT NULL AND "activeKey" IS NULL
           AND "targetCommit"='{release['commit']}' AND "checkpointJson"->>'deploymentId'=id
           AND "checkpointJson"->>'releaseId'="releaseId"
           AND "checkpointJson"->>'targetCommit'="targetCommit"
           AND "checkpointJson" @> '{{"localVerified":true,"remoteVerified":true,"restoreVerified":true,"manifestReadable":true}}'::jsonb;
        ROLLBACK;"""
    result = subprocess.run([pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET, '-p', '5432',
                             '-U', identity['operator'], '-d',
                             f"dbname={identity['database']} require_auth=scram-sha-256 passfile={pg.BASE}/pgpass"],
                            input=sql.encode('ascii'), capture_output=True, timeout=8, env=pg.ENV)
    require(result.returncode == 0 and re.fullmatch(rb'sha256:[a-f0-9]{64}\n', result.stdout))
    image = result.stdout.decode('ascii').strip()
    require(_docker('image', 'inspect', '--format', '{{.Id}}', image) == result.stdout
            and pg.verify() == identity)
    return image


def _pin_backup_roles(operation, backend):
    """Carry the serving role identity into a new backup under the deployment lock."""
    import native_postgres_transport as transport
    from native_provision import _write
    from native_source_fence import recovery

    require(re.fullmatch(r'deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}-backup', operation))
    host, pin, directory, pid = _backup_runtime()
    state = host.path.parent
    release = pin['release']
    require(pin['fleet']['backend']['container'] == backend)
    digest = transport.verify_control_graph(release['operation'], json.load(sys.stdin), backend)
    require(re.fullmatch(rb'[a-f0-9]{64}\n', digest))
    require(recovery.observe(False) == (pin, directory, pid))
    host.check()
    _write(state / ('database-roles-' + operation + '.sha256'), digest, 0o400)


def _cheque(args):
    import subprocess
    import native_postgres as pg

    require(len(args) == 4)
    host = native_advisory.InheritedHost()
    expected = _SCRIPT.read_bytes().split(b'cheque_admission_readback="$(cheque_readback_client ', 1)[1]
    sql = expected.split(b"<<'SQL'\n", 1)[1].split(b'\nSQL\n', 1)[0] + b'\n'
    require(sys.stdin.buffer.read(len(sql) + 1) == sql)
    identity = pg.verify()
    command = [pg.PSQL, '-XwqAt', '-v', 'ON_ERROR_STOP=1', '-h', pg.SOCKET, '-p', '5432',
               '-U', identity['operator'], '-d',
               f"dbname={identity['database']} require_auth=scram-sha-256 passfile={pg.BASE}/pgpass"]
    for key, value in zip(['deployment_id', 'release_id', 'build_commit', 'expected'], args, strict=True):
        command.extend(['-v', key + '=' + value])
    result = subprocess.run(command, input=sql, capture_output=True, timeout=12, env=pg.ENV)
    require(result.returncode == 0 and result.stdout == b'READY\n' and pg.verify() == identity)
    host.check()
    print('READY')


if __name__ == '__main__':
    if sys.argv[1] == 'launch':
        _launch(sys.argv[2:])
    if sys.argv[1] in ('hold-backup', 'check-backup', 'check-backup-start', 'check-backup-drain', 'check-backup-quiet'):
        try:
            _backup_lock(*sys.argv[1:])
        except Exception:
            sys.exit('NATIVE_BACKUP_LOCK_UNPROVEN')
        sys.exit(0)
    if sys.argv[1] == 'preflight-proof':
        try:
            _preflight_proof(*sys.argv[2:])
        except Exception:
            sys.exit('NATIVE_PREFLIGHT_CANCELLATION_UNPROVEN')
        sys.exit(0)
    if sys.argv[1:] == ['backup-runtime']:
        try:
            _, pin, _, _ = _backup_runtime()
            gid = pin['release']['native']['postgres']['socketGid']
            require(type(gid) is int and gid > 0)
            print(gid, _rollback_postgres(pin['release']))
        except Exception:
            sys.exit('NATIVE_BACKUP_RUNTIME_UNPROVEN')
        sys.exit(0)
    if sys.argv[1] == 'pin-backup-roles':
        try:
            _pin_backup_roles(*sys.argv[2:])
        except Exception:
            sys.exit('NATIVE_BACKUP_ROLE_IDENTITY_UNPROVEN')
        sys.exit(0)
    if sys.argv[1] == 'cheque':
        _cheque(sys.argv[2:])
        sys.exit(0)
    require(sys.argv[1] in ('--native-preflight', '--native-transfer'))
    _Parent().check()
    run(**_inputs(*sys.argv[2:]), inspect_only=sys.argv[1] == '--native-preflight',
        transfer=sys.argv[1] == '--native-transfer')
