"""Read the pinned private transcript only. No database or publication capability."""
import fcntl
import hashlib
import io
import json
import tarfile
import os
from pathlib import Path
import re
import stat
import subprocess
import sys


def require(condition):
    if not condition:
        raise ValueError('inconclusive')


def read(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
                and stat.S_IMODE(info.st_mode) in (0o400, 0o600))
        data = stream.read(65537)
        require(0 < len(data) <= 65536)
        return data


def docker(*args):
    return subprocess.check_output(['/usr/bin/docker', '--host', 'unix:///var/run/docker.sock', *args],
                                   env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}, timeout=15).decode().strip()


def check_current(intent):
    members = docker('ps', '--no-trunc', '-aq', '--filter', 'label=com.docker.compose.project=sabalanerp')
    require(sorted(members.splitlines()) == intent['ids'])
    require(len(intent['prior']) == 3)
    fields = ('{{.Id}} {{.Image}} {{.State.StartedAt}} {{.State.Pid}} {{.RestartCount}} '
              '{{with index .NetworkSettings.Networks "sabalanerp_app_network"}}'
              '{{.IPAddress}} {{.NetworkID}}{{end}} {{.State.Running}}')
    for row in intent['prior']:
        require(re.fullmatch('[a-f0-9]{64}', row[0]) and row[0] in intent['ids'])
        actual = docker('inspect', '--type=container', '--format', fields, row[0])
        require(actual.split() == [*map(str, row), intent['spec']['networkId'], 'true'])


def check_bundle(base, tools):
    folder = base / ('pair-tools-' + tools)
    require(folder.resolve(strict=True) == folder)
    archive = folder / 'pair.tgz'
    require(archive.is_file() and not archive.is_symlink() and archive.stat().st_size <= 8 * 1024**2)
    raw = archive.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == tools)
    inventory = {archive}
    total = 0
    with tarfile.open(fileobj=io.BytesIO(raw), mode='r:gz') as bundle:
        for member in bundle:
            path = folder / member.name
            require(path.is_relative_to(folder) and path.resolve(strict=True) == path and path not in inventory)
            inventory.add(path)
            if member.isdir():
                require(path.is_dir())
                continue
            total += member.size
            require(member.isfile() and path.is_file() and total <= 32 * 1024**2)
            require(path.stat().st_size == member.size and path.read_bytes() == bundle.extractfile(member).read())
    require(set(folder.rglob('*')) == inventory)
    for path in [folder, *inventory]:
        info = path.lstat()
        require(info.st_uid == 0 and not info.st_mode & 0o022 and not path.is_symlink())


def collect(nonce, checksum, build, tools, launch):
    require(os.getuid() == 0 and sys.flags.isolated and sys.flags.dont_write_bytecode)
    require(all(re.fullmatch('[a-f0-9]{64}', x) for x in (nonce, checksum, tools, launch)))
    require(re.fullmatch('erp_[a-f0-9]{32}', build))
    base = Path('/var/lib/sabalan-blue-green')
    folder = base / ('pair-' + nonce)
    for path in (base, folder):
        require(path.resolve(strict=True) == path and path.stat().st_uid == 0
                and not path.stat().st_mode & 0o022 and path.is_dir())
    require(stat.S_IMODE(folder.stat().st_mode) == 0o700)
    root = Path('/opt/sabalanerp')
    state = root / '.deploy-state'
    lock = state / 'deployment.lock'
    with lock.open('rb') as stream:
        fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        info = os.fstat(stream.fileno())
        require(lock.resolve(strict=True) == lock and stat.S_ISREG(info.st_mode)
                and info.st_uid == 0 and info.st_nlink == 1 and not info.st_mode & 0o022)
        for file in (root / 'reports/deploy/active-deployment-session.json',
                     state / 'system-recovery-backup-active.json', state / 'erp-blue-green'):
            require(not os.path.lexists(file))
        log = read(folder / 'run.log')
        require(hashlib.sha256(log).hexdigest() == checksum)
        api = 'backend-api-' + hashlib.sha256(build.encode()).hexdigest()[:48]
        names = ['intent', 'intent-frontend-green', 'birth-frontend-green', 'private-browser',
                 'intent-' + api, 'birth-' + api, 'parallel', 'stopped-' + api,
                 'stopped-frontend-green', 'returned']
        require(set(p.name for p in folder.iterdir()) == {'run.log', 'start.sh', 'authority', *(n + '.json' for n in names)})
        rows = {}
        for name, line in zip(names, log.decode('ascii').splitlines(), strict=True):
            raw = read(folder / (name + '.json'))
            require(line == name + ' ' + hashlib.sha256(raw).hexdigest())
            rows[name] = json.loads(raw)
        mode, manifest, session, token = read(folder / 'authority').decode('ascii').splitlines()
        require((mode, manifest, session) == ('observe', rows['intent']['spec']['pin'], nonce))
        require(re.fullmatch('[a-f0-9]{64}', token))
        raw = read(folder / 'start.sh')
        require(hashlib.sha256(raw).hexdigest() == launch)
        check_bundle(base, tools)
        launcher = raw.decode('ascii').splitlines()
        require(re.fullmatch(r'exec /usr/bin/node /var/lib/sabalan-blue-green/pair-tools-' + tools +
                             r'/deploy/scripts/erp-private-pair[.]mjs observe "[$]1" ' + token, launcher[-1]))
        require(not docker('ps', '-aq', '--filter', 'label=io.sabalan.private-observation=' + nonce))
        check_current(rows['intent'])
        require(os.path.samestat(info, lock.lstat()))
        return rows


if __name__ == '__main__':
    print(json.dumps(collect(*sys.argv[1:])))
