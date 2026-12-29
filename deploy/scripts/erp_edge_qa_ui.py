"""Start only a fresh private UI Engine. Never stop or remove another generation.

Run with Python -IB in an unshared private mount namespace cloned from the
verified SSHFS anchor, in the existing sabalanerp-qa network namespace.
"""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

ROOT = Path('/srv/sabalanerp-qa')
REMOTE = ROOT / 'remote'
GIB = 1024**3


def require(condition):
    if not condition:
        raise RuntimeError('UI generation boundary')


def run(*args):
    return subprocess.check_output(args, text=True, timeout=180, stderr=subprocess.PIPE).strip()


def private(file, pin):
    require(file.is_relative_to(ROOT) and not file.is_relative_to(REMOTE) and file.resolve() == file)
    st = file.lstat()
    require(file.is_file() and st.st_uid == 0 and st.st_nlink == 1 and
            st.st_mode & 0o777 == 0o400 and 0 < st.st_size <= 65536)
    data = file.read_bytes()
    require(hashlib.sha256(data).hexdigest() == pin)
    return json.loads(data)


def seal(file, item):
    with file.open('xb') as stream:
        os.fchmod(stream.fileno(), 0o400)
        stream.write(json.dumps(item, separators=(',', ':')).encode() + b'\n')
        stream.flush()
        os.fsync(stream.fileno())


def quiet():
    require(not Path('/run/docker.sock').exists())
    for proc in Path('/proc').glob('[0-9]*'):
        try:
            name = (proc / 'comm').read_text().strip()
        except ProcessLookupError:
            continue
        except FileNotFoundError:
            continue
        require(name not in ('dockerd', 'containerd') and not name.startswith('containerd-shim'))


