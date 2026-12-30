"""Private native Paper recovery child. Never release FD9 around a live attempt."""

import json
import os
from pathlib import Path
import re
import subprocess
import time

from erp_native_release import ROOT, RELEASE
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_lease import _private, _require
from native_advisory import InheritedHost
from native_source import _docker


def _restore_child(*, lock, session, command, deadline, check, host, on_exchange=None):
    """The owner renders the fixed command and verifies the graph immediately before use."""
    argv, env = command
    operation = session['deploymentId']
    image = session['controlImage']
    first = on_exchange is not None
    script = 'deployment-rollback' if first else 'deployment-finalize-recovery'
    name = 'sabalan-restore-' + operation
    selector = 'name=^/' + name + '$'
    pending = _DIRECTORY / 'pending-restore.json'
    _require(type(lock) is InheritedHost and lock.fd == 9 and Path.cwd() == ROOT
             and os.geteuid() == os.getegid() == 0 and re.fullmatch(RELEASE, operation)
             and session['phase'] == 'ROLLBACK_STARTED' and session['bootstrap'] is False
             and re.fullmatch('sha256:[a-f0-9]{64}', image)
             and env['DEPLOYMENT_ID'] == operation and env['DEPLOYMENT_CONTROL_IMAGE'] == image
             and env['DEPLOYMENT_LEASE_TOKEN'] == session['leaseToken']
             and argv.count('--name') == 1 and argv[argv.index('--name') + 1] == name
             and argv[-4:] == ['deployment', 'scripts/with-backend-control-ownership.sh',
                               'node', 'dist/scripts/' + script + '.js'])
    owner, held = os.getpid(), lock.check()

    def listed(key):
        return _docker('ps', '--all', '--quiet', '--no-trunc', '--filter', key)

    def alive():
        _require(os.getpid() == owner and lock.check() == held and time.monotonic() < deadline)
        check()
        _require(child.poll() is None and lock.check() == held and time.monotonic() < deadline)

    def running():
        alive()
        _require(listed(selector) == found)
        values = (cid, '/' + name, image, 'sh', argv[-3:], 'sabalanerp', 'deployment', operation)
        fields = ('{{json .Id}} {{json .Name}} {{json .Image}} {{json .Path}} {{json .Args}} '
                  '{{json (index .Config.Labels "com.docker.compose.project")}} '
                  '{{json (index .Config.Labels "com.docker.compose.service")}} '
                  '{{json (index .Config.Labels "io.sabalan.deployment.id")}} {{json .State.Status}}')
        line = _docker('inspect', '--type=container', '--format', fields, cid)
        prefix = ' '.join(json.dumps(value, separators=(',', ':')) for value in values)
        alive()
        if line == (prefix + ' "created"\n').encode():
            return False
        _require(line == (prefix + ' "running"\n').encode())
        return True

    check()
    _require(not listed(selector) and lock.check() == held and 0 < deadline - time.monotonic() <= 900)
    cid = None
    child = subprocess.Popen(argv, cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
    failed = True
    try:
        proc = Path('/proc') / str(child.pid)
        alive()
        _require(os.path.samefile(proc / 'exe', '/usr/bin/docker')
                 and (proc / 'cmdline').read_bytes() == b''.join(os.fsencode(arg) + b'\0' for arg in argv))
        while True:
            alive()
            found = listed(selector)
            if found:
                break
            time.sleep(0.05)
        _require(re.fullmatch(rb'[a-f0-9]{64}\n', found))
        cid = found[:-1].decode('ascii')
        while not running():
            time.sleep(0.05)
        if first:
            # The child replaces STAGED atomically. Only a pinned FILES_PROMOTED
            # journal can reach the original holder. Never replay a decision.
            while True:
                alive()
                try:
                    record, stamp = _private(host, pending, 0o600, 1024**2)
                except FileNotFoundError:
                    time.sleep(0.1)
                    continue
                _require(record['operationId'] == 'rollback-' + operation)
                if record['phase'] == 'FILES_PROMOTED':
                    break
                _require(record['phase'] == 'STAGED')
                time.sleep(0.1)
            _require(running())
            result = on_exchange(stamp, running, cid)
        else:
            result = None
        while child.poll() is None:
            check()
            _require(lock.check() == held and time.monotonic() < deadline)
            time.sleep(0.1)
        failed = False
    finally:
        # A disconnected client is not proof its container stopped. Preserve
        # the parent lock, never kill the client, relaunch or remove a carrier.
        while child.poll() is None:
            time.sleep(0.25)
        while True:
            try:
                if not listed(selector) and not (cid and listed('id=' + cid)):
                    break
            except Exception:
                # Losing the Engine is not confirmation of child removal.
                pass
            failed = True
            time.sleep(0.5)
    check()
    _require(not failed and child.returncode == 0 and lock.check() == held and time.monotonic() < deadline)
    return child, result


def _acknowledge_pair(*, host, operation, journal, proof, running, guard):
    """Atomic no-replace publication only after the holder confirmed FILES_PROMOTED."""
    import ctypes
    from native_engine_masks import _absent, _sync
    from native_provision import _write
    _, _, catalog, stamp = journal
    pid, birth, database, cluster = proof[0]['session']
    _require(re.fullmatch(RELEASE, operation) and catalog['source']['deploymentId'] == operation
             and database == 'postgres' and cluster == catalog['database']['systemIdentifier']
             and type(pid) is int and pid > 1 and re.fullmatch(r'[0-9]+[.][0-9]{6}', birth))
    frame = dict(holder=pid, birth=birth, operation=operation, checksum=catalog['checkpointSha256'],
                 before=catalog['source']['database'], after=catalog['database'], journalSha256=stamp[1].hex())
    raw = host.owner.encode(frame)
    path = _DIRECTORY / ('native-rollback-' + operation + '-ready.json')
    temporary = path.with_name('.' + path.name + '.preparing')
    _require(len(raw) <= 4096 and running())
    guard()
    _absent(path)
    _write(temporary, raw, 0o400)
    value, pinned = _private(host, temporary, 0o400, 4096)
    _require(value == frame and running())
    rename = ctypes.CDLL(None, use_errno=True).renameat2
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    guard()
    _require(_private(host, temporary, 0o400, 4096)[1] == pinned)
    _require(rename(-100, os.fsencode(temporary), -100, os.fsencode(path), 1) == 0)
    _sync(_DIRECTORY)
    actual, published = _private(host, path, 0o400, 4096)
    _require(actual == frame and published[0][:3] == pinned[0][:3] and published[1] == pinned[1])

    def retained():
        _require(_private(host, path, 0o400, 4096) == (frame, published))

    return retained
