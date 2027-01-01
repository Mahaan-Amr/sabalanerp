"""Read-only witness around the original, already stopped ERP fleet's drain transition."""
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time

from erp_native_release import RELEASE, ROOT, observer
from erp_release_operator import require
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY, _inspect_carriers
from erp_sms_drain import _FORMAT, _nanos, _retired_postgres, _stopped
from erp_sms_lease import _private
from native_advisory import InheritedHost
from native_source import _docker


def _stopped_transport(session, pin, *, deadline=None):
    """Observe only the original six lifetimes. Rollback must also match the sealed hold."""
    phase = session['phase']
    require(phase in ('TRAFFIC_BLOCKED', 'ROLLBACK_STARTED'))
    # Two complete HTTP histories plus socket holds and live fleet reads.
    # A cold inventory can require disk IO for every file. Only the original
    # lease owner can admit the result, after another quiet check.
    require((phase == 'TRAFFIC_BLOCKED' and deadline is None) or
            (phase == 'ROLLBACK_STARTED' and type(deadline) in (float, int)
             and 0 < deadline - time.monotonic() <= 900))
    timeout = 420 if deadline is None else min(120, deadline - time.monotonic())
    require(timeout > 0)
    script = """import { _observeSmsStops, _observeRollbackEdge } from './erp-edge-fallback.mjs';
const [phase,deploymentId,nginxId,target,head]=process.argv.slice(1);
const observe=phase==='ROLLBACK_STARTED'?_observeRollbackEdge:_observeSmsStops;
process.stdout.write(await observe({deploymentId,nginxId,target,head}));"""
    proc = subprocess.run(['/usr/bin/node', '--input-type=module', '-e', script, phase,
                           session['deploymentId'], pin['fleet']['nginx']['container'],
                           session['targetCommit'], pin['release']['erpEdge']['head']],
                          cwd=Path(__file__).parent, stdin=subprocess.DEVNULL, capture_output=True,
                          env=dict(PATH='/usr/bin:/bin', LC_ALL='C'), timeout=timeout, pass_fds=(9,))
    require(deadline is None or time.monotonic() < deadline)
    require(proc.returncode == 0 and not proc.stderr and re.fullmatch(rb'[a-f0-9]{64}', proc.stdout))
    return proc.stdout


def _drain_readback(*, lock, blocked, identity, pin, started):
    """Bind actual carrier lifetimes and terminal claims across the transition.
    The original owner separately observes the journal, lease and quiet Edge.
    """
    return _stopped_fleet(lock=lock, blocked=blocked, identity=identity, pin=pin, started=started, phase='TRAFFIC_BLOCKED')


