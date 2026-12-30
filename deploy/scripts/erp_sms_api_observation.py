"""Private post-rebind observation. SQL and the full census stay with the owner."""

from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import time

from erp_native_release import RELEASE, ROOT, observer
from erp_release_operator import require
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY, _TARGET, _VOLUME
from erp_sms_drain import _FORMAT, _nanos
from erp_sms_lease import _private, _unique
from native_advisory import InheritedHost
from native_source import _docker


_API = _FORMAT[:-1] + """,{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}},
{{json .Config.Image}},{{json .Config.Hostname}},{{json .Config.Cmd}},
{{json (index .Config.Labels "io.sabalan.performance.source-commit")}},
{{json (index .Config.Labels "io.sabalan.browser.build-id")}},
{{json .HostConfig.RestartPolicy.Name}},{{json .HostConfig.RestartPolicy.MaximumRetryCount}},
{{json .HostConfig.Privileged}},{{json .HostConfig.PidMode}},{{json .HostConfig.Init}},
{{json .HostConfig.AutoRemove}},{{json .HostConfig.PublishAllPorts}},{{json .HostConfig.PortBindings}},
{{json .NetworkSettings.Ports}},{{json .NetworkSettings.Networks}},{{json .Mounts}}
{{range .Config.Env}}{{$k := index (split . "=") 0}}
{{if or (eq $k "APP_COMMIT") (eq $k "BACKEND_RUNTIME_ROLE") (eq $k "ERP_API_IMAGE")
(eq $k "ERP_API_BUILD_ID") (eq $k "ERP_API_EDGE_IPV4") (eq $k "ERP_API_WORKER_SHA256")
(eq $k "SABALAN_DATABASE_TRANSPORT") (eq $k "BIOMETRIC_WORKSTATION_REGISTRY_DIR")}},{{json .}}{{end}}
{{if or (eq $k "ERP_API_QA_SHA256") (eq $k "SABALAN_DIRECT_TARGET")
(eq $k "DEPLOYMENT_ACCOUNTING_GRANT_SHA256") (eq $k "DEPLOYMENT_LEASE_TOKEN")}},null{{end}}{{end}}]""".replace('\n', ' ')


def _check_api_mounts(host, slot, grant_directory, mounts):
    directory = _DIRECTORY / 'erp-api' / slot
    registry = '/run/sabalan-biometric-registry'
    required = {_TARGET: ('volume', str(_DIRECTORY), False),
                _TARGET + '/erp-api/' + slot: ('bind', str(directory), True),
                '/run/sabalan-api-grants': ('bind', str(grant_directory), False),
                host.PG_SOCKET: ('bind', host.PG_SOCKET, False),
                registry: ('bind', '/var/lib/sabalanerp/biometric-registry', False)}
    seen = set()
    for mount in mounts:
        target = mount['Destination']
        if target in required:
            kind, source, writable = required[target]
            require(target not in seen and mount['Type'] == kind and mount['Source'] == source
                    and mount['RW'] is writable and (target != _TARGET or mount['Name'] == _VOLUME))
            seen.add(target)
        else:
            require(not any(target.startswith(path + '/') for path in required))
    require(seen == set(required))


