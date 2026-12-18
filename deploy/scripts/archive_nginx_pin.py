#!/usr/bin/env python3
"""One-shot custody for the 20261218 aborted preflight. Run with python3 -IB.

Leaves recovery unarmed. Independently run installed check, review its digest,
and obtain separate arm authorization per docs/operations/same-release-runtime.md.
"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import stat
import sys

OPERATION = 'deploy-20261218T192330Z-e1854fc8bab16011-release'
ACTIVE = '97c7286b5de9d0ca39e6c587f21d0d794aaf68df0f0baf35a46f8db1f2692dfa'
PREVIOUS = '1f2ee35759ca5ac46835ae545abceaebbeefb0bab7fe534b3030e550e59cdc0d'
CURRENT = '9a71e1c72cf80acd723ed696397c5b332142f3988505781e5ee5c041bdfb7e67'
REPORT = 'c24c33c73f09da014eadd807615ef1a668bd097d29745a87f86f584d589f6812'
JOURNAL = 'c09193fcd2d450e462915b20fbeb3463b32a61c84cafab010866a62193e13ea1'
OBSERVER = '17a826bd53c594a264ba2be563b56c38223d3995036beea6ddaeb15c9213faf1'
EVENTS = [('PREFLIGHT', 'deployment-prepared'), ('PREFLIGHT', 'maintenance-activated'),
          ('PREFLIGHT', 'maintenance-deactivation-requested'),
          ('ABORTED', 'preflight-cancelled-before-database-lease')]
GATES = {'postgres-query-and-isolated-write', 'retired-inquiry-archive', 'backend-readiness',
         'frontend-health', 'retired-inquiry-ingress', 'nginx-health', 'contracts-storage',
         'hr-storage', 'accounting-storage', 'dispatch-storage', 'support-storage',
         'performance-export-storage', 'uploads-storage', 'database-file-references',
         'database-connection-capacity'}


def require(ok):
    if not ok:
        raise ValueError('nginx custody refused')


def evidence(host, path, digest):
    host.trusted(path)
    require(stat.S_IMODE(path.lstat().st_mode) == 0o600)
    raw = path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == digest)
    return raw


def verify_abort(host, reports, commit):
    report = json.loads(evidence(host, reports / (OPERATION + '.previous.json'), REPORT))
    require(report['format'] == 'sabalan-deployment-report' and report['version'] == 2
            and report['applicationTopology'] == 'erp-only' and report['mode'] == 'PREVIOUS_UNCHANGED'
            and report['deploymentId'] == OPERATION and report['releaseId'] == OPERATION[7:]
            and report['targetCommit'] == commit)
    gates = report['gates']
    require(len(gates) == len(GATES) and {gate['name'] for gate in gates} == GATES
            and all(gate['passed'] is True for gate in gates))
    lines = evidence(host, reports / (OPERATION + '.journal.jsonl'), JOURNAL).splitlines()
    require(len(lines) == len(EVENTS))
    for seq, (line, expected) in enumerate(zip(lines, EVENTS), 1):
        entry = json.loads(line)
        require(entry['sequence'] == seq and entry['deploymentId'] == OPERATION
                and (entry['phase'], entry['event']) == expected)


def archive(state, host):
    reports = state.parent / 'reports/deploy'
    armed = state / ('runtime-' + ACTIVE + '.json')
    previous, raw = host.owner.read_state(armed)
    require(raw == evidence(host, armed, PREVIOUS) == host.owner.encode(previous))
    verify_abort(host, reports, previous['release']['commit'])
    live, directory, pid = host.observe(False)
    require(hashlib.sha256(host.owner.encode(live)).hexdigest() == CURRENT)
    require('runtime-recovery-closed.json' not in os.listdir(directory))
    old = previous['fleet']['nginx']['container']
    new = live['fleet']['nginx']['container']
    expected = json.loads(raw)
    expected['fleet']['nginx']['container'] = new
    require(old != new and host.owner.encode(expected) == host.owner.encode(live))
    ids = host.docker('ps', '--all', '--no-trunc', '--quiet').decode().splitlines()
    require(all(re.fullmatch('[a-f0-9]{64}', value) for value in ids)
            and old not in ids and new in ids)
    require(host.observe(False) == (live, directory, pid))
    host.units(True)
    host.require_host_idle(os.listdir(state), os.listdir(reports))
    require('runtime-recovery-closed.json' not in os.listdir(directory))
    require(not os.path.lexists(state / ('runtime-pending-' + ACTIVE + '.json')))
    require(evidence(host, armed, PREVIOUS) == raw)
    # Exclusive directory creation prevents replay or overwrite. The rename
    # retains the original inode and bytes, even if a later sync fails.
    folder = state / ('archived-' + OPERATION + '-' + PREVIOUS)
    folder.mkdir(mode=0o700)
    host.sync(state)
    target = folder / armed.name
    armed.rename(target)
    host.sync(folder)
    host.sync(state)
    require(evidence(host, target, PREVIOUS) == raw)
    return target


def trusted(path):
    for parent in path.parents:
        info = parent.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
            and not info.st_mode & 0o022)
    return info


def observer(state):
    armed = state / ('runtime-' + ACTIVE + '.json')
    trusted(armed)
    raw = armed.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == PREVIOUS)
    hashes = json.loads(raw)['release']['host']
    root = Path('/etc/sabalan-runtime')
    script = root / 'same-release-host.py'
    require(hashes[script.name] == OBSERVER)
    for name in ('same-release-host.py', 'backend-runtime-owner.py', 'native_postgres.py',
                 'native_postgres_transport.py'):
        trusted(root / name)
        require(hashlib.sha256((root / name).read_bytes()).hexdigest() == hashes[name])
    # Ignore cached bytecode when loading the reviewed sources.
    sys.pycache_prefix = '/dev/null'
    spec = importlib.util.spec_from_file_location('observer', script)
    host = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(host)
    require(host.installed() == hashes)
    return host


def main():
    import fcntl
    require(os.getuid() == 0 and sys.flags.isolated and sys.dont_write_bytecode and len(sys.argv) == 1)
    os.umask(0o077)
    os.environ.clear()
    os.environ['PATH'] = '/usr/sbin:/usr/bin:/sbin:/bin'
    state = Path('/opt/sabalanerp/.deploy-state')
    lock = state / 'deployment.lock'
    trusted(lock)
    with lock.open('r+b') as handle:
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        require(os.path.samestat(os.fstat(handle.fileno()), trusted(lock)))
        host = observer(state)
        reports = state.parent / 'reports/deploy'
        host.trusted(reports, True)
        host.require_host_idle(os.listdir(state), os.listdir(reports))
        host.units(True)
        endpoint = state.parent / 'deploy/runtime-peer/owner.sock'
        host.trusted(endpoint.parent, True)
        host.verify_peer_names(set(os.listdir(endpoint.parent)), True)
        info = endpoint.lstat()
        require(stat.S_ISSOCK(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
                and stat.S_IMODE(info.st_mode) == 0o600)
        target = archive(state, host)
        print('ARCHIVED_UNARMED', target, PREVIOUS)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        trace = sys.exc_info()[2]
        while trace.tb_next and trace.tb_next.tb_frame.f_code.co_filename == __file__:
            trace = trace.tb_next
        sys.exit(f'CRITICAL VERIFY_PIN_CUSTODY {trace.tb_frame.f_code.co_name}:{trace.tb_lineno}')
