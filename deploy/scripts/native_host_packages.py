"""Read-only review of the five signed-index Noble host dependencies."""
from contextlib import contextmanager
import hashlib
import io
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tarfile
import tempfile


PINS = {
    'nginx-common': ('1.24.0-2ubuntu7.23', 'all',
                     'f42c5732fd61d6e61b4b6ff6c9b5b63809a500a5cf9664f33f038f28c17cb268'),
    'nginx': ('1.24.0-2ubuntu7.23', 'amd64',
              '55446abb0bdac0866b0d0d8df09cdee2ebcd575e89b985531329bf19b89615d3'),
    'libpq5': ('16.16-0ubuntu0.24.04.1', 'amd64',
               'd6277585db71a9e280b94129cd391df0f983c2dbc970da7c845e8f81e4cd6fe3'),
    'postgresql-client-16': ('16.16-0ubuntu0.24.04.1', 'amd64',
                             '035f46ef7c74e717ee1136f6483640ddd7295b516086d5c1df9bf5f840044587'),
    'postgresql-client-common': ('257build1.1', 'all',
                                 '696255bc15e9736edfcb8f7d0309deaf35d761233bd26e2db14d2ae8660a9602'),
}


def require(condition):
    if not condition:
        raise RuntimeError('Native host package evidence unavailable')


def review_simulation(output):
    expected = {f'{action} {name} ({version} local-deb [{arch}])'
                for name, (version, arch, _) in PINS.items() for action in ('Inst', 'Conf')}
    summary = False
    listed = None
    for line in output.splitlines():
        if line in expected:
            require(summary)
            expected.remove(line)
        elif re.fullmatch(r'0 upgraded, 5 newly installed, 0 to remove and \d+ not upgraded\.', line):
            require(not summary and listed is not None and sorted(listed) == sorted(PINS))
            summary = True
        elif line == 'The following NEW packages will be installed:':
            require(listed is None)
            listed = []
        elif listed is not None:
            require(not summary and line.startswith('  '))
            listed.extend(line.split())
        else:
            require(not summary and (line in (
                'Reading package lists...', 'Building dependency tree...', 'Reading state information...',
                'Suggested packages:', 'Recommended packages:',
                'The following packages were automatically installed and are no longer required:',
                "Use 'apt autoremove' to remove them.",
            ) or re.fullmatch(r'  [a-z0-9+.:| -]+', line)))
    require(not expected)
    return dict(mutationAllowed=False, simulationSha256=hashlib.sha256(output.encode()).hexdigest())


def review_baseline(inventory, service):
    require(inventory and sorted(service.splitlines()) ==
            ['ActiveState=inactive', 'LoadState=not-found', 'SubState=dead'])
    for line in inventory.splitlines():
        package, status = line.split('\t')
        require(status and package.split(':')[0] not in PINS)


