"""Readiness of the original restored release while Maintenance still owns ingress."""

import re
import time

from erp_release_operator import require
from erp_sms_gate_owner import _run_native_gates


def _restored_health(*, lock, session, observed, pin, pair, deadline, checkpoint_hash):
    """Consume the paired census returned after both browser starts. Never advance the journal."""
    try:
        require(observed['database'] == 'sabalanerp' and observed['databaseOid'] != pin['release']['oid']
                and observed['systemIdentifier'] == pin['release']['system']
                and session['rollbackReleaseSet']['backend'] == pin['fleet']['backend']['image'])
        require(0 < deadline - time.monotonic() <= 900)
        actors = pair()
        (worker, active), (api, digest) = actors
        require(type(actors) is tuple and worker != api and digest != active != pin['activeSha256']
                and all(re.fullmatch('sabalan-rt-[a-f0-9]{48}', name) for name in (worker, api))
                and all(re.fullmatch('[a-f0-9]{64}', value) for value in (active, digest)))

        def boundary():
            require(time.monotonic() < deadline and pair() == actors and time.monotonic() < deadline)

        verify, retained_reports = _run_native_gates(
            lock=lock, session=session, identity=observed, pin=pin, candidate=pin['fleet']['backend']['container'],
            deadline=deadline, boundary=boundary, checkpoint_hash=checkpoint_hash, mode='ROLLBACK')

        failed = False

        def recheck():
            nonlocal failed
            try:
                require(not failed)
                failed = True
                boundary()
                document = verify()
                boundary()
                failed = False
                return document
            except Exception:
                raise RuntimeError('ERP_SMS_RESTORED_HEALTH_HOLD') from None

        verify()
        boundary()
        return recheck, retained_reports
    except Exception:
        raise RuntimeError('ERP_SMS_RESTORED_HEALTH_HOLD') from None


def _continuity(sample, validate):
    """Bracket closed readiness and refuse reuse after any uncertain observation."""
    initial = sample()
    validate()
    failed = False

    def check():
        nonlocal failed
        require(not failed)
        failed = True
        require(sample() == initial)
        failed = False

    check()
    return check


def _restored_sample(host, fleet, postgres, actors, operation):
    """Compare only facts that must survive removal of maintenance and the lease."""
    import hashlib
    import json
    import os
    from erp_release_operator import BASE
    from erp_sms_checkpoint_marker import _DIRECTORY
    from erp_sms_drain import _FORMAT, _retired_postgres
    from erp_sms_lease import _private, _unique
    from native_source import _docker

    api, = set(fleet) - {'nginx', 'erp-release-edge', 'backend', 'frontend', 'frontend-green'}
    require(len(fleet) == 6 and api.startswith('backend-api-'))
    retired = _retired_postgres(postgres)
    ids = _docker('ps', '--all', '--quiet', '--no-trunc', '--filter',
                  'label=com.docker.compose.project=sabalanerp').decode('ascii').splitlines()
    require(sorted(ids) == sorted([retired[0], *(v['container'] for v in fleet.values())]))
    projection = (_FORMAT[:-1] + ',{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}},'
                  '{{json .NetworkSettings.Networks}}]')
    rows = {}
    for role, item in fleet.items():
        raw = _docker('inspect', '--type=container', '--format', projection, item['container'])
        require(0 < len(raw) <= 65536)
        row = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)
        require(len(row) == 20 and row[:2] == [item['container'], item['image']]
                and row[3:5] == ['sabalanerp', role] and row[6] == 'running'
                and type(row[7]) is int and row[7] > 1
                and row[8:15] == [0, False, True, False, False, False, '']
                and (row[18] == 'healthy' or (row[18] is None and role in ('nginx', 'erp-release-edge'))))
        rows[role] = row
    for role, directory, (namespace, digest) in zip(
            ('backend', api), (_DIRECTORY, _DIRECTORY / 'erp-api' / fleet[api]['slot']), actors, strict=True):
        path = directory / 'deployment-runtime-native.json'
        host.trusted(path)
        claim, raw = host.owner.read_state(path)
        require(claim['phase'] == 'ACTIVE' and claim['namespace'] == namespace
                and hashlib.sha256(raw).hexdigest() == digest)
        pid = rows[role][7]
        host.verify_guardian(pid, claim)
        host.verify_fd9(directory, pid, claim)
        require(host.owner.read_state(path) == (claim, raw))
    require('pending-restore.json' not in os.listdir(_DIRECTORY))
    return (retired, rows,
            _private(host, _DIRECTORY / 'deployment-protected-catalog-restore.json', 0o600, 1024**2),
            _private(host, _DIRECTORY / 'state.json', 0o600, 8192),
            _private(host, BASE / ('transport-hold-' + operation + '.json'), 0o400, 65536))
