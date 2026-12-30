"""Observe original or independently recreated, never-started rollback readers."""

from copy import deepcopy
import json
import os
import re
import time

from erp_native_release import ROOT, observer
from erp_release_operator import require
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY, _checkpoint_marker
from erp_sms_drain import _FORMAT, _nanos, _retired_postgres
from erp_sms_drain_readback import _stopped_fleet
from erp_sms_lease import _private
from native_advisory import InheritedHost
from native_source import _docker


def _rollback_census(*, lock, guard, session, identity, pin, baseline, started, deadline, returned=None):
    """Borrow before_signal() and facts[0] from the original owner.

    Bind before _rollback_lease. Call the returned
    observation once after that lease's transition readback. The owner
    separately checks the journal, SQL quiet and public maintenance.
    """
    error = 'ERP_SMS_ROLLBACK_CENSUS_HOLD'

    def check():
        require(os.getpid() == parent and lock.check() == held and time.monotonic() < deadline
                and _same_json(session, original) and identity == database and pin == armed
                and guard() is None and lock.check() == held and time.monotonic() < deadline)

    def inventory():
        check()
        compare_inventory(expected)
        check()

    def compare_inventory(allowed):
        # _stopped_fleet pins all six observations, but its ps filter only
        # covers running containers. Reject extra created or exited readers too.
        ids = _docker('ps', '--all', '--quiet', '--no-trunc', '--filter',
                      'label=com.docker.compose.project=sabalanerp').decode('ascii').splitlines()
        require(sorted(ids) == allowed and _retired_postgres(postgres) == retired)
        for role, item in fleet.items():
            raw = _docker('inspect', '--type=container', '--format', _FORMAT, item['container'])
            require(0 < len(raw) <= 4096)
            row = json.loads(raw)
            prior = initial[role]
            if returned is not None and role in ('backend', api):
                from erp_sms_restored_surroundings import _returned_row
                require(_same_json(row, _returned_row(item, prior)))
                continue
            require(len(row) == 18 and row[0] == item['container'] and row[1] == item['image']
                    and row[4] == role and _same_json(row[:6], prior[:6])
                    and row[15] == prior[15] and row[17] == prior[17])
            if role in ('nginx', 'erp-release-edge'):
                require(_same_json(row, prior[:18]))
            else:
                require(row[6] == 'exited' and row[10] is False and row[7] == row[8] == 0
                        and 0 < _nanos(row[15]) <= start <= _nanos(row[16]) <= time.time_ns())
        host.owner.assert_api_fleet_closed(_DIRECTORY)
        # The API's Worker reference alone cannot identify the drained API.
        for directory, digest in ((_DIRECTORY, worker_hash), (_DIRECTORY / 'erp-api' / slot, api_hash)):
            claim, raw = host.owner.assert_closed(directory)
            require(claim and claim['activeClaimSha256'] == digest and host.owner.encode(claim) == raw
                    and claim['initialDatabase']['oid'] == database['databaseOid']
                    and claim['clusterIdentifier'] == database['systemIdentifier']
                    and type(claim['nativeStatus']) is int and claim['nativeStatus'] == 0)
            if returned is not None:
                from erp_sms_restored_surroundings import _prior_active
                prior = _prior_active(host.owner, claim, digest)
                if directory == _DIRECTORY:
                    host.owner.verify_standalone(prior, host=host.PG_SOCKET)
                else:
                    require(prior['role'] == 'erp-api' and prior['workerSha256'] == worker_hash)

    def returned_state():
        from erp_sms_checkpoint_marker import _TARGET, _VOLUME
        stamp = _private(host, _DIRECTORY / 'deployment-maintenance.json', 0o600, 8192)[1]
        rows = []
        for role in ('backend', api):
            item = fleet[role]
            projection = _FORMAT[:-1] + ',{{json .Mounts}},{{json .HostConfig.RestartPolicy}},{{json .Config.Image}}]'
            raw = _docker('inspect', '--type=container', '--format', projection, item['container'])
            require(0 < len(raw) <= 65536)
            row = json.loads(raw)
            require(_same_json(row[:18], item['returnedRow']) and row[20] == item['image']
                    and _same_json(row[19], {'Name': 'no', 'MaximumRetryCount': 0}))
            main, = [mount for mount in row[18] if mount['Destination'] == _TARGET or mount.get('Name') == _VOLUME]
            require(main['Type'] == 'volume' and main['Destination'] == _TARGET and main['Name'] == _VOLUME
                    and main['Source'] == str(_DIRECTORY) and main['RW'] is (role == 'backend')
                    and not any((mount['Destination'] + '/').startswith('/run/sabalan-biometric-registry/')
                                for mount in row[18]))
            rows.append(raw)
        return stamp, rows

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and callable(guard)
                and type(deadline) is float and 0 < deadline - time.monotonic() <= 900
                and (session['phase'] == 'MUTATION_STARTED' if returned is None else
                     session['phase'] in ('MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED')))
        parent, held, host = os.getpid(), lock.check(), observer()
        original, database, armed = deepcopy((session, identity, pin))
        initial, _, (worker_hash, api_hash) = deepcopy(baseline)
        start = _nanos(started)
        fleet = deepcopy(returned['fleet']) if returned is not None else armed['fleet']
        fixed = {'backend', 'frontend', 'frontend-green', 'nginx', 'erp-release-edge'}
        api, = set(fleet) - fixed
        slot = fleet[api]['slot']
        require(fixed <= set(fleet) == set(initial) and re.fullmatch('[a-f0-9]{64}', slot)
                and api == 'backend-api-' + slot[:48] and worker_hash == armed['activeSha256']
                and worker_hash != api_hash and re.fullmatch('[a-f0-9]{64}', api_hash))
        check()
        if returned is None:
            marker = _checkpoint_marker(lock=lock, session=session, pin=pin, phase='MUTATION_STARTED')
            stopped = _stopped_fleet(lock=lock, blocked=session, identity=identity, pin=pin,
                                     started=started, phase='MUTATION_STARTED')
        else:
            pinned = returned_state()

            def stopped():
                require(returned_state() == pinned)
                compare_inventory(expected)

            def marker():
                stopped()
                host.probe_ingress(True)
        postgres = original['rollbackReleaseSet']['postgres']
        retired = _retired_postgres(postgres)
        expected = sorted([retired[0], *(item['container'] for item in fleet.values())])
        require(len(set(expected)) == 7)
        inventory()
        marker()
        stopped()
        check()
        used = False
    except Exception:
        raise RuntimeError(error) from None

    def readback():
        nonlocal used
        try:
            require(not used)
            used = True
            check()
            # The old marker callback also pins the old session inode. Only
            # reuse the fleet witness, which pins the marker independently.
            active = ROOT / 'reports/deploy/active-deployment-session.json'
            current, stamp = _private(host, active, 0o600, 1024**2)
            require(_same_json(current, dict(original, phase='ROLLBACK_STARTED')))
            stopped()
            inventory()
            host.probe_ingress(True)
            stopped()
            require(_private(host, active, 0o600, 1024**2)[1] == stamp)
            check()

            def closed():
                # No access to the application DB while its pin is changing.
                # The exchange owner checks SQL and the original holder.
                require(os.getpid() == parent and lock.check() == held and time.monotonic() < deadline)
                stopped()
                ids = _docker('ps', '--all', '--quiet', '--no-trunc', '--filter',
                              'label=com.docker.compose.project=sabalanerp').decode('ascii').splitlines()
                require(sorted(ids) == expected and _retired_postgres(postgres) == retired)
                host.probe_ingress(True)
                stopped()
                require(_private(host, active, 0o600, 1024**2)[1] == stamp
                        and lock.check() == held and time.monotonic() < deadline)

            marker_path = _DIRECTORY / 'deployment-maintenance.json'
            marker_stamp = _private(host, marker_path, 0o600, 8192)[1]

            def during_exchange(cid):
                # The caller independently authenticates the live control child
                # before and after this census. Never use the changing DB here.
                require(re.fullmatch('[a-f0-9]{64}', cid) and cid not in expected)
                require(os.getpid() == parent and lock.check() == held and time.monotonic() < deadline)
                compare_inventory(sorted([*expected, cid]))
                if returned is not None:
                    require(returned_state() == pinned)
                host.probe_ingress(True)
                require(_private(host, marker_path, 0o600, 8192)[1] == marker_stamp
                        and _private(host, active, 0o600, 1024**2)[1] == stamp
                        and lock.check() == held and time.monotonic() < deadline)

            closed()
            return closed, during_exchange
        except Exception:
            raise RuntimeError(error) from None

    def verify():
        inventory()
        marker()
        stopped()
        check()

    readback.verify = verify
    return readback