def _stopped_fleet(*, lock, blocked, identity, pin, started, phase):
    def guard():
        require(os.getpid() == owner and lock.check() == held and identity == database
                and pin == armed and _same_json(blocked, original))

    def services():
        guard()
        ids = _docker('ps', '--quiet', '--no-trunc', '--filter',
                      'label=com.docker.compose.project=sabalanerp').decode('ascii').splitlines()
        require(sorted(ids) == sorted(fleet[role]['container'] for role in ('nginx', 'erp-release-edge')))
        observed = []
        ordered = sorted(fleet.items())
        ids = tuple(item['container'] for _, item in ordered)
        for (role, item), raw in zip(ordered, _inspect_carriers(ids, _FORMAT, 4096)):
            require(0 < len(raw) <= 4096)
            (cid, image, name, project, service, oneoff, status, pid, code, oom, running,
             restarting, paused, dead, error, birth, finish, restarts) = json.loads(raw)
            require((cid, image, name, project, service, oneoff) ==
                    (item['container'], item['image'], '/sabalanerp-' + role + '-1', 'sabalanerp', role, 'False')
                    and type(pid) is int and type(code) is int and type(restarts) is int and restarts >= 0
                    and all(flag is False for flag in (oom, restarting, paused, dead)) and error == '')
            if role in ('nginx', 'erp-release-edge'):
                require(status == 'running' and running is True and pid > 1)
            else:
                require(status == 'exited' and running is False and pid == code == 0
                        and _nanos(birth) < _nanos(finish))
            observed.append(raw)
        worker = fleet['backend']
        _stopped(worker['container'], worker['image'], _nanos(started))
        _, marker = _private(host, _DIRECTORY / 'deployment-maintenance.json', 0o600, 8192)
        observed.append(marker)
        host.owner.assert_api_fleet_closed(_DIRECTORY)
        for directory, role in ((_DIRECTORY, 'standalone'), (_DIRECTORY / 'erp-api' / slot, 'erp-api')):
            closed, raw = host.owner.assert_closed(directory)
            require(closed and closed['role'] == role and type(closed['nativeStatus']) is int
                    and closed['nativeStatus'] == 0 and type(closed['stoppedBySignal']) is bool
                    and host.owner.encode(closed) == raw and closed['clusterIdentifier'] == database['systemIdentifier']
                    and closed['initialDatabase']['oid'] == database['databaseOid'])
            prior = dict(closed, phase='ACTIVE')
            for key in ('nativeReaped', 'databaseQuiet', 'nativeStatus', 'stoppedBySignal', 'activeClaimSha256'):
                del prior[key]
            require(hashlib.sha256(host.owner.encode(prior)).hexdigest() == closed['activeClaimSha256'])
            if role == 'standalone':
                require(closed['activeClaimSha256'] == armed['activeSha256'])
                host.owner.verify_standalone(prior, host=host.PG_SOCKET)
            else:
                require(closed['workerSha256'] == armed['activeSha256']
                        and hashlib.sha256(closed['buildId'].encode('ascii')).hexdigest() == slot)
            observed.append(raw)
        guard()
        return observed

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                and os.geteuid() == os.getegid() == 0 and type(started) is str)
        owner, held = os.getpid(), lock.check()
        original, database, armed = deepcopy((blocked, identity, pin))
        operation, fleet = original['deploymentId'], armed['fleet']
        require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + original['releaseId']
                and phase in ('TRAFFIC_BLOCKED', 'MUTATION_STARTED', 'MIGRATIONS_APPLIED')
                and original['phase'] == phase and original['bootstrap'] is False
                and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only')
        api, = set(fleet) - {'backend', 'frontend', 'frontend-green', 'nginx', 'erp-release-edge'}
        slot = fleet[api]['slot']
        require(re.fullmatch('[a-f0-9]{64}', slot) and api == 'backend-api-' + slot[:48]
                and 'frontend-green' in fleet and 'erp-release-edge' in fleet)
        for role, item in fleet.items():
            require(re.fullmatch('[a-f0-9]{64}', item['container']) and re.fullmatch('sha256:[a-f0-9]{64}', item['image']))
        for role in ('backend', 'frontend', 'nginx'):
            require(fleet[role]['image'] == original['rollbackReleaseSet'][role])
        host = observer()

        stopped = services()
    except Exception:
        raise RuntimeError('ERP_SMS_DRAIN_READBACK_HOLD') from None

    def recheck():
        try:
            require(services() == stopped)
        except Exception:
            raise RuntimeError('ERP_SMS_DRAIN_READBACK_HOLD') from None

    return recheck


