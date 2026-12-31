"""Mandatory native release gates inside the original Maintenance lease."""
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import time

from erp_native_release import observer
from erp_release_operator import ENV_FILE, ROOT, require
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_control import _drained_command
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_checkpoint_owner import _render_checkpoint
from erp_sms_checkpoint_retention import _sms_checkpoint_retention
from erp_sms_lease import _private, _unique
from native_advisory import InheritedHost
from native_source import _docker
import native_postgres as pg
import native_postgres_transport as transport


_NAMES = ('postgres-query-and-isolated-write', 'migration-history', 'shipment-statement-runtime-state',
          'contract-financial-evidence', 'retired-inquiry-archive', 'backend-readiness', 'frontend-health',
          'retired-inquiry-ingress', 'nginx-health', 'contracts-storage', 'hr-storage', 'accounting-storage',
          'dispatch-storage', 'support-storage', 'performance-export-storage', 'uploads-storage',
          'database-file-references', 'checkpoint-manifest', 'database-connection-capacity')


def _run_native_gates(*, lock, session, identity, pin, candidate, deadline, boundary, checkpoint_hash, mode):
    """Run exactly one gate command and retain both private report readers."""
    env = {}
    try:
        unchanged = mode == 'PREVIOUS_UNCHANGED'
        require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                and ((unchanged and session['phase'] == 'TRAFFIC_BLOCKED' and checkpoint_hash is None)
                     or (mode in ('RELEASE', 'ROLLBACK') and session['phase'] == mode + '_STARTED'
                         and re.fullmatch('[a-f0-9]{64}', checkpoint_hash))))
        rollback = mode == 'ROLLBACK'
        if rollback or unchanged:
            require(candidate == pin['fleet']['backend']['container'])
        owner, held = os.getpid(), lock.check()
        host = observer()
        operation = session['deploymentId']
        nginx = pin['fleet']['nginx']['container']
        image = session['rollbackReleaseSet']['nginx']
        require(image == pin['fleet']['nginx']['image'] and re.fullmatch('[a-f0-9]{64}', nginx))
        state = ROOT / '.deploy-state'
        prefix = 'ingress-' + operation + '-' + mode + '-' + nginx
        overlay, hosts = state / (prefix + '.yml'), state / (prefix + '.hosts')
        reports = ROOT / 'reports/deploy'
        target = reports / (operation + ('.rollback.json' if rollback else '.previous.json' if unchanged else '.json'))
        shared = _DIRECTORY / 'deployment-report.json'

        def remaining():
            left = deadline - time.monotonic()
            require(os.getpid() == owner and lock.check() == held and 0 < left <= 900)
            return left

        def ingress():
            result = subprocess.run(['/usr/bin/python3', '-ISB', '-X', 'pycache_prefix=/dev/null', str(Path(__file__).with_name('erp_ingress_gate.py')),
                                     'check', operation, mode, nginx, image], pass_fds=(9,), cwd=ROOT,
                                    env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}, stdin=subprocess.DEVNULL,
                                    capture_output=True, check=True, timeout=min(remaining(), 30))
            require(not result.stderr and 0 < len(result.stdout) < 256)
            pins = []
            for path in (overlay, hosts):
                host.trusted(path)
                pg.owned(path, stat.S_ISREG, 0o400)
                info = path.lstat()
                require(info.st_nlink == 1)
                pins.append((info.st_dev, info.st_ino, info.st_ctime_ns, info.st_size))
            return result.stdout, pins

        boundary()
        receipt = {} if unchanged else _sms_checkpoint_retention(lock=lock, session=session, stage='AFTER_CHECKPOINT')
        graph = transport.render_graph(ENV_FILE, identity, ROOT)
        require(transport.verify_control_graph(operation, graph, candidate)
                == transport.verify_original_roles(identity, graph, pin['release']['operation']))
        control, = json.loads(_docker('image', 'inspect', session['controlImage']))
        args, env = _drained_command(session=session, identity=identity, graph=graph, image_inspect=control,
            action='previous-gates' if unchanged else 'rollback-gates' if rollback else 'release-gates',
            after_retention=not unchanged, retention_sha256=receipt.get('DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256'))
        require(all(env[key] == value for key, value in receipt.items())
                and env['DEPLOYMENT_GATE_MODE'] == mode
                and env['DEPLOYMENT_ALLOW_MISSING_PERFORMANCE_EXPORT_TABLE'] == 'false'
                and args[-2:] == ['node', 'dist/scripts/deployment-gates.js'])
        expected = _render_checkpoint(args, env, graph, identity)
        original = ingress()
        # As in deploy.sh, share only the verified private ingress namespace.
        at = args.index('--profile')
        args[at:at] = ['-f', str(overlay)]
        at = args.index('--no-deps') + 1
        args[at:at] = ['--volume', str(hosts) + ':/etc/hosts:ro']
        rendered = subprocess.run(args[:args.index('run')] + ['config', '--format', 'json'],
                                  stdin=subprocess.DEVNULL, capture_output=True, env=env, cwd=ROOT,
                                  check=True, timeout=min(30, remaining()))
        actual = json.loads(rendered.stdout, object_pairs_hook=_unique)
        service = expected['services']['deployment']
        service.pop('networks', None)
        service['network_mode'] = 'container:' + nginx
        require(_same_json(expected, actual))
        host.trusted(reports, True)
        if os.path.lexists(shared):
            _private(host, shared, 0o600, 4 * 1024**2)
        boundary()
        require(ingress() == original and not os.path.lexists(target))
        started = time.time_ns()
        # The temporary deployment container and its own database connections
        # must have exited before the strict six-service census is resumed.
        subprocess.run(args, cwd=ROOT, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, timeout=remaining(), check=True)
        require(ingress() == original)
        boundary()

        def read():
            report, stamp = _private(host, target, 0o600, 4 * 1024**2)
            copy, second = _private(host, shared, 0o600, 4 * 1024**2)
            require(stamp[1] == second[1] and _same_json(report, copy)
                    and started <= stamp[0][4] <= time.time_ns() and started <= second[0][4] <= time.time_ns()
                    and report['format'] == 'sabalan-deployment-report' and report['version'] == 2
                    and report['mode'] == mode and report['applicationTopology'] == 'erp-only'
                    and all(report[key] == session[key] for key in ('deploymentId', 'releaseId', 'targetCommit')))
            gates = report['gates']
            # deployment-gates.js skips the three release-only migration checks during rollback.
            expected_names = _NAMES[:1] + _NAMES[4:] if rollback else _NAMES
            if unchanged:
                expected_names = _NAMES[:1] + _NAMES[4:-2] + _NAMES[-1:]
            require(tuple(row['name'] for row in gates) == expected_names
                    and all(row['passed'] is True and 'error' not in row for row in gates))
            if unchanged:
                return (stamp, second), report
            checkpoint = gates[-2]['details']
            require(checkpoint['checksum'] == checkpoint_hash and checkpoint['releaseId'] == session['releaseId']
                    and checkpoint['remoteReadBack'] is True)
            return (stamp, second), report

        pins, report = read()

        def verify(current):
            require(ingress() == original and remaining() > 0
                    and (unchanged or _sms_checkpoint_retention(lock=lock, session=current, stage='AFTER_CHECKPOINT') == receipt))
            latest, document = read()
            require(latest == pins and _same_json(document, report) and remaining() > 0)
            return document

        if rollback or unchanged:
            # Never retain the rendered environment or expose a transition to the rollback reader.
            _verify_started(candidate, session, remaining)
            boundary()

            def retained_reports():
                # No active marker or session after finish. Keep the two original
                # inode and content pins under the same process, lock and clock.
                remaining()
                latest, document = read()
                require(latest == pins and _same_json(document, report) and remaining() > 0)

            return (lambda: verify(session)), retained_reports
        return pins, report, receipt, read, verify, remaining, graph, control
    finally:
        env.clear()


