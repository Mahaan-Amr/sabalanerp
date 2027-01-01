"""Read-only native Maintenance marker observation before the SMS checkpoint."""
from copy import deepcopy
from datetime import datetime
import json
import os
from pathlib import Path
import re

from erp_native_release import RELEASE, ROOT, observer
from erp_release_operator import require
from erp_sms_lease import _private
from native_advisory import InheritedHost
from native_source import _docker


_VOLUME = 'sabalanerp_recovery_coordination'
_DIRECTORY = Path('/var/lib/docker/volumes') / _VOLUME / '_data'
_TARGET = '/app/recovery-coordination'
# Project only identity, lifetime and mount facts. Never retrieve Config.Env.
_FORMAT = """[{{json .Id}},{{json .Image}},{{json .Name}},
{{json (index .Config.Labels "com.docker.compose.project")}},
{{json (index .Config.Labels "com.docker.compose.service")}},
{{json .State.Status}},{{json .State.Running}},{{json .State.Pid}},
{{json .State.ExitCode}},{{json .State.OOMKilled}},{{json .State.Restarting}},
{{json .State.Paused}},{{json .State.Dead}},{{json .State.StartedAt}},
{{json .State.FinishedAt}},{{json .RestartCount}},{{json .Mounts}}]""".replace('\n', '')


def _inspect_carriers(ids, projection, limit):
    """One Docker invocation per sample. Preserve each raw line and reject partial output."""
    require(0 < len(ids) <= 6 and len(set(ids)) == len(ids)
            and all(re.fullmatch('[a-f0-9]{64}', cid) for cid in ids))
    data = _docker('inspect', '--type=container', '--format', projection, *ids)
    require(data.endswith(b'\n') and len(data) <= len(ids) * limit)
    lines = data.splitlines(keepends=True)
    require(len(lines) == len(ids))
    for cid, raw in zip(ids, lines):
        require(0 < len(raw) <= limit and raw.endswith(b'\n'))
        row = json.loads(raw)
        require(type(row) is list and row and row[0] == cid)
    return lines


