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


def _run_release_gates(*, lock, session, identity, pin, candidate, deadline, boundary, checkpoint_hash, live_pair, guard, admission, maintenance, plan_raw):
    """Run mandatory gates, then advance only to GATES_PASSED with ingress closed."""
    env = {}
    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                and session['phase'] == 'RELEASE_STARTED' and re.fullmatch('[a-f0-9]{64}', checkpoint_hash))
        owner, held = os.getpid(), lock.check()
        host = observer()
        operation = session['deploymentId']
        nginx = pin['fleet']['nginx']['container']
        image = session['rollbackReleaseSet']['nginx']
        require(image == pin['fleet']['nginx']['image'] and re.fullmatch('[a-f0-9]{64}', nginx))
        state = ROOT / '.deploy-state'
        prefix = 'ingress-' + operation + '-RELEASE-' + nginx
        overlay, hosts = state / (prefix + '.yml'), state / (prefix + '.hosts')
        reports = ROOT / 'reports/deploy'
        target = reports / (operation + '.json')
        shared = _DIRECTORY / 'deployment-report.json'

        def remaining():
            left = deadline - time.monotonic()
            require(os.getpid() == owner and lock.check() == held and 0 < left <= 900)
            return left

        def ingress():
            result = subprocess.run(['/usr/bin/python3', '-ISB', '-X', 'pycache_prefix=/dev/null', str(Path(__file__).with_name('erp_ingress_gate.py')),
                                     'check', operation, 'RELEASE', nginx, image], pass_fds=(9,), cwd=ROOT,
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
        receipt = _sms_checkpoint_retention(lock=lock, session=session, stage='AFTER_CHECKPOINT')
        graph = transport.render_graph(ENV_FILE, identity, ROOT)
        require(transport.verify_control_graph(operation, graph, candidate)
                == transport.verify_original_roles(identity, graph, pin['release']['operation']))
        control, = json.loads(_docker('image', 'inspect', session['controlImage']))
        args, env = _drained_command(session=session, identity=identity, graph=graph, image_inspect=control,
            action='release-gates', after_retention=True,
            retention_sha256=receipt['DEPLOYMENT_REMOTE_RETENTION_RECEIPT_SHA256'])
        require(all(env[key] == value for key, value in receipt.items()))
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
                    and report['mode'] == 'RELEASE' and report['applicationTopology'] == 'erp-only'
                    and all(report[key] == session[key] for key in ('deploymentId', 'releaseId', 'targetCommit')))
            gates = report['gates']
            require(tuple(row['name'] for row in gates) == _NAMES
                    and all(row['passed'] is True and 'error' not in row for row in gates))
            checkpoint = gates[-2]['details']
            require(checkpoint['checksum'] == checkpoint_hash and checkpoint['releaseId'] == session['releaseId']
                    and checkpoint['remoteReadBack'] is True)
            return (stamp, second), report

        pins, report = read()
        frozen = live_pair(report)
        require(type(frozen) is dict and set(frozen) == {'checkpoint', 'started', 'paper', 'receipt', 'digest', 'size'})
        require(_sms_checkpoint_retention(lock=lock, session=session, stage='AFTER_CHECKPOINT') == receipt)
        boundary()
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

        current = advance(session, 'finish-gates', transition)[0]
        current = advance(current, 'heartbeat', renewal)[0]
        require(admission() is None)
        boundary(current)
        require(read()[0] == pins and remaining() > 0)
        # Keep the original file identities and SQL observation alive across
        # the potentially slow independent encrypted checkpoint comparison.
        from erp_sms_checkpoint_owner import _configuration_cut
        _configuration_cut(lock=lock, session=current, plan_raw=plan_raw, maintenance=maintenance,
                           mode='protected', action='verify-enrollment', release_deadline=deadline)
        boundary(current)
        latest, document = read()
        require(latest == pins and _same_json(document, report) and ingress() == original
                and _sms_checkpoint_retention(lock=lock, session=current, stage='AFTER_CHECKPOINT') == receipt)
        boundary(current)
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
                boundary(current)
                require(ingress() == original and read()[0] == pins)
                opened = advance(current, 'begin-traffic', transition_read)[0]
                boundary(opened)
                cut = advance(opened, 'heartbeat', heartbeat_read)
                boundary(cut[0])
                latest, document = read()
                require(latest == pins and _same_json(document, report) and ingress() == original
                        and _sms_checkpoint_retention(lock=lock, session=cut[0], stage='AFTER_CHECKPOINT') == receipt)
                boundary(cut[0])
                require(remaining() > 0)
                return cut
            except Exception:
                raise RuntimeError('ERP_SMS_TRAFFIC_OBSERVATION_HOLD') from None

        return current, pins, frozen, receipt.copy(), advance_traffic
    except Exception:
        raise RuntimeError('ERP_SMS_RELEASE_GATES_HOLD') from None
    finally:
        env.clear()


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
    result = subprocess.run(['/usr/bin/node', script, 'verify-started', session['controlImage'],
                             session['targetCommit'], session['releaseId']], cwd=ROOT,
                            env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}, timeout=min(remaining(), 30),
                            input=json.dumps([row]).encode(), capture_output=True, check=True)
    require(not result.stdout and not result.stderr)
