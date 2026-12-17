"""Private native Engine package adapter. No standalone mutation entry point."""
import hashlib
import io
import json
import os
import re
from pathlib import Path
import stat
import subprocess
import tarfile
import tempfile

from docker_engine_controller import require

OLD, NEW = '29.2.1', '29.10.2'
NAMES = ('docker-ce', 'docker-ce-cli', 'docker-ce-rootless-extras')
SCRIPTS = ('preinst', 'postinst', 'prerm', 'postrm', 'config', 'triggers')
ENV = dict(PATH='/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL='C')


def _deb(directory, name, version):
    return directory / f'{name}_{version}-1~ubuntu.24.04~noble_amd64.deb'


def _trusted(path, kind=stat.S_ISREG):
    require(path.is_absolute() and '..' not in path.parts)
    for parent in path.parents:
        info = parent.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
    info = path.lstat()
    require(kind(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022
            and info.st_nlink == 1)
    return info


def _read(*command):
    return subprocess.run(command, env=ENV, check=True, timeout=180, stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE).stdout


UNITS = ('docker.service', 'docker.socket', 'containerd.service')
BOOT_DROP = '90-sabalan-engine.conf'


def _boot_condition(operation):
    return f'[Unit]\nConditionPathExists=/run/sabalan-engine-{operation}.start\n'.encode()


class _Linux:
    def cold(self, operation):
        # The controlled-start permit must never survive a reboot.
        require(any(line.split()[4] == '/run' and ' - tmpfs ' in line
                    for line in Path('/proc/self/mountinfo').read_text().splitlines()))
        require(not os.path.lexists(f'/run/sabalan-engine-{operation}.start'))
        policy = Path('/usr/sbin/policy-rc.d')
        require(_trusted(policy).st_mode & stat.S_IXUSR
                and policy.read_bytes() == b'#!/bin/sh\nexit 101\n')
        for unit in UNITS:
            mask = Path('/etc/systemd/system') / unit
            drop = mask.parent / (unit + '.d') / BOOT_DROP
            require(stat.S_IMODE(_trusted(drop).st_mode) == 0o644
                    and drop.read_bytes() == _boot_condition(operation)
                    and list(drop.parent.iterdir()) == [drop])
            for parent in mask.parents:
                info = parent.lstat()
                require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
            info = mask.lstat()
            require(stat.S_ISLNK(info.st_mode) and info.st_uid == 0
                    and os.readlink(mask) == '/dev/null')
            lines = _read('/usr/bin/systemctl', 'show', '-p', 'LoadState,ActiveState,SubState', unit)
            require(sorted(lines.splitlines()) == [b'ActiveState=inactive', b'LoadState=masked',
                                                  b'SubState=dead'])
        for socket in ('/run/docker.sock', '/run/containerd/containerd.sock'):
            try:
                os.lstat(socket)
            except FileNotFoundError:
                continue
            require(False)
        for proc in Path('/proc').iterdir():
            if proc.name.isdecimal():
                try:
                    name = (proc / 'comm').read_bytes().strip()
                except (FileNotFoundError, ProcessLookupError):
                    continue
                require(not name.startswith((b'dockerd', b'containerd', b'docker-proxy')))

    def inventory(self):
        release = Path('/etc/os-release').read_text().splitlines()
        require('ID=ubuntu' in release and 'VERSION_CODENAME=noble' in release
                and _read('/usr/bin/dpkg', '--print-architecture') == b'amd64\n'
                and not _read('/usr/bin/dpkg', '--audit'))
        rows = _read('/usr/bin/dpkg-query', '-W',
                     '-f=${binary:Package}\\t${Architecture}\\t${Status}\\t${Version}\\n')
        inventory = {}
        for row in rows.decode().splitlines():
            name, arch, status, version = row.split('\t')
            require(name not in inventory)
            if name in (*NAMES, 'containerd.io'):
                require(arch == 'amd64')
            inventory[name] = status, version
        _read('/usr/bin/dpkg', '--compare-versions', inventory['containerd.io'][1], 'ge', '2.1.5')
        return inventory

    def history(self, journal, supervisor):
        from docker_engine_controller import Journal, Supervisor
        from native_boundary import STATE, _Boundary
        from native_lease import NativeLease

        require(type(journal) is Journal and journal.root == STATE and not journal.complete
                and journal.path == STATE / 'engine.active' and type(supervisor) is Supervisor
                and supervisor.thread.is_alive() and not supervisor.transferred
                and type(supervisor.renew) is NativeLease
                and supervisor.renew._operation == journal.operation and supervisor.fence)
        probe, expected = supervisor.fence
        boundary = getattr(probe, '__self__', None)
        require(type(boundary) is _Boundary and probe == boundary.verify_fence
                and boundary.ownership is supervisor.renew and boundary.operation == journal.operation
                and len(expected) == 2 and expected[0] != expected[1])
        supervisor.check()
        info = _trusted(journal.path)
        require(info.st_size < 65536 and not info.st_mode & 0o077
                and os.path.samestat(info, os.fstat(journal.fd)))
        data = journal.path.read_bytes()
        require(data.endswith(b'\n'))
        return [json.loads(line) for line in data.splitlines()]

    def review(self, directory, version):
        for name in NAMES:
            for pin in (OLD, NEW):
                _trusted(_deb(directory, name, pin))
        mode = 'roundtrip' if version == NEW else 'reverse'
        checker = Path(__file__).with_name('docker-engine-preflight.mjs')
        return json.loads(_read('/usr/bin/node', checker, mode, directory))

    def scripts(self, file):
        data = _read('/usr/bin/dpkg-deb', '--ctrl-tarfile', file)
        scripts = {}
        with tarfile.open(fileobj=io.BytesIO(data)) as archive:
            for member in archive:
                name = member.name.removeprefix('./')
                if name in SCRIPTS:
                    require(member.isfile() and name not in scripts)
                    scripts[name] = archive.extractfile(member).read()
        return scripts

    def installed(self, name):
        scripts = {}
        for suffix in SCRIPTS:
            path = Path('/var/lib/dpkg/info') / f'{name}.{suffix}'
            try:
                path.lstat()
            except FileNotFoundError:
                continue
            info = _trusted(path)
            require(suffix == 'triggers' or info.st_mode & stat.S_IXUSR)
            scripts[suffix] = path.read_bytes()
        return scripts


def _install_phases(version):
    expected = """BEGIN owner-outage-and-vendor-coverage both-storage-hosts signed-package-chain
        29.2.1-runtime-and-immutable-release no-foreign-workloads native-serving-and-recovery
        pg-and-control-plane-independent reverse-compatibility observer-readiness NATIVE_FENCE_INTENT
        independent-fence inhibit-workers-and-auto-restarts drain-writers assert-native-closed
        fresh-encrypted-checkpoint local-decrypt-and-readiness
        independent-full-readback-manifest-archive-sidecars mask-units-and-package-hooks
        stop-engine-and-socket cold-state-independent-recovery both-storage-hosts
        reverify-six-and-roundtrip FORWARD_INTENT""".split()
    if version == OLD:
        expected += """PACKAGE_STARTED PACKAGE_PID PACKAGE_EXIT PACKAGES_FORWARD_VERIFIED TARGET_FAILED drain-writers assert-native-closed
            mask-units-and-package-hooks stop-engine-and-socket checkpoint-still-valid-and-no-later-writes
            verify-cold-state-and-original-release both-storage-hosts
            reverify-six-and-installed-target-reverse REVERSE_INTENT""".split()
    return expected


def _validate(records, expected, operation):
    require([row['phase'] for row in records] == expected)
    for row in records:
        require(row['operation'] == operation)
        if not row['phase'].isupper():
            require(re.fullmatch('[a-f0-9]{64}', row.get('sha256', '')))


def _cache_packages(directory, version, cache):
    # APT encodes the epoch in its archive filename, unlike the signed-index URL.
    for name in NAMES:
        source = _deb(directory, name, version)
        target = cache / source.name.replace(f'{name}_', f'{name}_5%3a', 1)
        data = source.read_bytes()
        with target.open('xb') as stream:
            stream.write(data)
        require(target.read_bytes() == data)


class NativeEnginePackages:
    def __init__(self, journal, supervisor, directory):
        self.journal = journal
        self.supervisor = supervisor
        self.directory = directory
        self.host = _Linux()

    def preflight(self, version):
        return self._inspect(version)[0]

    def _inspect(self, version):
        require(version in (NEW, OLD))
        before = self.host.inventory()
        require(before['containerd.io'][0] == 'install ok installed')
        report = self.host.review(self.directory, version)
        source = OLD if version == NEW else NEW
        for name in NAMES:
            require(before[name] == ('install ok installed', f'5:{source}-1~ubuntu.24.04~noble'))
            require(self.host.installed(name) == self.host.scripts(_deb(self.directory, name, source)))
        return hashlib.sha256(json.dumps(report, sort_keys=True).encode()).hexdigest(), before

    def _guard(self, version):
        require(version in (NEW, OLD))
        records = self.host.history(self.journal, self.supervisor)
        _validate(records, _install_phases(version), self.journal.operation)
        return records[-2]['sha256']

    def install(self, version):
        self._guard(version)

        self.host.cold(self.journal.operation)
        digest, before = self._inspect(version)
        expected = before.copy()
        for name in NAMES:
            expected[name] = ('install ok installed', f'5:{version}-1~ubuntu.24.04~noble')

        journal = self.journal
        command = ['/usr/bin/apt-get', '--yes', '--no-download', '--no-remove',
                   '--no-install-recommends', '--only-upgrade',
                   '-o', 'Dir::Etc::sourcelist=/dev/null',
                   '-o', 'Dir::Cache::pkgcache=', '-o', 'Dir::Cache::srcpkgcache=']
        if version == OLD:
            command.append('--allow-downgrades')
        command += ['install', *(str(_deb(self.directory, name, version)) for name in NAMES)]

        # Exclude site APT hooks (including 99needrestart). Simulate the same
        # isolated argv immediately before execution, reusing the strict parser.
        with (tempfile.TemporaryDirectory(dir='/run') as empty,
              tempfile.TemporaryDirectory(dir='/run') as cache,
              tempfile.NamedTemporaryFile(dir='/run') as config):
            _cache_packages(self.directory, version, Path(cache))
            command[1:1] = ['-o', f'Dir::Cache::archives={cache}']
            command[1:1] = ['-o', f'Dir::Etc::sourceparts={empty}']
            config.write(f'Dir::Etc::parts "{empty}";\nDir::Etc::main "/dev/null";\n'.encode())
            config.flush()
            env = dict(ENV, APT_CONFIG=config.name, DEBIAN_FRONTEND='noninteractive',
                       NEEDRESTART_SUSPEND='1', NEEDRESTART_MODE='l')
            plan = subprocess.run([*command[:1], '--simulate', *command[1:]], env=env,
                                  stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=60)
            require(not plan.stderr)
            checker = Path(__file__).with_name('docker-engine-preflight.mjs').as_uri()
            parser = 'reviewReverse' if '--allow-downgrades' in command else 'reviewSimulation'
            script = (f'import {{{parser}}} from {json.dumps(checker)}; '
                      f'import fs from "node:fs"; {parser}(fs.readFileSync(0, "utf8"));')
            subprocess.run(['/usr/bin/node', '--input-type=module', '-e', script], input=plan.stdout,
                           env=ENV, capture_output=True, check=True, timeout=10)
            # Never signal a live dpkg or infer exit from a timeout. Leave the
            # journal unresolved and wait under the independent supervisor.
            require(self._inspect(version) == (digest, before))
            self.host.cold(self.journal.operation)
            require(self._guard(version) == digest)
            journal.record('PACKAGE_STARTED', version=version, sha256=digest)
            child = subprocess.Popen(command, env=env, start_new_session=True,
                                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                     stderr=subprocess.DEVNULL)
            try:
                journal.record('PACKAGE_PID', pid=child.pid)
                status = child.wait(timeout=600)
            except BaseException as error:
                try:
                    if isinstance(error, subprocess.TimeoutExpired):
                        journal.record('PACKAGE_TIMEOUT', pid=child.pid)
                    journal.record('CONTROLLED_RECOVERY', pid=child.pid, unresolved=True)
                finally:
                    # Keep the independent watchdog alive until the exact child
                    # exits, even if persisting the unresolved marker failed.
                    while True:
                        try:
                            late_status = child.wait(timeout=10)
                            break
                        except subprocess.TimeoutExpired:
                            continue
                    self.supervisor.stop.set()  # latch uncertainty before any reverse
                    journal.record('PACKAGE_LATE_EXIT', status=late_status)
                raise

        self.journal.record('PACKAGE_EXIT', status=status)
        self.supervisor.check()
        self.host.cold(self.journal.operation)
        require(status == 0 and self.host.inventory() == expected)
        for name in NAMES:
            require(self.host.installed(name) == self.host.scripts(_deb(self.directory, name, version)))
        self.journal.record('PACKAGES_FORWARD_VERIFIED' if version == NEW else 'PACKAGES_REVERSE_VERIFIED')
