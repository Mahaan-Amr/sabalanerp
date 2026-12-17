"""One idle forecast and its fenced remeasurement. No cleanup or release authority."""
import hashlib
import json
import math
import os
from pathlib import Path
import re
import signal
import subprocess

from docker_engine_controller import Supervisor, require
from native_advisory import InheritedHost
from native_checkpoint import _mount, _parse, _REMOTE
import native_owner_bridge as owner
from native_source import DockerSource, _docker


_ENV_FILE = Path('/opt/sabalanerp/deploy/.env.prod')
_SCRIPT = Path(__file__).resolve().with_name('engine-capacity.mjs')
_SHA = '6b9f7d315af86c5b3d68af70047ae600f8347657aaeb13810134dc028162b9d6'
_ENV = {'PATH': '/usr/bin:/bin', 'HOME': '/root', 'LC_ALL': 'C'}


def _digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, allow_nan=False).encode()).hexdigest()


def _forecast():
    require(hashlib.sha256(_SCRIPT.read_bytes()).hexdigest() == _SHA)
    # Helpers inherit the host lock on fd 9. Kill the whole private group on
    # interruption before reaping Node, even if a helper still owns the pipe.
    child = subprocess.Popen(['/usr/bin/node', str(_SCRIPT)], env=_ENV, pass_fds=(9,),
                             stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, start_new_session=True)
    try:
        output, _ = child.communicate(timeout=420)
    except BaseException:
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        finally:
            child.stdout.close()
            child.wait()
        raise
    require(child.returncode == 0 and hashlib.sha256(_SCRIPT.read_bytes()).hexdigest() == _SHA)
    return _parse(output)


def _bytes(value):
    require(type(value) is int and 0 <= value < 2**53)
    return value


def _budget(report, maximum):
    # Reconcile the only exclusion to the ordinary forecast. Preserve both
    # rollback reserves and the full measured copy even for a smaller hard cap.
    engine = report['engineOnly']
    streamed = engine['streamed']
    pg = _bytes(streamed['postgresBytes'])
    require(report['mutationAllowed'] is False and report['reservePercent'] == 5
            and report['runtimeBytes'] == 106242048 and report['walBudgetBytes'] == 134217728
            and pg > report['walBudgetBytes'] and 0 < _bytes(maximum) <= pg)
    copy = pg + report['runtimeBytes']
    extra = _bytes(report['metadataBytes']) + _bytes(report['writableBytes'])
    excluded = _bytes(engine['transferBytesExcluded'])
    required = []
    for key, count in (('production', 2), ('backup', 1)):
        ordinary = report['ordinary'][key]
        base = engine['ordinary'][key]
        row = streamed[key]
        available = _bytes(row['availableBytes'])
        total = _bytes(row['requiredBytes'])
        require(available == base['availableBytes'] == ordinary['availableBytes']
                and 0 < _bytes(base['requiredBytes']) == _bytes(ordinary['requiredBytes'])
                - (excluded if key == 'production' else 0)
                and total == base['requiredBytes'] + math.ceil((count * copy + extra) * 1.05)
                and available > total and _bytes(row['shortfallBytes']) == 0
                and _bytes(row['surplusBytes']) == available - total)
        required.append(total)
    return tuple(required)


def _stat(*args):
    result = subprocess.run(['/usr/bin/stat', *args], env=_ENV, timeout=8,
                            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    require(result.returncode == 0)
    return result.stdout.splitlines()


def _identity(backup):
    require(not any(value for name, value in os.environ.items()
                    if name == 'DEPLOYMENT_STORAGE_TRANSFER_PLAN' or name.startswith('DEPLOYMENT_PREBUILT_')))
    lines = _ENV_FILE.read_bytes().splitlines()
    for name, value in ((b'DEPLOYMENT_BACKUP_HOST=', backup),
                        (b'DEPLOYMENT_REMOTE_MOUNT_HOST=', _REMOTE.as_posix())):
        require([line for line in lines if line.startswith(name)] == [name + value.encode('ascii')])
    require(_docker('info', '--format', '{{.DockerRootDir}} {{.Driver}} {{.ServerVersion}}')
            == b'/var/lib/docker overlayfs 29.2.1\n')
    device, data, config = _stat('--format=%d', '/var/lib/docker', '/var/lib', '/etc')
    require(device.isdigit() and device == data == config)
    return int(device), _mount(backup, _REMOTE)


def preflight(*, images, serving_release, serving_commit, backup_host, maximum_bytes):
    """Protected caller only, before advisory acquisition or maintenance."""
    require(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9.-]*', backup_host))
    host = InheritedHost()
    serving = images.copy(), serving_release, serving_commit
    snapshot = owner._containers(*serving)
    pin = owner._database(snapshot[0], snapshot[2])
    identity = _identity(backup_host)
    report = _forecast()
    required = _budget(report, maximum_bytes)
    require(_identity(backup_host) == identity and owner._containers(*serving) == snapshot)
    lock = host.check()
    digest = _digest((_SHA, report, lock, serving, snapshot, pin, backup_host, maximum_bytes, identity))
    return _Proof(host, serving, snapshot, pin, backup_host, identity, required, digest)


class _Proof:
    def __init__(self, host, serving, snapshot, pin, backup, identity, required, digest):
        self._host, self._serving, self._snapshot, self._pin = host, serving, snapshot, pin
        self._backup, self._identity, self._required = backup, identity, required
        self.sha256 = digest
        self._bridge = None

    def _check(self, bridge):
        require(type(bridge) is owner._Bridge and bridge.host.check() == self._host.check()
                and bridge._serving == self._serving and bridge._snapshot == self._snapshot
                and bridge._commit == self._serving[2] and bridge.pin == self._pin)

    def bind(self, bridge):
        """One successful advisory acquisition of the unchanged serving set."""
        require(self._bridge is None)
        self._check(bridge)
        require(not bridge._used)
        self._bridge = bridge
        self._original = bridge.host, bridge._session, bridge._operation, bridge._release

    def evidence(self, bridge, supervisor, gate):
        require(gate == 'both-storage-hosts' and bridge is self._bridge and bridge is not None
                and type(supervisor) is Supervisor and type(supervisor.renew) is DockerSource)
        source = supervisor.renew
        host, session, operation, release = self._original

        def check():
            self._check(bridge)
            require(bridge.host is source._host is host and bridge._used
                    and (bridge._session, bridge._operation, bridge._release) == (session, operation, release)
                    and supervisor.owner == source._owner == (host.check(), session, operation)
                    and supervisor.renew is source and supervisor.thread.is_alive()
                    and not supervisor.transferred and source._pin == self._pin
                    and source._checkpoint_digest is not None)
            supervisor.check()

        check()
        require(owner._containers(*self._serving, drained=True) == self._snapshot
                and _identity(self._backup) == self._identity)
        # Re-charge the entire forecast, even though the fresh checkpoint
        # has already consumed space. Never credit cleanup or future pruning.
        rows = _stat('--file-system', '--format=%a %S', '/var/lib/docker', _REMOTE.as_posix())
        available = []
        for row, required in zip(rows, self._required, strict=True):
            blocks, size = row.split()
            require(blocks.isdigit() and size.isdigit())
            free = int(blocks) * int(size)
            require(free > required)
            available.append(free)
        require(_identity(self._backup) == self._identity)
        check()
        return _digest((self.sha256, supervisor.owner, release, source._checkpoint_digest.hex(), available))
