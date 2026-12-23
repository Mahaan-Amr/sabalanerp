"""Private host bootstrap adapter. No command line or standalone owner acquisition.

The protected controller retains HostOwner (original deployment.lock on fd 9),
Journal and Supervisor. Its renewal callback must verify the original advisory
session and live operation lease, returning (host.check(), session, operation).
It must not depend on the client packages being installed here.

Before calling, record PREFIX in order in the active journal. Lowercase phases
carry sha256 receipts. The review receipt hashes the complete review_host result
encoded by json.dumps(..., sort_keys=True).encode(). HOST_INSTALL_INTENT is a
separate protected decision. No caller-supplied receipt files are accepted.
The caller owns recovery and journal completion. Never enable or start nginx
here, including after a successful install.
"""
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile

from docker_engine_controller import HostOwner, Journal, Supervisor, identity, require
from native_advisory import InheritedHost
from native_engine_packages import _Linux, _trusted, _validate
from native_engine_masks import _absent, _sync, POLICY
import native_host_packages as review

STATE = Path('/opt/sabalanerp/.deploy-state')
DPKG = Path('/var/lib/dpkg')
MASK = Path('/etc/systemd/system/nginx.service')
HOOK = Path('/usr/sbin/policy-rc.d')
PREFIX = ['BEGIN', 'both-storage-hosts', 'signed-host-package-chain', 'host-package-review',
          'HOST_INSTALL_INTENT']


def _history(host, journal, supervisor):
    require(type(host) in (HostOwner, InheritedHost) and type(journal) is Journal and type(supervisor) is Supervisor
            and journal.root == STATE and journal.path == STATE / 'engine.active'
            and not journal.complete and host.path == STATE / 'deployment.lock' and host.fd == 9
            and supervisor.thread.is_alive() and not supervisor.transferred)
    supervisor.check()
    owner, session, operation = identity(supervisor.owner, 3)
    require(operation == journal.operation and identity(session, 4)[2] == 'postgres'
            and owner == host.check() == review._lock())
    info = _trusted(journal.path)
    require(info.st_size < 65536 and not info.st_mode & 0o077
            and os.path.samestat(info, os.fstat(journal.fd)))
    data = journal.path.read_bytes()
    require(data.endswith(b'\n'))
    rows = [json.loads(line) for line in data.splitlines()]
    digest = hashlib.sha256(json.dumps(supervisor.owner).encode()).hexdigest()
    return rows, digest


def _guard(host, journal, supervisor):
    # A receipt cannot recreate the live supervisor or its latched loss state.
    require(type(supervisor) is Supervisor and getattr(journal, '_bootstrap_supervisor', None) is supervisor)
    rows, digest = _history(host, journal, supervisor)
    require(journal._bootstrap_owner_sha256 == digest)
    if len(rows) > len(PREFIX):
        started = rows[len(PREFIX)]
        require(started['phase'] == 'HOST_PACKAGE_STARTED' and started.get('ownerSha256') == digest)
    return rows


def install_host_packages(host, journal, supervisor, directory):
    require(not hasattr(journal, '_bootstrap_supervisor'))
    rows, digest = _history(host, journal, supervisor)
    _validate(rows, PREFIX, journal.operation)
    journal._bootstrap_supervisor = supervisor
    journal._bootstrap_owner_sha256 = digest

    try:
        _install(host, journal, supervisor, directory, rows)
    except BaseException:
        journal.record('CONTROLLED_RECOVERY', unresolved=True)
        raise