def _returned_carriers(session, pin, reply, suffix, staged, inventory, reference):
    """Bind the owner-only result to the exact appended journal and original images."""
    phase = session['phase']
    require(phase in ('MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED')
            and len(suffix) == 4 and all(event['phase'] == phase for event in suffix)
            and [event['event'] for event in suffix] == [
                'biometric-enrolled-return-prepared', 'biometric-enrolled-reader-created',
                'biometric-enrolled-reader-created', 'biometric-enrolled-return-completed'])
    prepared, worker, api, completed = suffix
    decision = prepared['details']['decisionSha256']
    common = dict(inventorySha256=inventory, recoveryReference=reference, decisionSha256=decision)
    require(all(re.fullmatch('[a-f0-9]{64}', value) for value in (*common.values(), completed['hash']))
            and _same_json(prepared['details'], dict(common, stagedIds=staged)))
    items = reply['carriers']
    require(type(items) is list and len(items) == 2 and _same_json(reply, dict(
        format='sabalan-enrolled-rollback-carriers/v1', deploymentId=session['deploymentId'],
        releaseId=session['releaseId'], targetCommit=session['targetCommit'], phase=phase,
        inventorySha256=inventory, recoveryReference=reference, journalAnchor=completed['hash'], carriers=items)))
    runtime = deepcopy(pin)
    fleet = runtime['fleet']
    service, = (name for name in fleet if name.startswith('backend-api-'))
    require(service == 'backend-api-' + fleet[service]['slot'][:48]
            and fleet['backend']['image'] == session['rollbackReleaseSet']['backend'] != session['controlImage'])
    used = {value['container'] for value in fleet.values()}
    require(len(staged) == len(set(staged)) == 2 and not used.intersection(staged))
    used.update(staged)
    created = []
    zero = '0001-01-01T00:00:00Z'
    for role, event, item in zip(('backend', service), (worker, api), items, strict=True):
        prior, cid = fleet[role], item['id']
        require(re.fullmatch('[a-f0-9]{64}', cid) and cid not in used
                and re.fullmatch('sha256:[a-f0-9]{64}', prior['image']))
        data = dict(service=role, originalId=prior['container'], id=cid, image=prior['image'])
        row = [cid, prior['image'], '/sabalanerp-' + role + '-1', 'sabalanerp', role, 'False', 'created',
               0, 0, False, False, False, False, False, '', zero, zero, 0]
        require(_same_json(event['details'], data) and _same_json(item, dict(data, row=row)))
        prior.update(container=cid, returnedRow=row, originalId=data['originalId'])
        created.append(cid)
        used.add(cid)
    require(_same_json(completed['details'], dict(common, createdIds=created)))
    return runtime


def _return_enrolled(*, session, pin, history, pair, seal, initialized, dispatch, quiet, guard):
    """Call the sole enrollment owner only for the original never-started pair."""
    phase = session['phase']
    require(phase in ('MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED'))
    guard()
    quiet()
    staged = pair()
    require(type(staged) is list and len(set(staged)) == len(staged) == 2
            and all(re.fullmatch('[a-f0-9]{64}', value) for value in staged))
    inventory, reference, operation, accept = history.enrolled(phase)
    pinned = seal()
    require(pinned == initialized)
    (pointer, _), (prepared, _) = pinned
    require(_same_json(pointer, dict(generation=1, recoveryReference=reference))
            and prepared['operationId'] == operation and prepared['reference'] == reference)

    def verify():
        require(seal() == pinned)

    guard()
    require(pair() == staged)
    quiet()
    verify()
    result = dispatch()
    verify()
    quiet()
    guard()
    suffix, check = accept()
    runtime = _returned_carriers(session, pin, result, suffix, staged, inventory, reference)
    check(phase)
    return runtime, verify, check
