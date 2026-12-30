"""Private post-launch Worker observation. The owner retains the live SQL guard."""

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


# Project only public identity fields, never the full environment or health log.
_WORKER = _FORMAT[:-1] + """,{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}},
{{json .Config.Image}},{{json (index .Config.Labels "io.sabalan.performance.source-commit")}},
{{json .Config.Cmd}},{{json .Mounts}},{{json (index .Config.Labels "com.docker.compose.config-hash")}}
{{range .Config.Env}}{{$k := index (split . "=") 0}}
{{if or (eq $k "APP_COMMIT") (eq $k "PERFORMANCE_RELEASE_COMMIT") (eq $k "DEPLOYMENT_RELEASE_ID")
(eq $k "DEPLOYMENT_BACKEND_IMAGE") (eq $k "DEPLOYMENT_APPLICATION_TOPOLOGY")
(eq $k "BIOMETRIC_WORKSTATION_REGISTRY_DIR") (eq $k "PERFORMANCE_RELEASE_SCHEMA_HASH")
(eq $k "PERFORMANCE_RELEASE_POLICY_HASH") (eq $k "PERFORMANCE_RELEASE_SOURCE_HASH")
(eq $k "PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH") (eq $k "PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH")
(eq $k "SABALAN_DATABASE_TRANSPORT") (eq $k "BACKEND_RUNTIME_ROLE")}},{{json .}}{{end}}{{end}}]""".replace('\n', ' ')


