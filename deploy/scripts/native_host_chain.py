"""Read-only, offline verification of the pinned Noble host package chain."""
import hashlib
import json
import stat
import subprocess

import native_host_packages as packages
from native_host_packages import require


INDEXES = {
    'security.InRelease': 'da6a82f04420de014743fb3642ff75baf2c3b9e1c72abd7c84b967532f1fbbfd',
    'security.Packages': '63457f2bbd4364b8dc877647f9f1a686466cc3b469237af08958d7e113a9407b',
    'updates.InRelease': 'd94786e18ac61232bee531d9018da3192ca4a2b6eac5c80843f66c2528a71ee2',
    'updates.Packages': '20c09777aea3b54e537774aeaa77be46af153608b88fdf3bb3b9baf3c3b0ceb7',
}
SIGNER = 'F6ECB3762474EDA9D21B7022871920D1991BC93C'


def _read(path, digest):
    data = path.read_bytes()
    require(hashlib.sha256(data).hexdigest() == digest)
    return data


def _release(data):
    result = subprocess.run(
        ('/usr/bin/gpgv', '--keyring', '/usr/share/keyrings/ubuntu-archive-keyring.gpg',
         '--status-fd', '2', '--output', '-', '-'),
        input=data, capture_output=True, check=True, timeout=30, env=packages.ENV)
    signatures = [line.split()[2:3] for line in result.stderr.splitlines()
                  if line.startswith(b'[GNUPG:] VALIDSIG ')]
    require(signatures == [[SIGNER.encode()]])
    return result.stdout


def _check_release(source, release, data):
    lines = release.decode().splitlines()
    require([line for line in lines if line.startswith('Suite:')] == ['Suite: noble-' + source])
    require([line for line in lines if line.startswith('Codename:')] == ['Codename: noble'])
    require(lines.count('SHA256:') == 1)
    target = 'main/binary-amd64/Packages'
    entries = []
    for line in lines[lines.index('SHA256:') + 1:]:
        if not line.startswith(' '):
            break
        fields = line.split()
        if fields[-1:] == [target]:
            entries.append(fields)
    require(entries == [[hashlib.sha256(data).hexdigest(), str(len(data)), target]])


def _check_packages(directory, source, data):
    pending = {name for name in packages.PINS
               if (name == 'postgresql-client-common') == (source == 'updates')}
    expected = pending.copy()
    for record in data.split(b'\n\n'):
        if not record.startswith(b'Package: '):
            continue
        name = record.partition(b'\n')[0][9:].decode()
        if name not in expected:
            continue
        require(name in pending)
        pending.remove(name)
        version, arch, digest = packages.PINS[name]
        archive = _read(directory / (name + '.deb'), digest)
        fields = dict(Package=name, Version=version, Architecture=arch,
                      SHA256=digest, Size=str(len(archive)))
        lines = record.decode().splitlines()
        for key, value in fields.items():
            require([line for line in lines if line.startswith(key + ':')] == [f'{key}: {value}'])
    require(not pending)


def _check_indexes(indexes):
    require(indexes.is_absolute() and '..' not in indexes.parts)
    for path in (indexes, *indexes.parents):
        info = path.lstat()
        require(info.st_uid == 0 and stat.S_ISDIR(info.st_mode) and not info.st_mode & 0o022)
        if path == indexes:
            require(stat.S_IMODE(info.st_mode) == 0o700)
    require({path.name for path in indexes.iterdir()} == set(INDEXES))
    for name in INDEXES:
        info = (indexes / name).lstat()
        require(info.st_uid == 0 and info.st_nlink == 1 and stat.S_ISREG(info.st_mode)
                and stat.S_IMODE(info.st_mode) == 0o600)


def verify(directory, indexes):
    packages.verify_directory(directory)
    _check_indexes(indexes)
    for source in ('security', 'updates'):
        release = source + '.InRelease'
        index = source + '.Packages'
        payload = _release(_read(indexes / release, INDEXES[release]))
        data = _read(indexes / index, INDEXES[index])
        _check_release(source, payload, data)
        _check_packages(directory, source, data)
    evidence = dict(signer=SIGNER, indexes=INDEXES, packages=packages.PINS)
    return hashlib.sha256(json.dumps(evidence, sort_keys=True).encode()).hexdigest()