ENV = dict(PATH='/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL='C')


def _read(*argv, env=ENV):
    result = subprocess.run(argv, env=env, stdin=subprocess.DEVNULL, capture_output=True,
                            check=True, timeout=90)
    require(not result.stderr)
    return result.stdout


def review_archive(path, name, *, installed=False):
    version, arch, digest = PINS[name]
    require(path.name == name + '.deb' and hashlib.sha256(path.read_bytes()).hexdigest() == digest)
    fields = _read('/usr/bin/dpkg-deb', '-f', path, 'Package', 'Version', 'Architecture')
    require(sorted(fields.decode().splitlines()) ==
            [f'Architecture: {arch}', f'Package: {name}', f'Version: {version}'])
    scripts = {}
    control = _read('/usr/bin/dpkg-deb', '--ctrl-tarfile', path)
    with tarfile.open(fileobj=io.BytesIO(control)) as archive:
        for member in archive:
            key = member.name.removeprefix('./')
            if key in ('preinst', 'postinst', 'prerm', 'postrm', 'config', 'triggers'):
                require(member.isfile() and key not in scripts)
                scripts[key] = hashlib.sha256(archive.extractfile(member).read()).hexdigest()
    data = _read('/usr/bin/dpkg-deb', '--fsys-tarfile', path)
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        for member in archive:
            target = Path('/') / member.name
            require('..' not in target.parts)
            try:
                current = target.lstat()
            except FileNotFoundError:
                require(not installed)
                continue
            if installed and member.isfile():
                require(stat.S_ISREG(current.st_mode) and current.st_uid == member.uid
                        and not current.st_mode & 0o022 and target.read_bytes() == archive.extractfile(member).read())
            elif installed and member.issym():
                require(stat.S_ISLNK(current.st_mode) and os.readlink(target) == member.linkname)
            else:
                require(member.isdir() and stat.S_ISDIR(current.st_mode))
    return dict(version=version, architecture=arch, sha256=digest, scripts=scripts)


@contextmanager
def _isolated_apt(directory, runtime):
    with tempfile.TemporaryDirectory(dir=runtime) as workspace:
        empty = Path(workspace) / 'empty'
        empty.mkdir()
        config = Path(workspace) / 'apt.conf'
        config.write_text(f'Dir::Etc::parts "{empty}";\nDir::Etc::main "/dev/null";\n')
        # With --no-download APT hands dpkg a relative filename unless the
        # exact archive is already present in its cache. Never use a shared cache.
        cache = Path(workspace) / 'archives'
        cache.mkdir()
        for name, (version, arch, digest) in PINS.items():
            data = (directory / (name + '.deb')).read_bytes()
            require(hashlib.sha256(data).hexdigest() == digest)
            (cache / f'{name}_{version}_{arch}.deb').write_bytes(data)
        options = ('--no-download', '--no-remove',
                   '--no-install-recommends', '-o', f'Dir::Cache::archives={cache}',
                   '-o', 'Dir::Etc::sourcelist=/dev/null',
                   '-o', f'Dir::Etc::sourceparts={empty}', '-o', 'Dir::Cache::pkgcache=',
                   '-o', 'Dir::Cache::srcpkgcache=', 'install',
                   *(str(directory / (name + '.deb')) for name in PINS))
        yield options, dict(ENV, APT_CONFIG=str(config))


def simulate(directory, *, runtime='/run'):
    with _isolated_apt(directory, runtime) as (options, env):
        output = _read('/usr/bin/apt-get', '--simulate', *options, env=env)
    return review_simulation(output.decode())


def verify_directory(directory):
    require(directory.is_absolute() and '..' not in directory.parts)
    for path in (directory, *directory.parents):
        info = path.lstat()
        require(info.st_uid == 0 and stat.S_ISDIR(info.st_mode) and not info.st_mode & 0o022)
        if path == directory:
            require(stat.S_IMODE(info.st_mode) == 0o700)
    require(set(p.name for p in directory.iterdir()) == {name + '.deb' for name in PINS})
    for name in PINS:
        info = (directory / (name + '.deb')).lstat()
        require(info.st_uid == 0 and stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                and not info.st_mode & 0o022)


def _lock():
    require(os.name == 'posix' and os.geteuid() == 0)
    path = Path('/opt/sabalanerp/.deploy-state/deployment.lock')
    info = os.fstat(9)
    require(path.resolve(strict=True) == path and os.path.samestat(info, path.lstat())
            and stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1)
    require(re.search(rf'^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\d+\s+'
                      rf'[0-9a-f]+:[0-9a-f]+:{info.st_ino}\s+0\s+EOF$',
                      Path('/proc/self/fdinfo/9').read_text(), re.MULTILINE))
    return info.st_dev, info.st_ino


def _inspect(directory):
    verify_directory(directory)
    release = Path('/etc/os-release').read_text().splitlines()
    require('ID=ubuntu' in release and 'VERSION_CODENAME=noble' in release
            and _read('/usr/bin/dpkg', '--print-architecture') == b'amd64\n'
            and not _read('/usr/bin/dpkg', '--audit'))
    inventory = _read('/usr/bin/dpkg-query', '-W', '-f=${binary:Package}\\t${Status}\\n')
    service = _read('/usr/bin/systemctl', 'show', '-p', 'LoadState,ActiveState,SubState', 'nginx.service')
    review_baseline(inventory.decode(), service.decode())
    for path in ('/etc/nginx', '/var/lib/nginx', '/var/log/nginx', '/run/nginx.pid',
                 '/etc/postgresql-common', '/etc/systemd/system/nginx.service.d'):
        try:
            Path(path).lstat()
        except FileNotFoundError:
            continue
        require(False)
    return dict(inventorySha256=hashlib.sha256(inventory).hexdigest(),
                nginx='not-found/inactive/dead', platform='ubuntu-noble-amd64',
                packages={name: review_archive(directory / (name + '.deb'), name) for name in PINS})


def review_host(directory):
    identity = _lock()
    evidence = _inspect(directory)
    plan = simulate(directory)
    require(identity == _lock() and evidence == _inspect(directory) and identity == _lock())
    return dict(verified=True, **plan, **evidence)


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 2)
        print(json.dumps(review_host(Path(sys.argv[1])), sort_keys=True))
    except (RuntimeError, ValueError, OSError, subprocess.SubprocessError, tarfile.TarError):
        print(json.dumps(dict(verified=False, mutationAllowed=False)))
        sys.exit(1)
