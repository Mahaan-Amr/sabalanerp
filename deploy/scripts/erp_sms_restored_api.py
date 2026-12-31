"""Original API rebind under the finalized rollback owner's closed ingress."""

from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import time

from erp_native_release import RELEASE, ROOT, observer
from erp_reader_census_source import configured_retained_worker
from erp_release_operator import require
from erp_sms_api_observation import _API
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY, _TARGET, _VOLUME
from erp_sms_drain import _nanos
from erp_sms_lease import _private, _unique
from erp_sms_restored_surroundings import _bind_start, _prior_active, _later_guardian, _returned_row
from native_advisory import InheritedHost
from native_source import _docker


def _restored_binding(host, pin, database, service, prior_digest, terminal, worker, active):
    """Compare the archived API and restored Worker before deriving a grant."""
    api = pin['fleet'][service]
    slot, image, container = api['slot'], api['image'], api['container']
    predecessor = pin['activeSha256']
    if 'closedCandidate' in pin:
        actors, terminals = pin['closedCandidate']
        predecessor = actors[0][1]
        require(actors[1][1] == prior_digest and hashlib.sha256(host.owner.encode(terminal)).hexdigest() == terminals[1])
    require(hashlib.sha256(host.owner.encode(worker)).hexdigest() == active and active not in (pin['activeSha256'],predecessor))
    host.owner.verify_standalone(worker, host=host.PG_SOCKET)
    require(database['database'] == 'sabalanerp' and database['databaseOid'] != pin['release']['oid']
            and re.fullmatch('[1-9][0-9]{0,9}', database['databaseOid'])
            and worker['initialDatabase'] == dict(name='sabalanerp', oid=database['databaseOid'])
            and terminal['initialDatabase'] == dict(name='sabalanerp', oid=pin['release']['oid'])
            and terminal['clusterIdentifier'] == worker['clusterIdentifier'] == database['systemIdentifier']
            == pin['release']['system'] and terminal['workerSha256'] == predecessor
            and terminal['connection'] == worker['connection'] and terminal['commandSha256'] == worker['commandSha256']
            and terminal['guardian']['bootId'] == worker['guardian']['bootId']
            and terminal['role'] == 'erp-api' and terminal['phase'] == 'QUIESCENT'
            and terminal['nativeReaped'] is True and terminal['databaseQuiet'] is True
            and type(terminal['nativeStatus']) is int and terminal['nativeStatus'] == 0
            and type(terminal['stoppedBySignal']) is bool
            and hashlib.sha256(terminal['buildId'].encode('ascii')).hexdigest() == slot)
    prior = _prior_active(host.owner, terminal, prior_digest)
    (file, grant), = host.api_grants(dict(activeSha256=active, fleet={service: api}))
    require(grant['container'] == container)
    host.owner.verify_api_rebind(grant, active, slot, image, container[:12])

    def check(claim):
        guardian = claim['guardian']
        require(set(guardian) == set(prior['guardian']) and type(guardian['pid']) is int and guardian['pid'] == 1
                and guardian['bootId'] == worker['guardian']['bootId']
                and guardian['pidNamespace'] != worker['guardian']['pidNamespace']
                and _later_guardian(guardian, prior['guardian'])
                and re.fullmatch('[a-f0-9]{48}', claim['instanceId'])
                and claim['namespace'] == 'sabalan-rt-' + claim['instanceId']
                and claim['namespace'] not in (prior['namespace'], worker['namespace'])
                and _same_json(claim, dict(prior, instanceId=claim['instanceId'], namespace=claim['namespace'],
                    guardian=guardian, initialDatabase=worker['initialDatabase'], workerSha256=active,
                    previousSha256=hashlib.sha256(host.owner.encode(terminal)).hexdigest())))
        return claim['namespace'], hashlib.sha256(host.owner.encode(claim)).hexdigest()

    return file, grant, check