def _observe_candidate_worker(*, lock, session, identity, prior_terminal, container, guard, performance, config_hash):
    """Return only the exact ACTIVE file digest under the post-launch guard.

    The caller pins the original terminal bytes before replacement and the
    Engine ID at creation. Its active boundary checks the lease, advisory
    holder, database sessions and fleet. The stopped census cannot be reused.
    """
    def live():
        require(os.getpid() == owner and lock.fd == 9 and lock.check() == held)
        result = guard()
        require((result is None or result is True) and os.getpid() == owner and lock.check() == held
                and _same_json(session, original) and _same_json(identity, database))
        current, pin = _private(host, active, 0o600, 1024**2)
        require(_same_json(current, original))
        return pin

    def inspect():
        raw = _docker('inspect', '--type=container', '--format', _WORKER, container)
        require(0 < len(raw) <= 65536)
        row = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)
        (cid, image, name, project, service, oneoff, status, pid, code, oom,
         running, restarting, paused, dead, error, birth, finish, restarts,
         health, configured, source, cmd, mounts, rendered, *entries) = row
        require(re.fullmatch('[a-f0-9]{64}', config_hash) and rendered == config_hash)
        require((cid, image, name, project, service, oneoff) ==
                (container, candidate, '/sabalanerp-backend-1', 'sabalanerp', 'backend', 'False')
                and configured == candidate and source == commit and status == 'running'
                and health == 'healthy' and running is True and type(pid) is int and pid > 1
                and type(code) is int and code == 0 and type(restarts) is int and restarts == 0
                and error == '' and all(flag is False for flag in (oom, restarting, paused, dead))
                and 0 < _nanos(birth) <= time.time_ns() and finish == '0001-01-01T00:00:00Z'
                and cmd == ['sh', 'scripts/with-backend-control-ownership.sh', 'sh', 'scripts/start-backend.sh'])
        env = dict(line.split('=', 1) for line in entries)
        require(len(env) == len(entries) and env.get('BACKEND_RUNTIME_ROLE', 'standalone') == 'standalone'
                and env['APP_COMMIT'] == env['PERFORMANCE_RELEASE_COMMIT'] == commit
                and env['DEPLOYMENT_BACKEND_IMAGE'] == candidate and env['DEPLOYMENT_RELEASE_ID'] == release
                and env['DEPLOYMENT_APPLICATION_TOPOLOGY'] == 'erp-only'
                and env['SABALAN_DATABASE_TRANSPORT'] == 'native-postgres-v1')
        target = '/run/sabalan-biometric-registry'
        source_dir = '/var/lib/sabalanerp/biometric-registry'
        registry, = [m for m in mounts if m.get('Source') == source_dir or m['Destination'] == target
                     or m['Destination'].startswith(target + '/') or target.startswith(m['Destination'] + '/')]
        require(registry['Type'] == 'bind' and registry['RW'] is False
                and registry['Source'] == source_dir and registry['Destination'] == target
                and registry['Propagation'] == 'rprivate' and env['BIOMETRIC_WORKSTATION_REGISTRY_DIR'] == target
                and set(performance) == {'PERFORMANCE_RELEASE_SCHEMA_HASH', 'PERFORMANCE_RELEASE_POLICY_HASH',
                                         'PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH', 'PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH'}
                and all(env[key] == value for key, value in performance.items())
                and env['PERFORMANCE_RELEASE_SOURCE_HASH'] == binding['content']['applicationSourceHash']
                and env['PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH'] == env['PERFORMANCE_RUNTIME_INFRASTRUCTURE_HASH']
                and all(re.fullmatch('[a-f0-9]{64}', env[key]) for key in
                        ('PERFORMANCE_RELEASE_SCHEMA_HASH', 'PERFORMANCE_RELEASE_POLICY_HASH',
                         'PERFORMANCE_RELEASE_INFRASTRUCTURE_HASH')))
        mount, = [m for m in mounts if m.get('Name') == _VOLUME or m['Destination'] == _TARGET
                  or m['Destination'].startswith(_TARGET + '/')]
        require(mount['Type'] == 'volume' and mount['Name'] == _VOLUME and mount['RW'] is True
                and mount['Source'] == str(_DIRECTORY) and mount['Destination'] == _TARGET)
        return pid, row

    def observe():
        require(live() == session_pin)
        pid, row = inspect()
        require(live() == session_pin)
        host.trusted(_DIRECTORY, True)
        host.trusted(history, True)
        host.trusted(archive)
        closed, terminal = host.owner.assert_closed(history, archive.name)
        require(terminal == prior_terminal == host.owner.encode(closed)
                and type(closed['nativeStatus']) is int and closed['nativeStatus'] == 0
                and type(closed['stoppedBySignal']) is bool)
        previous = dict(closed, phase='ACTIVE')
        for key in ('nativeReaped', 'databaseQuiet', 'nativeStatus', 'stoppedBySignal', 'activeClaimSha256'):
            del previous[key]
        host.owner.verify_standalone(previous, host=host.PG_SOCKET)
        require(hashlib.sha256(host.owner.encode(previous)).hexdigest() == closed['activeClaimSha256'])
        host.trusted(claim_file)
        claim, raw = host.owner.read_state(claim_file)
        host.owner.verify_standalone(claim, host=host.PG_SOCKET)
        require(raw == host.owner.encode(claim) and claim['previousSha256'] == previous_sha
                and claim['namespace'] != previous['namespace']
                and claim['clusterIdentifier'] == previous['clusterIdentifier'] == database['systemIdentifier']
                and claim['initialDatabase'] == previous['initialDatabase'] ==
                dict(name=database['database'], oid=database['databaseOid'])
                and claim['lock'] == previous['lock']
                and not {'productionInterruptionSha256', 'localAbandonmentSha256', 'localBootRecovery',
                         'activeClaimSha256', 'nativeReaped', 'databaseQuiet'}.intersection(claim))
        require(container in Path(f'/proc/{pid}/cgroup').read_text())
        host.verify_guardian(pid, claim)
        host.verify_fd9(_DIRECTORY, pid, claim)
        require(live() == session_pin)
        return row, hashlib.sha256(raw).hexdigest()

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and callable(guard)
                and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0
                and type(session) is dict and type(identity) is dict
                and type(prior_terminal) is bytes and 0 < len(prior_terminal) <= 16384
                and prior_terminal.endswith(b'\n') and re.fullmatch('[a-f0-9]{64}', container))
        owner, held = os.getpid(), lock.check()
        original, database = deepcopy((session, identity))
        release, commit, candidate = original['releaseId'], original['targetCommit'], original['controlImage']
        binding = original['maintenanceImages']
        require(re.fullmatch(RELEASE, original['deploymentId']) and original['deploymentId'] == 'deploy-' + release
                and original['phase'] in ('RELEASE_STARTED', 'GATES_PASSED', 'TRAFFIC_OPENED') and original['bootstrap'] is False
                and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
                and re.fullmatch('[a-f0-9]{64}', original['leaseToken']) and re.fullmatch('[a-f0-9]{40}', commit)
                and re.fullmatch('sha256:[a-f0-9]{64}', candidate) and candidate != original['rollbackReleaseSet']['backend']
                and binding['format'] == 'sabalan-maintenance-image-binding/v2'
                and binding['content']['applicationCommit'] == commit
                and binding['content']['images']['backend']['image'] == candidate
                and database['database'] == 'sabalanerp' and database['auth'] == 'scram'
                and database['operator'] == database['peerRole'] != 'sabalan_application_runtime'
                and re.fullmatch('[1-9][0-9]{0,19}', database['systemIdentifier'])
                and re.fullmatch('[1-9][0-9]{0,9}', database['databaseOid']))
        host = observer()
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        previous_sha = hashlib.sha256(prior_terminal).hexdigest()
        history = _DIRECTORY / 'deployment-runtime-history'
        archive = history / (previous_sha + '.json')
        claim_file = _DIRECTORY / 'deployment-runtime-native.json'
        session_pin = live()
        first = observe()
        second = observe()
        require(_same_json(first[0], second[0]) and first[1] == second[1])
        return first[1]
    except Exception:
        raise RuntimeError('ERP_SMS_WORKER_OBSERVATION_HOLD') from None