def _run_release_gates(*, lock, session, identity, pin, candidate, deadline, boundary, checkpoint_hash, live_pair, guard, admission, maintenance, plan_raw):
    """Run mandatory gates, then advance only to GATES_PASSED with ingress closed."""
    try:
        operation = session['deploymentId']
        pins, report, receipt, read, verify, remaining, graph, control = _run_native_gates(
            lock=lock, session=session, identity=identity, pin=pin, candidate=candidate,
            deadline=deadline, boundary=boundary, checkpoint_hash=checkpoint_hash, mode='RELEASE')
        frozen = live_pair(report)
        require(type(frozen) is dict and set(frozen) == {'checkpoint', 'started', 'paper', 'receipt', 'digest', 'size'})
        require(_sms_checkpoint_retention(lock=lock, session=session, stage='AFTER_CHECKPOINT') == receipt)
        # advance() takes a full live cut after rendering, before its command.
        latest, document = read()
        require(latest == pins and _same_json(document, report) and remaining() > 0)
        from erp_sms_gates_journal import _gates_journal, _traffic_journal
        transition, renewal = _gates_journal(lock=lock, session=session, guard=guard, deadline=deadline)
        def advance(current, action, observe):
            require(_sms_checkpoint_retention(lock=lock, session=current, stage='AFTER_CHECKPOINT') == receipt)
            args, command_env = _drained_command(session=current, identity=identity, graph=graph,
                image_inspect=control, action=action, after_retention=True,
                retention_sha256=receipt['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256'])
            try:
                require(all(command_env[key] == value for key, value in receipt.items()))
                _render_checkpoint(args, command_env, graph, identity)
                require(transport.verify_control_graph(operation, graph, candidate)
                        == transport.verify_original_roles(identity, graph, pin['release']['operation']))
                if action == 'finish-gates':
                    _verify_started(candidate, session, remaining)
                boundary(current)
                require(read()[0] == pins)
                # Control prints the lease. Never copy its output into logs.
                subprocess.run(args, cwd=ROOT, env=command_env, stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                               timeout=min(remaining(), 90), check=True)
            finally:
                command_env.clear()
            cut = observe()
            require(live_pair(phase_cut=cut) is None and read()[0] == pins)
            return cut

        def check_gate_files():
            latest, document = read()
            require(latest == pins and _same_json(document, report) and remaining() > 0)

        live_pair.retain_gate_files(check_gate_files)
        current = advance(session, 'finish-gates', transition)[0]
        current = advance(current, 'heartbeat', renewal)[0]
        require(admission() is None)
        boundary(current)
        require(read()[0] == pins and remaining() > 0)
        # Keep the original file identities and SQL observation alive across
        # the potentially slow independent encrypted checkpoint comparison.
        from erp_sms_checkpoint_owner import _configuration_cut
        live_pair.begin_enrollment_check()
        _configuration_cut(lock=lock, session=current, plan_raw=plan_raw, maintenance=maintenance,
                           mode='protected', action='verify-enrollment', release_deadline=deadline)
        verify(current)
        # A phase transition and a maintenance marker change are distinct.
        # Both observations still require closed public ingress. No command
        # to release traffic can be inferred from a journal entry.
        transition_read, heartbeat_read = _traffic_journal(
            lock=lock, session=current, guard=guard, deadline=deadline)
        boundary(current)
        require(remaining() > 0)
        consumed = False

        def advance_traffic():
            # A separate, one-use continuation. Keep the public maintenance
            # responses and marker through both commands and every readback.
            nonlocal consumed
            try:
                require(not consumed)
                consumed = True
                # advance checks the whole fleet before each write and the
                # paired SQL cut immediately after. The publisher takes the
                # next full cut before touching the maintenance marker.
                verify(current)
                opened = advance(current, 'begin-traffic', transition_read)[0]
                cut = advance(opened, 'heartbeat', heartbeat_read)
                verify(cut[0])
                boundary(cut[0])
                require(remaining() > 0)
                return cut
            except Exception:
                raise RuntimeError('ERP_SMS_TRAFFIC_OBSERVATION_HOLD') from None

        return current, pins, frozen, receipt.copy(), advance_traffic
    except Exception:
        raise RuntimeError('ERP_SMS_RELEASE_GATES_HOLD') from None


