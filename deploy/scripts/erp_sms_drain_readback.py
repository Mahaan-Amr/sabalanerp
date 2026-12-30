"""Read-only witness around the original, already stopped ERP fleet's drain transition."""
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re

from erp_native_release import RELEASE, ROOT, observer
from erp_release_operator import require
from erp_sms_checkpoint import _same_json
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_drain import _FORMAT, _nanos, _stopped
from erp_sms_lease import _private
from native_advisory import InheritedHost
from native_source import _docker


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
        for role, item in sorted(fleet.items()):
            raw = _docker('inspect', '--type=container', '--format', _FORMAT, item['container'])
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
