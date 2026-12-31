"""Observe the original standalone Worker across a finalized Paper restore."""

from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import time

from native_advisory import InheritedHost
from native_source import _docker
from erp_native_release import RELEASE, ROOT, STATE, observer
from erp_release_operator import require
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY, _TARGET, _VOLUME
from erp_sms_drain import _held, _nanos, _stopped
from erp_sms_lease import _private, _unique
from erp_sms_restored_surroundings import _bind_start, _prior_active, _restored_surroundings, _returned_row
from erp_sms_worker_observation import _WORKER


def _restored_worker(*, lock, session, pin, observed, facts, holder, proof, guard, deadline,
                     baseline, closed, verify_runtime):
    """Bind after finalized() while the original container is still stopped.

    Pass the rollback session, original fleet pin and holder proof, the
    post-finalize native identity and owner guard (not the stopped census).
    Supply the original before_signal baseline, finalized stopped census and
    the verify_runtime closure from finalize_check. Read only after health
    succeeds and before any API starts. This returns the observed namespace
    and ACTIVE digest. It does not start a carrier or approve a grant.
    """
    error = 'ERP_SMS_RESTORED_WORKER_UNPROVEN'

    def boundary(pair=False):
        require(os.getpid() == parent and lock.check() == held and time.monotonic() < deadline
                and holder.poll() is None and guard() is None and _same_json(session, rollback)
                and pin == armed and observed == database
                and _private(host, receipt, 0o400, 4096) == original_proof)
        current, stamp = _private(host, active, 0o600, 1024**2)
        marker, marker_pin = _private(host, _DIRECTORY / 'deployment-maintenance.json', 0o600, 8192)
        certificate, restore_pin = _private(host, _DIRECTORY / 'deployment-protected-catalog-restore.json',
                                            0o600, 1024**2)
        state, state_pin = _private(host, _DIRECTORY / 'state.json', 0o600, 8192)
        require(_same_json(current, rollback) and marker['deploymentId'] == operation
                and marker['releaseId'] == rollback['releaseId']
                and state == dict(mode='NORMAL', updatedAt=state['updatedAt'])
                and 0 < _nanos(state['updatedAt']) <= time.time_ns()
                and 'pending-restore.json' not in os.listdir(_DIRECTORY)
                and certificate['operationId'] == 'rollback-' + operation
                and certificate['database'] == dict(source, oid=database['databaseOid'])
                and certificate['source']['database'] == source and certificate['source']['receiptSha256'] == paper
                and re.fullmatch('[a-f0-9]{64}', certificate['checkpointSha256']))
        hold = _held(host, release, operation, image, source)
        if pair:
            fleet = _DIRECTORY / 'erp-api'
            role, = [name for name in armed['fleet'] if name.startswith('backend-api-')]
            slot = armed['fleet'][role]['slot']
            require(fleet.resolve(strict=True) == fleet and (fleet / slot).is_dir())
            for item in fleet.iterdir():
                require(item.resolve(strict=True) == item and re.fullmatch('[a-f0-9]{64}', item.name))
                if item.name != slot:
                    host.owner.assert_closed(item)
        else:
            host.owner.assert_api_fleet_closed(_DIRECTORY)
        require(holder.poll() is None and lock.check() == held and time.monotonic() < deadline)
        return (certificate['checkpointSha256'], stamp, marker_pin, restore_pin, hold), state_pin, state['updatedAt']

    def inspect():
        ids = _docker('ps', '--all', '--quiet', '--no-trunc', '--filter', 'label=com.docker.compose.project=sabalanerp',
                      '--filter', 'label=com.docker.compose.service=backend').decode('ascii').splitlines()
        require(ids == [container])
        raw = _docker('inspect', '--type=container', '--format', _WORKER, container)
        require(0 < len(raw) <= 65536)
        row = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)
        require(row[:6] == [container, image, '/sabalanerp-backend-1', 'sabalanerp', 'backend', 'False']
                and row[20] == release['commit']
                and row[21] == ['sh', 'scripts/with-backend-control-ownership.sh', 'sh', 'scripts/start-backend.sh'])
        mount, = [m for m in row[22] if m.get('Name') == _VOLUME or m['Destination'] == _TARGET
                  or m['Destination'].startswith(_TARGET + '/')]
        require(mount['Type'] == 'volume' and mount['RW'] is True and mount['Name'] == _VOLUME
                and mount['Source'] == str(_DIRECTORY) and mount['Destination'] == _TARGET)
        env = dict(item.split('=', 1) for item in row[24:])
        require(len(env) == len(row[24:]) and env.get('BACKEND_RUNTIME_ROLE', 'standalone') == 'standalone'
                and env['APP_COMMIT'] == release['commit'] and env['DEPLOYMENT_RELEASE_ID'] == release['release']
                and env['DEPLOYMENT_APPLICATION_TOPOLOGY'] == 'erp-only'
                and env['SABALAN_DATABASE_TRANSPORT'] == 'native-postgres-v1')
        return row

    def observe(pair=False):
        # Standalone startup may republish NORMAL without a pending journal.
        # Pin that publication separately for the entire running lifetime.
        lifetime = surroundings(pair)
        fixed, running_state, updated = boundary(pair)
        require(fixed == initial)
        row = inspect()
        verify_start(row)
        process = row[7]
        require(lifetime == (process, row[15], 'healthy') and row[18] == lifetime[2]
                and _same_json(row[19:], stopped[19:]) and row[6] == 'running'
                and type(process) is int and process > 1 and type(row[8]) is int and row[8] == 0
                and row[10] is True and all(row[i] is False for i in (9, 11, 12, 13)) and row[14] == ''
                and latest_stop < _nanos(row[15]) <= time.time_ns() and type(row[17]) is int and row[17] == 0)
        if running_state != stopped_state:
            # JS timestamps have millisecond resolution. Both the publication
            # and the inode must belong to this startup interval.
            require(_nanos(row[15]) <= running_state[0][4] <= time.time_ns()
                    and _nanos(row[15]) // 10**6 <= _nanos(updated) // 10**6)
        host.trusted(history, True)
        host.trusted(history / archive)
        require(host.owner.assert_closed(history, archive) == (terminal_claim, terminal))
        host.trusted(claim_file)
        claim, raw = host.owner.read_state(claim_file)
        host.owner.verify_standalone(claim, host=host.PG_SOCKET)
        require(raw == host.owner.encode(claim) and claim['namespace'] != previous['namespace']
                and claim['guardian']['bootId'] == previous['guardian']['bootId']
                and claim['guardian']['pidNamespace'] != previous['guardian']['pidNamespace']
                and claim == dict(format=previous['format'], phase='ACTIVE', role='standalone',
                                  instanceId=claim['instanceId'], namespace=claim['namespace'],
                                  guardian=claim['guardian'], previousSha256=terminal_digest,
                                  clusterIdentifier=database['systemIdentifier'], lock=previous['lock'],
                                  connection=previous['connection'], commandSha256=previous['commandSha256'],
                                  initialDatabase=dict(name='sabalanerp', oid=database['databaseOid'])))
        require(container in Path(f'/proc/{process}/cgroup').read_text())
        host.verify_guardian(process, claim)
        host.verify_fd9(_DIRECTORY, process, claim)
        return row, claim['namespace'], hashlib.sha256(raw).hexdigest(), running_state

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                and os.geteuid() == os.getegid() == 0 and type(deadline) is float
                and 0 < deadline - time.monotonic() <= 900)
        parent, held, host = os.getpid(), lock.check(), observer()
        rollback, armed, database, original_proof = deepcopy((session, pin, observed, proof))
        operation, target = rollback['deploymentId'], rollback['targetCommit']
        started, paper, pid, birth = facts
        release, worker = armed['release'], armed['fleet']['backend']
        container, image = worker['container'], worker['image']
        source = dict(name='sabalanerp', oid=release['oid'], systemIdentifier=release['system'])
        require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + rollback['releaseId']
                and rollback['phase'] == 'ROLLBACK_STARTED' and rollback['bootstrap'] is False
                and rollback['previousApplicationTopology'] == rollback['targetApplicationTopology'] == 'erp-only'
                and re.fullmatch('[a-f0-9]{40}', target) and re.fullmatch('[a-f0-9]{64}', rollback['leaseToken'])
                and re.fullmatch('[a-f0-9]{64}', paper) and re.fullmatch('[a-f0-9]{64}', container)
                and re.fullmatch('sha256:[a-f0-9]{64}', image) and image == rollback['rollbackReleaseSet']['backend']
                and re.fullmatch('[1-9][0-9]{0,9}', source['oid']) and source['oid'] != database['databaseOid']
                and database['database'] == 'sabalanerp' and database['systemIdentifier'] == release['system']
                and database['auth'] == 'scram' and database['peerRole'] == database['operator']
                and original_proof[0] == dict(holder=holder.pid, session=[pid, birth, 'postgres', release['system']]))
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        receipt = STATE / ('edge-advisory-' + operation + '.json')
        claim_file = _DIRECTORY / 'deployment-runtime-native.json'
        history = _DIRECTORY / 'deployment-runtime-history'
        surroundings = _restored_surroundings(lock=lock, session=session, pin=pin, baseline=baseline,
            closed=closed, guard=guard, deadline=deadline)
        initial, stopped_state, stopped_at = boundary()
        returned = _returned_row(worker, baseline[0]['backend'])

        def stopped_lifetime():
            if returned:
                row = inspect()
                require(_same_json(row[:18], returned) and row[19] == image)
                return row[:18]
            return _stopped(container, image, _nanos(started))

        lifetime = stopped_lifetime()
        stopped = inspect()
        host.trusted(claim_file)
        terminal_claim, terminal = host.owner.assert_closed(_DIRECTORY)
        require(terminal_claim and terminal == host.owner.encode(terminal_claim) and terminal_claim['nativeStatus'] == 0
                and type(terminal_claim['nativeStatus']) is int and type(terminal_claim['stoppedBySignal']) is bool)
        from erp_sms_restored_surroundings import _pre_restore_claims
        prior_worker, _ = _pre_restore_claims(armed, baseline)
        if 'closedCandidate' in armed:
            require(returned and hashlib.sha256(terminal).hexdigest() == armed['closedCandidate'][1][0])
        previous = _prior_active(host.owner, terminal_claim, prior_worker)
        host.owner.verify_standalone(previous, host=host.PG_SOCKET)
        require(previous['clusterIdentifier'] == release['system']
                and previous['initialDatabase'] == dict(name='sabalanerp', oid=source['oid']))
        host.verify_old_namespace(_DIRECTORY)
        terminal_digest = hashlib.sha256(terminal).hexdigest()
        archive = terminal_digest + '.json'
        require(boundary() == (initial, stopped_state, stopped_at) and host.owner.assert_closed(_DIRECTORY) == (terminal_claim, terminal)
                and stopped_lifetime() == lifetime and inspect() == stopped)
        require(verify_runtime() is None and closed() is None)
        latest_stop = time.time_ns()
        pinned = None
    except Exception:
        raise RuntimeError(error) from None

    def readback():
        nonlocal pinned
        try:
            def claims():
                nonlocal pinned
                current = observe()
                require(pinned is None or pinned == current)
                pinned = current
                return (current[1:3],)

            # The catalog owner samples the original lease, complete checkpoint,
            # recovery audit and sole allowed SQL namespace between claim reads.
            require(pinned is not False and verify_runtime(claims) is None and pinned)
            return pinned[1:3]
        except Exception:
            pinned = False
            raise RuntimeError(error) from None

    def observe_pair():
        nonlocal pinned
        try:
            require(pinned and observe(pair=True) == pinned)
            return pinned[1:3]
        except Exception:
            pinned = False
            raise RuntimeError(error) from None

    verify_start = _bind_start(readback)
    readback.observe_pair = observe_pair
    readback.accept_browser = surroundings.accept_browser
    return readback