def _restored_api(*, lock, session, pin, observed, baseline, worker, guard, deadline, verify_runtime):
    """Publish once while stopped. The owner starts the API and waits for health.

    Reuse the Worker census during paired observation, with the original
    finalize verifier bracketing SQL with both authenticated live claims.
    """
    error = 'ERP_SMS_RESTORED_API_HOLD'

    def boundary():
        require(os.getpid() == parent and lock.fd == 9 and lock.check() == held
                and time.monotonic() < deadline and _same_json(session, original)
                and _same_json(pin, armed) and _same_json(observed, database)
                and guard() is None and lock.check() == held and time.monotonic() < deadline)

    def inspect(running):
        raw = _docker('inspect', '--type=container', '--format', _API, container)
        require(0 < len(raw) <= 65536)
        row = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)
        (cid, image, name, project, role, oneoff, status, pid, code, oom, live, restarting,
         paused, dead, message, birth, finish, restarts, health, configured, hostname, cmd,
         commit, build, policy, retries, privileged, pid_mode, init, auto, publish, bindings,
         ports, networks, mounts, *entries) = row
        require((cid, image, name, project, role, oneoff) ==
                (container, api['image'], '/sabalanerp-' + service + '-1', 'sabalanerp', service, 'False')
                and configured == image and hostname == cid[:12] and live is running and message == ''
                and all(flag is False for flag in (oom, restarting, paused, dead, privileged, auto, publish))
                and type(pid) is int and type(restarts) is int and restarts >= 0
                and type(code) is int and code == 0 and type(retries) is int and retries == 0
                and policy == ('no' if returned else 'unless-stopped') and not pid_mode and not init and bindings in (None, {})
                and all(value is None for value in (ports or {}).values())
                and cmd == ['sh', 'scripts/with-backend-control-ownership.sh', 'sh', 'scripts/start-backend.sh']
                and build == terminal['buildId'] and commit == terminal['commit'])
        env = dict(item.split('=', 1) for item in entries)
        require(len(env) == len(entries) and env['APP_COMMIT'] == commit and env['BACKEND_RUNTIME_ROLE'] == 'erp-api'
                and env['ERP_API_IMAGE'] == image and env['ERP_API_BUILD_ID'] == build
                and env['ERP_API_WORKER_SHA256'] == configured_worker and env['ERP_API_EDGE_IPV4'] == terminal['edgeAddress']
                and env['SABALAN_DATABASE_TRANSPORT'] == 'native-postgres-v1'
                and 'BIOMETRIC_WORKSTATION_REGISTRY_DIR' not in env)
        # This original carrier predates the shared registry mount.
        required = {_TARGET: ('volume', str(_DIRECTORY), False),
                    _TARGET + '/erp-api/' + slot: ('bind', str(directory), True),
                    '/run/sabalan-api-grants': ('bind', str(file.parent), False),
                    host.PG_SOCKET: ('bind', host.PG_SOCKET, False)}
        seen = set()
        for mount in mounts:
            dest = mount['Destination']
            require(dest not in seen and not (dest + '/').startswith('/run/sabalan-biometric-registry/'))
            seen.add(dest)
            if dest in required:
                kind, source, writable = required[dest]
                require(mount['Type'] == kind and mount['Source'] == source and mount['RW'] is writable
                        and (dest != _TARGET or mount['Name'] == _VOLUME))
            else:
                require(not any(dest.startswith(path + '/') for path in required))
        require(set(required) <= seen)
        if running:
            require(status == 'running' and pid > 1 and health == 'healthy' and restarts == 0
                    and lower <= _nanos(birth) <= time.time_ns()
                    and finish in (stopped[16], '0001-01-01T00:00:00Z')
                    and set(networks) == {'sabalanerp_app_network'}
                    and service in networks['sabalanerp_app_network']['Aliases']
                    and _same_json(row[19:32] + row[34:], stopped[19:32] + stopped[34:]))
        elif returned:
            require(_same_json(row[:18], returned))
        else:
            require(status == 'exited' and pid == 0 and birth == initial[15] and restarts == initial[17]
                    and 0 < _nanos(birth) < _nanos(finish) <= time.time_ns())
        return row

    def grant_directory():
        host.trusted(file.parent, True)
        info = file.parent.lstat()
        require(not info.st_mode & 0o077)
        return info.st_dev, info.st_ino

    def published():
        require(grant_directory() == source)
        value, stamp = _private(host, file, 0o600, 16384)
        require(_same_json(value, grant) and stamp[1] == hashlib.sha256(host.owner.encode(grant)).digest())
        host.owner.verify_api_rebind(value, active, slot, api['image'], container[:12])
        return stamp

    def before_start():
        boundary()
        require(worker() == identity and grant_directory() == source and _same_json(inspect(False), stopped)
                and host.owner.assert_closed(directory) == (terminal, raw))
        boundary()

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                and os.geteuid() == os.getegid() == 0 and type(deadline) is float
                and 0 < deadline - time.monotonic() <= 900 and callable(verify_runtime)
                and callable(worker.observe_pair))
        parent, held, host = os.getpid(), lock.check(), observer()
        original, armed, database = deepcopy((session, pin, observed))
        fleet = armed['fleet']
        fixed = {'backend', 'frontend', 'frontend-green', 'nginx', 'erp-release-edge'}
        service, = set(fleet) - fixed
        api = fleet[service]
        slot, container = api['slot'], api['container']
        initial = deepcopy(baseline[0][service])
        returned = _returned_row(api, initial)
        from erp_sms_restored_surroundings import _pre_restore_claims
        old_worker = baseline[2][0]
        _, old_api = _pre_restore_claims(armed, baseline)
        require(returned or 'closedCandidate' not in armed)
        require(original['phase'] == 'ROLLBACK_STARTED' and original['bootstrap'] is False
                and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
                and re.fullmatch(RELEASE, original['deploymentId'])
                and original['deploymentId'] == 'deploy-' + original['releaseId']
                and original['rollbackReleaseSet']['backend'] == fleet['backend']['image']
                and fixed <= set(fleet) and len({item['container'] for item in fleet.values()}) == 6
                and old_worker == armed['activeSha256']
                and re.fullmatch('[a-f0-9]{64}', slot) and service == 'backend-api-' + slot[:48]
                and re.fullmatch('sha256:[a-f0-9]{64}', api['image']))
        boundary()
        identity = worker()
        namespace, active = identity
        directory = _DIRECTORY / 'erp-api' / slot
        name = 'deployment-runtime-native.json'
        host.trusted(directory / name)
        terminal, raw = host.owner.assert_closed(directory)
        require(raw == host.owner.encode(terminal))
        host.verify_old_namespace(directory)
        host.trusted(_DIRECTORY / name)
        claim, encoded = host.owner.read_state(_DIRECTORY / name)
        require(encoded == host.owner.encode(claim) and namespace == claim['namespace'])
        file, grant, check = _restored_binding(host, armed, database, service, old_api, terminal, claim, active)
        configured_worker = old_worker if returned else configured_retained_worker(container, old_api, old_worker)
        source = grant_directory()
        stopped = inspect(False)
        before_start()
        # A previous attempt is not permission to replay the start.
        require(not os.path.lexists(file))
        host.publish(file, grant)
        stamp = published()
        before_start()
        require(published() == stamp)
        boundary()
        lower = time.time_ns()
        archive = directory / 'deployment-runtime-history' / (hashlib.sha256(raw).hexdigest() + '.json')
        pinned = None
    except Exception:
        raise RuntimeError(error) from None

    def claims():
        nonlocal pinned
        boundary()
        require(worker.observe_pair() == identity and published() == stamp)
        row = inspect(True)
        verify_start(row)
        host.trusted(archive)
        require(host.owner.assert_closed(archive.parent, archive.name) == (terminal, raw))
        host.trusted(directory / name)
        current, encoded = host.owner.read_state(directory / name)
        require(encoded == host.owner.encode(current))
        actor = check(current)
        pid = row[7]
        require(container in Path(f'/proc/{pid}/cgroup').read_text())
        host.verify_guardian(pid, current)
        host.verify_fd9(directory, pid, current)
        boundary()
        require(pinned is None or (_same_json(pinned[0], row) and pinned[1] == actor))
        pinned = row, actor
        return identity, actor

    def read_pair():
        nonlocal pinned
        try:
            require(pinned is not False and verify_runtime(claims) is None and pinned)
            boundary()
            return identity, pinned[1]
        except Exception:
            pinned = False
            raise RuntimeError(error) from None

    verify_start = _bind_start(read_pair)
    return container, read_pair