def _migrated_census(*, lock, session, identity, pin, started):
    """Measure only. Bind before replacement, after the migration child exits.
    The installation owner must compare the first observation directly with
    authenticated completion inside its live gate. Never use as admission.
    """
    def guard(phase):
        require(os.getpid() == owner and lock.check() == held and _same_json(identity, database)
                and _same_json(pin, armed))
        current, stamp = _private(host, active, 0o600, 1024**2)
        require(_same_json(current, dict(original, phase=phase)))
        return stamp

    def unchanged(candidate=None, active_api=None, browsers=None, *, released=False):
        require((active_api is None) == (browsers is None))
        order = ('frontend', 'frontend-green')
        if browsers is not None:
            require(type(browsers) is dict and tuple(browsers) == order[:len(browsers)]
                    and all(type(raw) is bytes and 0 < len(raw) <= 4096 for raw in browsers.values()))
        live = _docker('ps', '--quiet', '--no-trunc', '--filter', project).decode('ascii').splitlines()
        expected = [fleet[r]['container'] for r in ('nginx', 'erp-release-edge')]
        if candidate is not None:
            expected.append(candidate)
        if active_api is not None:
            expected.append(active_api)
            expected.extend(fleet[role]["container"] for role in browsers)
        require(sorted(live) == sorted(expected))
        others = []
        for role in sorted(set(fleet) - readers):
            row = _docker('inspect', '--type=container', '--format', _FORMAT, fleet[role]['container'])
            require(0 < len(row) <= 4096)
            others.append(row)
        marker_path = _DIRECTORY / 'deployment-maintenance.json'
        if released:
            require(active_api is not None and tuple(browsers) == order)
            host.trusted(_DIRECTORY, True)
            try:
                marker_path.lstat()
            except FileNotFoundError:
                pass
            else:
                raise RuntimeError('ERP_SMS_MAINTENANCE_STILL_PRESENT')
        else:
            marker, stamp = _private(host, marker_path, 0o600, 8192)
            require(marker['deploymentId'] == original['deploymentId'] and marker['releaseId'] == original['releaseId'])
        if active_api is not None:
            root = _DIRECTORY / 'erp-api'
            host.trusted(root, True)
            for directory in root.iterdir():
                require(re.fullmatch('[a-f0-9]{64}', directory.name)
                        and directory.resolve(strict=True) == directory)
                if directory.name != slot:
                    host.owner.assert_closed(directory)
            # Keep ingress and every unstarted browser byte-identical.
            # Only the owner's acknowledged healthy prefix may change.
            expected_others = list(baseline[0])
            for index, role in enumerate(sorted(set(fleet) - readers)):
                if role not in browsers:
                    continue
                old = json.loads(baseline[0][index])
                new = json.loads(browsers[role])
                require(len(old) == len(new) == 18 and old[6] == 'exited' and old[10] is False
                        and _same_json(new[:6], old[:6]) and new[0] == fleet[role]['container']
                        and new[1] == fleet[role]['image'] and new[4] == role
                        and new[6] == 'running' and type(new[7]) is int and new[7] > 1
                        and _same_json(new[8:15], [0, False, True, False, False, False, ''])
                        and _nanos(new[15]) > _nanos(old[16]) and new[16] in (old[16], '0001-01-01T00:00:00Z')
                        and type(new[17]) is int and new[17] == 0)
                expected_others[index] = browsers[role]
            require(others == expected_others and (released or stamp == baseline[1])
                    and _retired_postgres(original['rollbackReleaseSet']['postgres']) == retired)
            ids = _docker('ps', '--all', '--quiet', '--no-trunc', '--filter', project).decode('ascii').splitlines()
            inventory = [fleet[r]['container'] for r in fleet if r not in readers]
            require(sorted(ids) == sorted([*inventory, candidate, active_api, retired[0]]) and len(set(ids)) == 7)
            return True
        host.owner.assert_api_fleet_closed(_DIRECTORY)
        claims = []
        for directory in ([_DIRECTORY] if candidate is None else []) + [_DIRECTORY / 'erp-api' / slot]:
            closed, raw = host.owner.assert_closed(directory)
            require(closed and host.owner.encode(closed) == raw)
            claims.append(raw)
        require(_retired_postgres(original['rollbackReleaseSet']['postgres']) == retired)
        if candidate is not None:
            # Only the API remains closed. The Worker archive and successor
            # are checked separately by the runtime owner.
            require((others, stamp, claims) == (baseline[0], baseline[1], baseline[2][1:]))
            return True
        return others, stamp, claims

    def created(candidate=None, *, pending=None, config_hash=None, vacant=False):
        require(not vacant or (candidate is None and pending is None and config_hash is None))
        require(pending is None or (candidate is None and re.fullmatch('[a-f0-9]{64}', config_hash)))
        identities = []
        for role in ([api] if vacant else sorted(readers)):
            if candidate is not None and role == 'backend':
                # The caller independently authenticates the new live Worker.
                identities.append([candidate, role, original['controlImage'], None])
                continue
            # Project only the build identity from Env, never other entries.
            pending_worker = pending is not None and role == 'backend'
            expected_image = original['controlImage'] if pending_worker else fleet[role]['image']
            fields = projection if role == api else common + ']'
            if pending_worker:
                fields = common + ',{{json .Config.Image}},{{json (index .Config.Labels "com.docker.compose.config-hash")}}]'
            raw = _docker('inspect', '--type=container', '--format', fields,
                          pending if pending_worker else 'sabalanerp-' + role + '-1')
            require(0 < len(raw) <= 4096)
            (cid, image, name, project_name, service, oneoff, status, pid, code, oom, running,
             restarting, paused, dead, error, birth, finish, restarts, policy, retries, auto,
             publish, network, bindings, ports, *build) = json.loads(raw)
            require(re.fullmatch('[a-f0-9]{64}', cid) and cid not in previous
                    and (image, name, project_name, service, oneoff) ==
                    (expected_image, '/sabalanerp-' + role + '-1', 'sabalanerp', role, 'False')
                    and status == 'created' and birth == finish == '0001-01-01T00:00:00Z' and error == ''
                    and all(type(n) is int and n == 0 for n in (pid, code, restarts, retries))
                    and all(b is False for b in (oom, running, restarting, paused, dead, auto, publish))
                    and policy == 'no' and network in ('none', 'sabalanerp_app_network')
                    and bindings in (None, {}) and ports in (None, {}))
            if pending_worker:
                require(cid == pending and build == [expected_image, config_hash])
            else:
                require(build == ([build_id, 'ERP_API_BUILD_ID=' + build_id] if role == api else []))
            identities.append([cid, role, image, build_id if role == api else None])
        ids = _docker('ps', '--all', '--quiet', '--no-trunc', '--filter', project).decode('ascii').splitlines()
        expected = [fleet[r]['container'] for r in fleet if r not in readers] + [row[0] for row in identities]
        require(len(set(expected)) == (5 if vacant else 6) and retired[0] not in expected
                and sorted(ids) == sorted([*expected, retired[0]]))
        if vacant:
            require(not _docker('ps', '--all', '--quiet', '--no-trunc', '--filter',
                                'name=^/sabalanerp-backend-1$').strip())
            return identities[0][0]
        digest = hashlib.sha256(json.dumps(sorted(identities), separators=(',', ':')).encode('ascii')).hexdigest()
        worker, = [row[0] for row in identities if row[1] == 'backend']
        api_id, = [row[0] for row in identities if row[1] == api]
        return (digest, worker), api_id

    try:
        stopped = _stopped_fleet(lock=lock, blocked=session, identity=identity, pin=pin,
                                 started=started, phase='MUTATION_STARTED')
        owner, held = os.getpid(), lock.check()
        original, database, armed = deepcopy((session, identity, pin))
        host = observer()
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        fleet = armed['fleet']
        api, = set(fleet) - {'backend', 'frontend', 'frontend-green', 'nginx', 'erp-release-edge'}
        readers = {'backend', api}
        slot = fleet[api]['slot']
        previous = {item['container'] for item in fleet.values()}
        require(len(previous) == 6)
        project = 'label=com.docker.compose.project=sabalanerp'
        common = (_FORMAT[:-1] + ',{{json .HostConfig.RestartPolicy.Name}},'
                  '{{json .HostConfig.RestartPolicy.MaximumRetryCount}},{{json .HostConfig.AutoRemove}},'
                  '{{json .HostConfig.PublishAllPorts}},{{json .HostConfig.NetworkMode}},'
                  '{{json .HostConfig.PortBindings}},{{json .NetworkSettings.Ports}}')
        projection = (common + ',{{json (index .Config.Labels "io.sabalan.browser.build-id")}}'
                      '{{range .Config.Env}}{{if ge (len .) 17}}{{if eq (slice . 0 17) "ERP_API_BUILD_ID="}}'
                      ',{{json .}}{{end}}{{end}}{{end}}]')
        retired = _retired_postgres(original['rollbackReleaseSet']['postgres'])
        stamp = guard('MUTATION_STARTED')
        baseline = unchanged()
        build_id = json.loads(baseline[2][1])['buildId']
        require(re.fullmatch('[a-z][a-z0-9_-]{7,95}', build_id)
                and hashlib.sha256(build_id.encode('ascii')).hexdigest() == slot)
        stopped()
        require(unchanged() == baseline and guard('MUTATION_STARTED') == stamp)
    except Exception:
        raise RuntimeError('ERP_SMS_MIGRATED_CENSUS_HOLD') from None

    measured = None
    failed = False

    migrated = released = False

    def observe(phase):
        nonlocal measured, failed, migrated, released
        try:
            require(not failed)
            failed = True
            if phase == 'RELEASE_STARTED':
                require(migrated and measured is not None)
                released = True
            else:
                require(not released and (phase == 'MIGRATIONS_APPLIED' if migrated else
                        phase in ('MUTATION_STARTED', 'MIGRATIONS_APPLIED')))
            if phase == 'MIGRATIONS_APPLIED':
                require(measured is not None)
                migrated = True
            before = guard(phase)
            if not migrated:
                require(before == stamp)
            require(unchanged() == baseline)
            actual, staged_api = created()
            require((measured is None or measured == actual) and unchanged() == baseline
                    and created() == (actual, staged_api) and guard(phase) == before)
            measured = actual
            failed = False
            return actual
        except Exception:
            raise RuntimeError('ERP_SMS_MIGRATED_CENSUS_HOLD') from None

    def partial_guard():
        # This is deliberately unusable as a successful fleet observation.
        # Keep the original marker, non-readers and both closed claims fixed
        # while the separate peer enumerates missing or replaced readers.
        require(not failed and not migrated and measured is None
                and guard('MUTATION_STARTED') == stamp and unchanged() == baseline
                and guard('MUTATION_STARTED') == stamp)

    def bind_worker():
        phase = 'RELEASE_STARTED'
        enrolled = observe(phase)
        before = guard(phase)
        check, staged_api = created()
        require(check == enrolled and observe(phase) == enrolled and guard(phase) == before)

        pending_pin = None

        def vacant():
            nonlocal failed
            require(not failed and pending_pin is None)
            failed = True
            require(guard(phase) == before and unchanged() == baseline
                    and created(vacant=True) == staged_api and unchanged() == baseline
                    and created(vacant=True) == staged_api and guard(phase) == before)
            failed = False

        def prestart(container, config_hash):
            nonlocal failed, pending_pin
            require(not failed)
            failed = True
            require(re.fullmatch('[a-f0-9]{64}', container)
                    and container not in previous | {enrolled[1], staged_api, retired[0]}
                    and guard(phase) == before and unchanged() == baseline)
            actual = created(pending=container, config_hash=config_hash)
            require(actual[0][1] == container and actual[1] == staged_api
                    and (pending_pin is None or pending_pin == (container, config_hash, actual))
                    and unchanged() == baseline and created(pending=container, config_hash=config_hash) == actual
                    and guard(phase) == before)
            pending_pin = (container, config_hash, actual)
            failed = False

        def surrounding(candidate):
            nonlocal failed
            require(not failed)
            failed = True
            require(pending_pin is not None and pending_pin[0] == candidate
                    and re.fullmatch('[a-f0-9]{64}', candidate)
                    and candidate not in previous | {enrolled[1], staged_api, retired[0]}
                    and guard(phase) == before and unchanged(candidate)
                    and created(candidate)[1] == staged_api
                    and unchanged(candidate) and guard(phase) == before)
            failed = False
            return staged_api

        def running_pair(candidate, browsers, passed_pin=None, *, released=False):
            nonlocal failed
            require(not failed)
            failed = True
            current, stamp = (phase, before) if passed_pin is None else passed_pin
            require((passed_pin is None or current in ('GATES_PASSED', 'TRAFFIC_OPENED'))
                    and re.fullmatch('[a-f0-9]{64}', candidate)
                    and candidate not in previous | {enrolled[1], staged_api, retired[0]}
                    and (passed_pin is None or tuple(browsers) == ('frontend', 'frontend-green'))
                    and (not released or current == 'TRAFFIC_OPENED')
                    and guard(current) == stamp and unchanged(candidate, staged_api, browsers, released=released)
                    and guard(current) == stamp)
            failed = False
            return staged_api, baseline[2][1]

        return baseline[2][0], surrounding, running_pair, vacant, prestart

    def stopped_ids(phase):
        observed = observe(phase)
        current, staged_api = created()
        require(current == observed == observe(phase))
        return [current[1], staged_api]

    observe.stopped_ids = stopped_ids
    return observe, partial_guard, bind_worker