def _verify_started(candidate, session, remaining):
    """Feed the existing cheque verifier only the identity fields it consumes."""
    projection = """[{{json .Id}},{{json .Image}},{{json .State.Running}},
{{json (index .Config.Labels "com.docker.compose.project")}},
{{json (index .Config.Labels "com.docker.compose.service")}}
{{range .Config.Env}}{{$k := index (split . "=") 0}}
{{if or (eq $k "APP_COMMIT") (eq $k "DEPLOYMENT_RELEASE_ID")}},{{json .}}{{end}}{{end}}]""".replace('\n', '')
    raw = _docker('inspect', '--type=container', '--format', projection, candidate)
    require(0 < len(raw) <= 1024)
    cid, image, running, project, role, *entries = json.loads(raw)
    require(cid == candidate and running is True and len(entries) == 2)
    labels = {'com.docker.compose.project': project, 'com.docker.compose.service': role}
    row = dict(Image=image, State=dict(Running=running), Config=dict(Labels=labels, Env=entries))
    script = Path(__file__).with_name('customer-cheque-release.mjs')
    rollback = session['phase'] in ('ROLLBACK_STARTED', 'TRAFFIC_BLOCKED')
    if rollback:
        args = ['verify-retained', ROOT / 'reports/deploy/active-deployment-session.json', session['deploymentId']]
    else:
        args = ['verify-started', session['controlImage'], session['targetCommit'], session['releaseId']]
    result = subprocess.run(['/usr/bin/node', script, *args], cwd=ROOT,
                            env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}, timeout=min(remaining(), 30),
                            input=json.dumps([row]).encode(), capture_output=True, check=True)
    require(not result.stdout and not result.stderr)

    if rollback:
        commit = session['rollbackPerformanceEnvironment']['PERFORMANCE_RELEASE_COMMIT']
        require(re.fullmatch('[a-f0-9]{40}', commit))
        embedded = _docker('exec', candidate, 'cat', '/app/.allocation-build-commit')
        require(embedded in (commit.encode('ascii'), commit.encode('ascii') + b'\n') and remaining() > 0)