def _install(host, journal, supervisor, directory, rows):
    def guard():
        current = _guard(host, journal, supervisor)
        _validate(current, phases, journal.operation)
        require(current[:len(rows)] == rows)
        _parents()

    phases = list(PREFIX)
    guard()
    _absent(HOOK)
    _absent(MASK)
    before = _inventory()
    evidence = review.review_host(directory)
    digest = hashlib.sha256(json.dumps(evidence, sort_keys=True).encode()).hexdigest()
    require(rows[-2]['sha256'] == digest)
    expected = before.copy()
    for name, (version, arch, _) in review.PINS.items():
        require(name not in before)
        expected[name] = (arch, 'install ok installed', version)

    guard()
    MASK.symlink_to('/dev/null')
    _sync(MASK.parent)
    mask = _mask_identity()
    review._read('/usr/bin/systemctl', 'daemon-reload')
    _masked(mask)
    guard()
    with tempfile.NamedTemporaryFile(dir=HOOK.parent, delete=False) as stream:
        stream.write(POLICY)
        stream.flush()
        os.fchmod(stream.fileno(), 0o755)
        os.fsync(stream.fileno())
    try:
        guard()
        os.link(stream.name, HOOK)
    finally:
        os.unlink(stream.name)
    _sync(HOOK.parent)
    hook = _hook_identity()
    launched = False
    exited = None
    try:
        with review._isolated_apt(directory, RUNTIME) as (options, env):
            env.update(DEBIAN_FRONTEND='noninteractive', NEEDRESTART_SUSPEND='1', NEEDRESTART_MODE='l')
            apt = '/usr/bin/apt-get'
            plan = review._read(apt, '--simulate', '--yes', *options, env=env)
            require(review.review_simulation(plan.decode())['simulationSha256'] == evidence['simulationSha256'])
            review.verify_directory(directory)
            for name in review.PINS:
                require(review.review_archive(directory / (name + '.deb'), name) == evidence['packages'][name])
            require(before == _inventory())
            guard()
            journal.record('HOST_PACKAGE_STARTED', sha256=digest,
                           ownerSha256=journal._bootstrap_owner_sha256)
            phases.append('HOST_PACKAGE_STARTED')
            guard()
            _masked(mask)
            require(_hook_identity() == hook)
            launched = True
            child = subprocess.Popen([apt, '--yes', *options], env=env, start_new_session=True,
                                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                     stderr=subprocess.DEVNULL)
            try:
                journal.record('HOST_PACKAGE_PID', pid=child.pid)
                status = child.wait(timeout=600)
            except BaseException as error:
                # A timeout or journal fault never grants permission to kill dpkg
                # or release the policy while a child may still be running.
                try:
                    journal.record('HOST_PACKAGE_UNRESOLVED', pid=child.pid)
                finally:
                    while True:
                        try:
                            late = child.wait(timeout=10)
                            break
                        except (subprocess.TimeoutExpired, KeyboardInterrupt):
                            continue
                    journal.record('HOST_PACKAGE_LATE_EXIT', status=late)
                raise RuntimeError('Host package completion uncertain') from error
            # A signalled apt may leave a child in another process group
            # that has yet to acquire the package locks. Retain the policy.
            if status >= 0:
                exited = child.pid
            journal.record('HOST_PACKAGE_EXIT', status=status)
            phases.extend(['HOST_PACKAGE_PID', 'HOST_PACKAGE_EXIT'])
            guard()
            require(status == 0 and expected == _inventory())
            linux = _Linux()
            for name in review.PINS:
                # libpq5 is Multi-Arch: same, so dpkg qualifies its info files.
                files = linux.installed('libpq5:amd64' if name == 'libpq5' else name)
                hashes = {k: hashlib.sha256(v).hexdigest() for k, v in files.items()}
                require(hashes == evidence['packages'][name]['scripts'])
    finally:
        _masked(mask)
        guard()
        require(not launched or exited is not None)
        _release_policy(hook, exited)
    guard()
    _masked(mask)
    journal.record('HOST_PACKAGES_VERIFIED', sha256=digest)


RUNTIME = '/run'


def _release_policy(hook, group):
    import fcntl

    # apt can die before dpkg. Check its session's original process group
    # and hold both POSIX package locks through durable policy removal.
    with ExitStack() as stack:
        for path in (DPKG / 'lock-frontend', DPKG / 'lock'):
            info = _trusted(path)
            stream = stack.enter_context(path.open('r+b'))
            require(os.path.samestat(info, os.fstat(stream.fileno())))
            try:
                fcntl.lockf(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as error:
                raise RuntimeError('Host package lock unavailable') from error
        if group is not None:
            try:
                os.killpg(group, 0)
            except ProcessLookupError:
                pass
            else:
                raise RuntimeError('Host package process group still active')
        require(_hook_identity() == hook)
        HOOK.unlink()
        _sync(HOOK.parent)


def _parents():
    for path in (HOOK, MASK):
        for parent in path.parents:
            info = parent.lstat()
            require(info.st_uid == 0 and stat.S_ISDIR(info.st_mode) and not info.st_mode & 0o022)


def _identity(info):
    return info.st_dev, info.st_ino, info.st_ctime_ns


def _hook_identity():
    info = _trusted(HOOK)
    require(stat.S_IMODE(info.st_mode) == 0o755 and HOOK.read_bytes() == POLICY)
    return _identity(info)


def _mask_identity():
    info = MASK.lstat()
    require(stat.S_ISLNK(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
            and os.readlink(MASK) == '/dev/null')
    return _identity(info)


def _masked(mask):
    require(_mask_identity() == mask)
    state = review._read('/usr/bin/systemctl', 'show', '-p', 'LoadState,ActiveState,SubState', 'nginx.service')
    require(sorted(state.splitlines()) == [b'ActiveState=inactive', b'LoadState=masked', b'SubState=dead'])


def _inventory():
    require(not review._read('/usr/bin/dpkg', '--audit'))
    rows = review._read('/usr/bin/dpkg-query', '-W',
                        '-f=${binary:Package}\\t${Architecture}\\t${Status}\\t${Version}\\n')
    result = {}
    for row in rows.decode().splitlines():
        name, arch, status, version = row.split('\t')
        if name.partition(':')[0] in review.PINS:
            name = name.partition(':')[0]
        require(name not in result)
        result[name] = arch, status, version
    require(result)
    return result
