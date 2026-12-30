"""Observe the original stopped readers across the pre-enrollment rollback cut."""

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


def _rollback_census(*, lock, guard, session, identity, pin, baseline, started, deadline):
    """Borrow before_signal() and facts[0] from this owner, before reader replacement.

    Bind in MUTATION_STARTED before _rollback_lease. Call the returned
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
            require(len(row) == 18 and row[0] == item['container'] and row[1] == item['image']
                    and row[4] == role and _same_json(row[:6], prior[:6])
                    and row[15] == prior[15] and row[17] == prior[17])
            if role in ('nginx', 'erp-release-edge'):
                require(_same_json(row, prior[:18]))
            else:
                require(row[6] == 'exited' and row[10] is False and row[7] == row[8] == 0
                        and 0 < _nanos(row[15]) <= start <= _nanos(row[16]) <= time.time_ns())
        # The API's Worker reference alone cannot identify the drained API.
        for directory, digest in ((_DIRECTORY, worker_hash), (_DIRECTORY / 'erp-api' / slot, api_hash)):
            claim, raw = host.owner.assert_closed(directory)
            require(claim and claim['activeClaimSha256'] == digest and host.owner.encode(claim) == raw)

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and callable(guard)
                and type(deadline) is float and 0 < deadline - time.monotonic() <= 900
                and session['phase'] == 'MUTATION_STARTED')
        parent, held, host = os.getpid(), lock.check(), observer()
        original, database, armed = deepcopy((session, identity, pin))
        initial, _, (worker_hash, api_hash) = deepcopy(baseline)
        start = _nanos(started)
        fleet = armed['fleet']
        fixed = {'backend', 'frontend', 'frontend-green', 'nginx', 'erp-release-edge'}
        api, = set(fleet) - fixed
        slot = fleet[api]['slot']
        require(fixed <= set(fleet) == set(initial) and re.fullmatch('[a-f0-9]{64}', slot)
                and api == 'backend-api-' + slot[:48] and worker_hash == armed['activeSha256']
                and worker_hash != api_hash and re.fullmatch('[a-f0-9]{64}', api_hash))
        check()
        marker = _checkpoint_marker(lock=lock, session=session, pin=pin, phase='MUTATION_STARTED')
        stopped = _stopped_fleet(lock=lock, blocked=session, identity=identity, pin=pin,
                                 started=started, phase='MUTATION_STARTED')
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
                host.probe_ingress(True)
                require(_private(host, marker_path, 0o600, 8192)[1] == marker_stamp
                        and _private(host, active, 0o600, 1024**2)[1] == stamp
                        and lock.check() == held and time.monotonic() < deadline)

            closed()
            return closed, during_exchange
        except Exception:
            raise RuntimeError(error) from None

    return readback