def _checkpoint_marker(*, lock, session, pin, phase='SERVICES_DRAINED', enrolled_worker=None,
                       bind_candidate=False):
    """Borrow the original armed fleet pin and drained session under FD9.

    The owner separately checks the database lease, full drain, external
    HTTPS boundary and protected configuration. Return only a recheck.
    """
    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
                and os.geteuid() == os.getegid() == 0 and type(session) is dict and type(pin) is dict)
        held = lock.check()
        original, fleet = deepcopy((session, pin['fleet']))
        operation = original['deploymentId']
        require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + original['releaseId']
                and phase in ('TRAFFIC_BLOCKED', 'SERVICES_DRAINED', 'LOCAL_CHECKPOINT_VERIFIED',
                              'REMOTE_CHECKPOINT_VERIFIED', 'MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED')
                and original['phase'] == phase and original['bootstrap'] is False
                and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
                and re.fullmatch('[a-f0-9]{40}', original['targetCommit']))
        # Only the migration transition readback can supply the newly
        # created ID. Never edit the original inventory or borrow its ID.
        enrolled = enrolled_worker is not None
        require(not bind_candidate or (enrolled and phase == 'RELEASE_STARTED'))
        if enrolled:
            require(phase in ('MIGRATIONS_APPLIED', 'RELEASE_STARTED') and callable(enrolled_worker))
            replacement = enrolled_worker()
            require(re.fullmatch('[a-f0-9]{64}', replacement)
                    and all(replacement != row['container'] for row in fleet.values()))
        roles = ('nginx', 'backend')
        for role in roles:
            require(re.fullmatch('[a-f0-9]{64}', fleet[role]['container'])
                    and re.fullmatch('sha256:[a-f0-9]{64}', fleet[role]['image'])
                    and fleet[role]['image'] == original['rollbackReleaseSet'][role])
        host = observer()
        active = ROOT / 'reports/deploy/active-deployment-session.json'

        def files():
            require(lock.check() == held and session == original and pin['fleet'] == fleet)
            current, active_pin = _private(host, active, 0o600, 1024**2)
            require(current == original and current['bootstrap'] is False)
            host.trusted(_DIRECTORY, True)
            directory = _DIRECTORY.lstat()
            marker, marker_pin = _private(host, _DIRECTORY / 'deployment-maintenance.json', 0o600, 8192)
            require(set(marker) == {'deploymentId', 'releaseId', 'message', 'activatedAt'}
                    and marker['deploymentId'] == operation and marker['releaseId'] == original['releaseId']
                    and type(marker['message']) is str and marker['message']
                    and re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z',
                                     marker['activatedAt']))
            datetime.strptime(marker['activatedAt'], '%Y-%m-%dT%H:%M:%S.%fZ')
            require(lock.check() == held)
            return active_pin, directory.st_dev, directory.st_ino, marker_pin

        def carriers(candidate=None, *, vacant=False):
            observed = []
            selected = ('nginx',) if vacant else roles
            ids = tuple((candidate if candidate is not None else replacement)
                        if enrolled and role == 'backend' else fleet[role]['container'] for role in selected)
            for role, raw in zip(selected, _inspect_carriers(ids, _FORMAT, 1024**2)):
                item = fleet[role]
                staged = enrolled and role == 'backend'
                replacing = staged and candidate is not None
                container = candidate if replacing else replacement if staged else item['container']
                expected_image = original['controlImage'] if replacing else item['image']
                require(0 < len(raw) <= 1024**2)
                (cid, image, name, project, service, status, running, pid, code, oom,
                 restarting, paused, dead, started, finished, restarts, mounts) = json.loads(raw)
                require((cid, image, name, project, service) ==
                        (container, expected_image, '/sabalanerp-' + role + '-1', 'sabalanerp', role)
                        and all(flag is False for flag in (oom, restarting, paused, dead))
                        and type(pid) is int and type(restarts) is int and restarts >= 0)
                if role == 'nginx':
                    require(status == 'running' and running is True and pid > 1)
                elif staged:
                    require(status == 'created' and running is False and pid == 0 and type(code) is int
                            and code == restarts == 0 and started == finished == '0001-01-01T00:00:00Z')
                    registry, = [m for m in mounts if m['Destination'] == '/run/sabalan-biometric-registry'
                                 or m['Destination'].startswith('/run/sabalan-biometric-registry/')]
                    require(registry['Type'] == 'bind' and registry['RW'] is False
                            and registry['Destination'] == '/run/sabalan-biometric-registry'
                            and registry['Source'] == '/var/lib/sabalanerp/biometric-registry'
                            and registry['Propagation'] == 'rprivate')
                else:
                    require(status == 'exited' and running is False and pid == 0 and type(code) is int and code == 0)
                mount, = [m for m in mounts if m['Destination'] == _TARGET
                          or m['Destination'].startswith(_TARGET + '/') or m.get('Name') == _VOLUME]
                require(mount['Destination'] == _TARGET and mount['Type'] == 'volume'
                        and mount['Name'] == _VOLUME and mount['Source'] == str(_DIRECTORY)
                        and mount['RW'] is (role == 'backend'))
                observed.append((cid, pid, started, finished, restarts, mount))
            return observed

        baseline = files()
        original_carriers = carriers()
        failed = False

        def recheck():
            nonlocal failed
            require(not failed)
            failed = True
            try:
                require(files() == baseline and carriers() == original_carriers and files() == baseline)
                host.probe_ingress(True)
                require(files() == baseline and carriers() == original_carriers and files() == baseline)
                if enrolled:
                    require(enrolled_worker() == replacement)
                failed = False
            except Exception:
                raise ValueError('ERP_SMS_CHECKPOINT_MARKER_UNPROVEN') from None

        def check_files():
            nonlocal failed
            require(not failed and phase == 'MUTATION_STARTED')
            failed = True
            require(files() == baseline)
            failed = False

        recheck()
        if not bind_candidate:
            recheck.check_files = check_files
            return recheck

        bound = None

        def vacant_marker():
            nonlocal failed
            require(not failed and bound is None)
            failed = True
            require(files() == baseline and carriers(vacant=True) == original_carriers[:1])
            host.probe_ingress(True)
            require(files() == baseline and carriers(vacant=True) == original_carriers[:1]
                    and files() == baseline)
            failed = False

        def candidate_marker(container):
            nonlocal failed, bound
            require(not failed)
            failed = True
            require(re.fullmatch('[a-f0-9]{64}', container) and container != replacement
                    and all(container != item['container'] for item in fleet.values())
                    and original['controlImage'] != fleet['backend']['image']
                    and files() == baseline)
            observed = carriers(container)
            # Keep the original Nginx lifetime and the very same shared marker
            # mount. Only the never-started Worker's ID and image may change.
            require(observed[0] == original_carriers[0] and observed[1][1:] == original_carriers[1][1:]
                    and (bound is None or bound == observed))
            host.probe_ingress(True)
            require(files() == baseline and carriers(container) == observed and files() == baseline)
            bound = observed
            failed = False

        return recheck, vacant_marker, candidate_marker
    except Exception:
        raise ValueError('ERP_SMS_CHECKPOINT_MARKER_UNPROVEN') from None