def start(file, pin, green_pin, old, old_plan_pin):
    os.umask(0o077)
    require(sys.flags.isolated and os.getuid() == 0 and
            os.environ.get('WSL_DISTRO_NAME') == 'sabalanerp-qa')
    os.environ.clear()
    os.environ.update(PATH='/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL='C', HOME='/root')
    require(os.readlink('/proc/self/ns/mnt') != os.readlink('/proc/1/ns/mnt'))
    require(all('shared:' not in line and 'master:' not in line
                for line in Path('/proc/self/mountinfo').read_text().splitlines()))
    net = Path('/run/netns/sabalanerp-qa')
    require(net.stat().st_ino == Path('/proc/self/ns/net').stat().st_ino != Path('/proc/1/ns/net').stat().st_ino)
    require(run('findmnt','-n','-o','FSTYPE','--mountpoint','/sys/fs/cgroup') == 'cgroup2')
    require(Path('/sys/fs/cgroup/cgroup.controllers').is_file())
    plan = private(old, old_plan_pin)
    require(plan['applicationCommit'] == 'f0957f6366df809c5e1ef52571d3385f98a383c9' and
            plan['qaRoot'] == str(ROOT) and plan['backupHost'] != plan['productionBackupHost'])
    require(run('findmnt', '-n', '-o', 'SOURCE,FSTYPE', '--mountpoint', REMOTE).split() ==
            ['sabalan-qa-backup@' + plan['backupHost'] + ':/checkpoints', 'fuse.sshfs'])
    require('ro' in run('findmnt', '-n', '-o', 'OPTIONS', '--mountpoint', REMOTE).split(','))
    require(run('findmnt', '-n', '-o', 'FSTYPE', '--mountpoint', '/usr') == 'overlay')
    require('ro' in run('findmnt', '-n', '-o', 'OPTIONS', '--mountpoint', '/usr').split(','))
    require(plan['networkNamespaceIdentity'] == os.readlink('/proc/self/ns/net'))
    require(not Path('/opt/sabalanerp').is_mount())
    # The anchor retains the stopped generation's bind. Mask it under
    # the private /var/lib tmpfs, leaving the anchor and original intact.
    if Path('/var/lib/docker').is_mount():
        require(old.parent.parent.is_relative_to(ROOT) and
                Path('/var/lib/docker').samefile(old.parent.parent / 'docker'))
    allocation = private(file, pin)
    require(allocation['format'] == 'sabalan-qa-ui-allocation/v1' and allocation['releaseAdmission'] is False)
    require(0 <= time.time()*1000-allocation['observedAt'] < 900000)
    require(allocation['manifestSha256'] == green_pin and re.fullmatch('[a-f0-9]{64}', green_pin))
    require(allocation['cFree'] >= 4*GIB and allocation['dFree'] >= 4*GIB)
    disk = allocation['backing']
    require(disk['privateAcl'] is True and disk['bytes'] == 11*GIB)
    require(re.fullmatch(r'/mnt/c/Users/[A-Za-z0-9._-]+/sabalanerp-qa-[a-f0-9]{32}/data\.ext4', disk['path']))
    image = Path(disk['path'])
    require(image.resolve() == image and image.is_file() and image.stat().st_nlink == 1 and
            image.stat().st_size == disk['bytes'])
    lock = os.open(ROOT / 'edge-generation.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    quiet()
    require(not run('losetup', '-j', image))
    base = ROOT / ('ui-' + image.parent.name[-32:])
    base.mkdir(mode=0o700)
    mount = base / 'filesystem'
    mount.mkdir()
    seal(base / 'claim.json', dict(allocation=pin, previous=old_plan_pin, green=green_pin))
    # Never format a preexisting filesystem or an already-used backing file.
    dev = run('losetup', '--find', '--show', image)
    require(re.fullmatch('/dev/loop[0-9]+', dev))
    sysroot = Path('/sys/class/block') / Path(dev).name

    def guard():
        require((sysroot / 'loop/backing_file').read_text().strip() == str(image))
        require(all(int((sysroot / 'loop' / name).read_text()) == 0 for name in ('offset', 'sizelimit')))
        require(int((sysroot / 'size').read_text())*512 == disk['bytes'])
        require(run('losetup', '-j', image).split(':', 1)[0] == dev and '\n' not in run('losetup', '-j', image))

    guard()
    zero = bytes(4*1024**2)
    with open(dev, 'rb') as stream:
        for _ in range(disk['bytes']//len(zero)):
            require(stream.read(len(zero)) == zero)
        require(not stream.read(1))
    guard()
    quiet()
    run('mkfs.ext4', '-q', '-m', '1', '-E', 'nodiscard,lazy_itable_init=0,lazy_journal_init=0', dev)
    run('mount', '-t', 'ext4', '-o', 'nosuid', dev, mount)
    require(run('findmnt', '-n', '-o', 'SOURCE', '--mountpoint', mount) == dev)
    for name in ('docker', 'application', 'tools', 'operators', 'net', 'interop'):
        (mount / name).mkdir()
    return launch(mount, base, dev, guard, lock)


def launch(mount, base, dev, guard, lock):
    require(os.fstat(lock).st_ino == (ROOT / 'edge-generation.lock').stat().st_ino)
    net = Path('/run/netns/sabalanerp-qa')
    require(net.stat().st_ino == Path('/proc/self/ns/net').stat().st_ino != Path('/proc/1/ns/net').stat().st_ino)
    require(run('findmnt','-n','-o','FSTYPE','--mountpoint','/sys/fs/cgroup') == 'cgroup2')
    require(Path('/sys/fs/cgroup/cgroup.controllers').is_file())
    guard()
    run('mount', '--bind', '/run/WSL', mount / 'interop')
    saved = mount / 'net/qa'
    if not saved.exists():
        saved.touch(exist_ok=False)
    require(saved.is_file() and not saved.is_symlink() and not saved.is_mount() and saved.stat().st_size == 0)
    run('mount', '--bind', net, saved)
    for target in ('/run', '/var/lib'):
        run('mount', '-t', 'tmpfs', '-o', 'nosuid,nodev,mode=755', 'tmpfs', target)
    for target in ('/run/netns', '/run/WSL', '/var/lib/docker'):
        Path(target).mkdir()
    net.touch(exist_ok=False)
    for source, target in [(saved, net), (mount / 'interop', '/run/WSL'),
                           (mount / 'docker', '/var/lib/docker'), (mount / 'application', '/opt/sabalanerp'),
                           (mount / 'tools', '/usr/local/bin')]:
        run('mount', '--bind', source, target)
    require(net.stat().st_ino == Path('/proc/self/ns/net').stat().st_ino)
    require(Path('/var/lib/docker').stat().st_dev == mount.stat().st_dev)
    require(Path('/var/lib/docker').samefile(mount / 'docker'))
    quiet()
    guard()
    with (base / 'daemon-log').open('xb') as log:
        proc = subprocess.Popen(['/usr/bin/dockerd', '--host=unix:///run/docker.sock',
            '--pidfile=/run/docker.pid', '--data-root=/var/lib/docker', '--bridge=none',
            '--iptables=true', '--ip6tables=false', '--exec-opt', 'native.cgroupdriver=cgroupfs',
            '--feature', 'containerd-snapshotter=true', '--log-level=warn'],
            stdin=subprocess.DEVNULL, stdout=log, stderr=log)
        pid = Path('/proc') / str(proc.pid)
        seal(base / 'daemon.json', dict(pid=proc.pid, birth=(pid / 'stat').read_text().split()[21],
             mount=os.readlink(pid / 'ns/mnt'), net=os.readlink(pid / 'ns/net'), device=dev))
        print(json.dumps(dict(generation=str(base), pid=proc.pid, releaseAdmission=False)), flush=True)
        return proc.wait()


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 6)
        sys.exit(start(Path(sys.argv[1]), sys.argv[2], sys.argv[3], Path(sys.argv[4]), sys.argv[5]))
    except Exception as error:
        print('QA_UI_STOP_PRESERVE_STATE', type(error).__name__, file=sys.stderr)
        sys.exit(1)