def _observe_active_api(*, lock, session, identity, pin, container, worker_sha256, grant, prior_terminal, guard):
    """Use the staged Engine ID and live Worker's digest, never an ID inferred from a name."""
    def live():
        require(os.getpid() == owner and lock.fd == 9 and lock.check() == held)
        result = guard()
        require((result is None or result is True) and os.getpid() == owner and lock.check() == held
                and _same_json(session, original) and _same_json(identity, database) and _same_json(pin, armed))
        current, stamp = _private(host, active, 0o600, 1024**2)
        require(_same_json(current, original))
        return stamp

    def inspect():
        raw = _docker('inspect', '--type=container', '--format', _API, container)
        require(0 < len(raw) <= 65536)
        row = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)
        (cid, image, name, project, role, oneoff, status, pid, code, oom, running, restarting,
         paused, dead, error, birth, finish, restarts, health, configured, hostname, cmd, commit,
         build, restart, retries, privileged, pid_mode, init, auto, publish, bindings, ports,
         networks, mounts, *entries) = row
        require((cid, image, name, project, role, oneoff) ==
                (container, expected, '/sabalanerp-' + service + '-1', 'sabalanerp', service, 'False')
                and configured == image and hostname == cid[:12] and status == 'running' and running is True
                and health == 'healthy' and type(pid) is int and pid > 1 and error == ''
                and all(flag is False for flag in (oom, restarting, paused, dead, privileged, auto, publish))
                and all(type(n) is int and n == 0 for n in (code, restarts, retries))
                and 0 < _nanos(birth) <= time.time_ns() and finish == '0001-01-01T00:00:00Z'
                and restart == 'no' and not pid_mode and not init and bindings in (None, {})
                and all(value is None for value in (ports or {}).values())
                and set(networks) == {'sabalanerp_app_network'}
                and service in networks['sabalanerp_app_network']['Aliases']
                and cmd == ['sh', 'scripts/with-backend-control-ownership.sh', 'sh', 'scripts/start-backend.sh']
                and re.fullmatch('[a-f0-9]{40}', commit) and re.fullmatch('[a-z][a-z0-9_-]{7,95}', build)
                and hashlib.sha256(build.encode('ascii')).hexdigest() == slot)
        env = dict(item.split('=', 1) for item in entries)
        registry = '/run/sabalan-biometric-registry'
        require(len(entries) == len(env) and env['BACKEND_RUNTIME_ROLE'] == 'erp-api'
                and env['APP_COMMIT'] == commit and env['ERP_API_IMAGE'] == image
                and env['ERP_API_BUILD_ID'] == build and env['ERP_API_WORKER_SHA256'] == armed['activeSha256']
                and env['SABALAN_DATABASE_TRANSPORT'] == 'native-postgres-v1'
                and env['BIOMETRIC_WORKSTATION_REGISTRY_DIR'] == registry)
        _check_api_mounts(host, slot, file.parent, mounts)
        host.owner.verify_api_rebind(decision, worker_sha256, slot, image, hostname)
        return row, pid, build, commit, env['ERP_API_EDGE_IPV4']

    def read(path):
        host.trusted(path)
        value, raw = host.owner.read_state(path)
        require(raw == host.owner.encode(value))
        return value, raw

    def observe():
        require(live() == session_pin)
        row, pid, build, commit, edge = inspect()
        require(live() == session_pin and read(file)[1] == grant)
        worker, worker_raw = read(_DIRECTORY / 'deployment-runtime-native.json')
        host.owner.verify_standalone(worker, host=host.PG_SOCKET)
        require(hashlib.sha256(worker_raw).hexdigest() == worker_sha256)
        claim, raw = read(directory / 'deployment-runtime-native.json')
        previous = claim['previousSha256']
        require(re.fullmatch(digest, previous))
        archive = directory / 'deployment-runtime-history' / (previous + '.json')
        host.trusted(archive)
        closed, terminal = host.owner.assert_closed(archive.parent, archive.name)
        require(terminal == prior_terminal == host.owner.encode(closed) and hashlib.sha256(terminal).hexdigest() == previous
                and type(closed['nativeStatus']) is int and closed['nativeStatus'] == 0
                and type(closed['stoppedBySignal']) is bool and closed['workerSha256'] == armed['activeSha256'])
        prior = dict(closed, phase='ACTIVE')
        for key in ('nativeReaped', 'databaseQuiet', 'nativeStatus', 'stoppedBySignal', 'activeClaimSha256'):
            del prior[key]
        require(hashlib.sha256(host.owner.encode(prior)).hexdigest() == closed['activeClaimSha256'])
        for field in ('format', 'role', 'lock', 'clusterIdentifier', 'initialDatabase', 'connection',
                      'commandSha256', 'commit', 'buildId', 'edgeAddress'):
            require(_same_json(claim[field], prior[field]))
        require(claim['format'] == 'sabalan-runtime-native/v1' and claim['role'] == 'erp-api'
                and claim['phase'] == 'ACTIVE' and claim['workerSha256'] == worker_sha256
                and claim['buildId'] == build and claim['commit'] == commit and claim['edgeAddress'] == edge
                and claim['clusterIdentifier'] == worker['clusterIdentifier'] == database['systemIdentifier']
                and claim['initialDatabase'] == worker['initialDatabase'] ==
                dict(name=database['database'], oid=database['databaseOid'])
                and claim['connection'] == worker['connection'] and claim['commandSha256'] == worker['commandSha256']
                and re.fullmatch('[a-f0-9]{48}', claim['instanceId'])
                and claim['namespace'] == 'sabalan-rt-' + claim['instanceId']
                and claim['namespace'] not in (closed['namespace'], worker['namespace'])
                and type(claim['guardian']['pid']) is int and claim['guardian']['pid'] == 1
                and not {'onlineScope', 'onlineLocks', 'captureGate',
                         'productionInterruptionSha256', 'localAbandonmentSha256', 'localBootRecovery',
                         'activeClaimSha256', 'nativeReaped', 'databaseQuiet'}.intersection(claim))
        require(container in Path(f'/proc/{pid}/cgroup').read_text())
        host.verify_guardian(pid, claim)
        host.verify_fd9(directory, pid, claim)
        require(live() == session_pin)
        return row, claim['namespace'], hashlib.sha256(raw).hexdigest()

    try:
        digest = '[a-f0-9]{64}'
        require(type(lock) is InheritedHost and lock.fd == 9 and callable(guard)
                and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0
                and all(type(item) is dict for item in (session, identity, pin))
                and re.fullmatch(digest, container) and re.fullmatch(digest, worker_sha256)
                and type(grant) is bytes and 0 < len(grant) <= 16384 and grant.endswith(b'\n'))
        owner, held = os.getpid(), lock.check()
        original, database, armed = deepcopy((session, identity, pin))
        host = observer()
        fleet = armed['fleet']
        fixed = {'backend', 'frontend', 'frontend-green', 'nginx', 'erp-release-edge'}
        service, = set(fleet) - fixed
        require(fixed <= set(fleet) and host.is_api(service))
        slot, expected = fleet[service]['slot'], fleet[service]['image']
        require(original['phase'] in ('RELEASE_STARTED', 'GATES_PASSED', 'TRAFFIC_OPENED') and original['bootstrap'] is False
                and re.fullmatch(RELEASE, original['deploymentId'])
                and original['deploymentId'] == 'deploy-' + original['releaseId']
                and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
                and re.fullmatch(digest, original['leaseToken']) and re.fullmatch(digest, armed['activeSha256'])
                and worker_sha256 != armed['activeSha256'] and re.fullmatch('sha256:' + digest, expected)
                and original['rollbackReleaseSet']['backend'] == fleet['backend']['image']
                and original['controlImage'] != fleet['backend']['image']
                and container not in {item['container'] for item in fleet.values()}
                and database['database'] == 'sabalanerp' and database['auth'] == 'scram'
                and database['operator'] == database['peerRole'] != 'sabalan_application_runtime')
        (file, decision), = host.api_grants(dict(activeSha256=worker_sha256,
            fleet={service: dict(slot=slot, image=expected, container=container)}))
        require(host.owner.encode(decision) == grant)
        directory = _DIRECTORY / 'erp-api' / slot
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        session_pin = live()
        first = observe()
        second = observe()
        require(_same_json(first[0], second[0]) and first[1:] == second[1:])
        return first[1:]
    except Exception:
        raise RuntimeError('ERP_SMS_API_OBSERVATION_HOLD') from None
