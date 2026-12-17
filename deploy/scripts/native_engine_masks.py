"""Private persistent package interlocks for the supervised native Engine gate."""
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile

from docker_engine_controller import require
from native_engine_packages import ENV, NEW, OLD, _Linux, _install_phases, _validate

ROOT = Path('/')
UNITS = ('docker.service', 'docker.socket', 'containerd.service')
POLICY = b'#!/bin/sh\nexit 101\n'


def _absent(path):
    try:
        path.lstat()
    except FileNotFoundError:
        return
    require(False)


def _sync(directory):
    fd = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _systemctl(*args):
    return subprocess.run(['/usr/bin/systemctl', *args], env=ENV, check=True,
                          capture_output=True, timeout=30, stdin=subprocess.DEVNULL)


def _units(masked):
    for unit in UNITS:
        result = _systemctl('show', '--all', '-p', 'LoadState,FragmentPath,DropInPaths', unit)
        state = dict(line.split('=', 1) for line in result.stdout.decode().splitlines())
        require(state['DropInPaths'] == '')
        if masked:
            require(state['LoadState'] == 'masked' and state['FragmentPath'] in ('', '/dev/null'))
        else:
            require(state['LoadState'] == 'loaded'
                    and state['FragmentPath'] == '/usr/lib/systemd/system/' + unit)


class NativeEngineMasks:
    def __init__(self, journal, supervisor):
        self.journal = journal
        self.supervisor = supervisor
        self.policy = ROOT / 'usr/sbin/policy-rc.d'
        self.directory = ROOT / 'etc/systemd/system'
        self.paths = [self.directory / name for name in UNITS] + [self.policy]
        self.host = _Linux()
        self.version = NEW
        self.created = {}
        self.prefix = []

    def _identity(self, path):
        s = path.lstat()
        require(s.st_uid == 0 and s.st_nlink == 1)
        if path == self.policy:
            require(stat.S_ISREG(s.st_mode) and stat.S_IMODE(s.st_mode) == 0o755
                    and path.read_bytes() == POLICY)
        else:
            require(stat.S_ISLNK(s.st_mode) and os.readlink(path) == '/dev/null')
        return (s.st_dev, s.st_ino, s.st_ctime_ns)

    def _guard(self):
        rows = self.host.history(self.journal, self.supervisor)
        _validate(rows, self.expected, self.journal.operation)
        require(rows[:len(self.prefix)] == self.prefix)
        for directory in (self.directory, self.policy.parent):
            while True:
                info = directory.lstat()
                require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
                if directory == ROOT:
                    break
                directory = directory.parent
        for unit in UNITS:
            _absent(self.directory / (unit + '.d'))
            _absent(ROOT / 'run/systemd/system' / unit)
            _absent(ROOT / 'run/systemd/system' / (unit + '.d'))
        return rows

    def apply(self):
        require(self.version in (NEW, OLD) and not self.created)
        phases = _install_phases(self.version)
        self.expected = phases[:phases.index('mask-units-and-package-hooks', len(self.prefix))]
        self.prefix = self._guard()
        for path in self.paths:
            _absent(path)
        _units(False)
        self._guard()
        with tempfile.NamedTemporaryFile(dir=self.policy.parent, delete=False) as tmp:
            tmp.write(POLICY)
            tmp.flush()
            os.fchmod(tmp.fileno(), 0o755)
            os.fsync(tmp.fileno())
        try:
            self._guard()
            os.link(tmp.name, self.policy)
        finally:
            os.unlink(tmp.name)
        self.created[self.policy] = self._identity(self.policy)
        _sync(self.policy.parent)
        for path in self.paths[:-1]:
            self._guard()
            path.symlink_to('/dev/null')
            self.created[path] = self._identity(path)
            _sync(self.directory)
        self._guard()
        _systemctl('daemon-reload')
        _units(True)
        self._guard()
        require(self.created == {path: self._identity(path) for path in self.paths})
        evidence = [self.journal.operation, self.version, self.prefix,
                    [(str(path), identity) for path, identity in self.created.items()]]
        self.digest = hashlib.sha256(json.dumps(evidence).encode()).hexdigest()
        return self.digest

    def remove(self, version):
        require(version == self.version and len(self.created) == len(self.paths))
        self.expected = _install_phases(version) + ['PACKAGE_STARTED', 'PACKAGE_PID', 'PACKAGE_EXIT']
        if version == NEW:
            self.expected.append('PACKAGES_FORWARD_VERIFIED')
        else:
            self.expected.extend(['PACKAGES_REVERSE_VERIFIED',
                                  'restore-compatible-cold-state-and-configuration'])
        rows = self._guard()
        index = self.expected.index('PACKAGE_STARTED', len(self.prefix))
        require(rows[len(self.prefix)]['sha256'] == self.digest
                and rows[index]['version'] == version
                and rows[index]['sha256'] == rows[index - 2]['sha256']
                and rows[index + 1]['pid'] > 0 and rows[index + 2]['status'] == 0)
        self.prefix = rows
        self.host.cold()
        _units(True)
        # Validate all identities before the first unlink. Keep the service
        # policy in place through reload and vendor fragment verification.
        for path in self.paths:
            self._guard()
            require(all(self._identity(p) == identity for p, identity in self.created.items()))
            path.unlink()
            _sync(path.parent)
            del self.created[path]
            if len(self.created) == 1:
                self._guard()
                _systemctl('daemon-reload')
                _units(False)
        self._guard()
        for path in self.paths:
            _absent(path)
        self.version = OLD if version == NEW else None
