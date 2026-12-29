"""Fresh API witness only. Run offline-approved LF sources under Python -IB."""
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sys
import time


def require(condition):
    if not condition:
        raise RuntimeError('API generation boundary')


# Keep the deployed UI operator and the seven-file initializer pin unchanged.
def load_supervisor():
    require(sys.flags.isolated and sys.dont_write_bytecode and os.getuid() == 0)
    source = Path(__file__).resolve().with_name('erp_edge_qa_ui.py')
    for item in (source, *source.parents):
        st = item.lstat()
        require(st.st_uid == 0 and not st.st_mode & 0o022 and not item.is_symlink())
    require(hashlib.sha256(source.read_bytes()).hexdigest() ==
            '9b3b791fa5e539b4d7a1fa567512a4ca3cc1e6163e212aa0a88da41d8b3b2ec8')
    spec = importlib.util.spec_from_file_location('qa_private_engine', source)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


GREEN = '7a8806c6a1e0cca6137e7e06a590d354b7e0ab545aac8066142506c6953ae9f9'
COMMIT = 'e18dd4579e0454de7827dcf6c210cc04d2129a76'
ROOT = Path('/srv/sabalanerp-qa')
REMOTE = ROOT / 'remote'
GIB = 1024**3


def preserved(proof, directory, private):
    require(proof['format'] == 'sabalan-qa-ui-preserved/v1' and proof['releaseAdmission'] is False)
    require(proof['manifestSha256'] == GREEN and re.fullmatch('ui-[0-9a-f]{32}', proof['generation']))
    require(proof['rawBytes'] == 11*GIB and proof['rawSha256'] == proof['readbackSha256'])
    for key in ('engineStopped', 'unmounted', 'custodyReleased', 'holdsPreserved', 'restoreVerified'):
        require(proof[key] is True)
    for key in ('rawSha256', 'archiveSha256', 'bootstrapSha256', 'promoteSha256', 'uiPlanSha256', 'shutdownSha256'):
        require(re.fullmatch('[0-9a-f]{64}', proof[key]))
    require(directory == ROOT / 'retained-ui' / proof['generation'])
    require(not directory.is_mount() and directory.stat().st_dev == ROOT.stat().st_dev)
    for item in (directory, directory.parent):
        st = item.lstat()
        require(item.resolve() == item and item.is_dir() and st.st_uid == 0 and st.st_mode & 0o777 == 0o700)
    # Both original decision sets must survive outside the stopped UI filesystem.
    decisions = []
    for operation, name in [('bootstrap', 'bootstrap'), ('promote', COMMIT)]:
        file = directory / (name + '.json')
        pin = proof[operation+'Sha256']
        decision = private(file, pin)
        require(decision.pop('operation') == operation and not decision.get('api'))
        require(decision['candidateCommit'] == COMMIT and decision['artifactManifestSha256'] == GREEN)
        private(directory / (file.name+'.artifact'), GREEN)
        for suffix, limit in [('.run', 32*1024**2), ('.sha256', 65)]:
            obj = directory / (file.name+suffix)
            st = obj.lstat()
            require(obj.resolve() == obj and obj.is_file() and st.st_uid == 0 and st.st_nlink == 1
                    and st.st_mode & 0o777 == 0o400 and 0 < st.st_size <= limit)
            data = obj.read_bytes()
            if suffix == '.run':
                require(hashlib.sha256(data).hexdigest() == decision['evidenceSha256'])
                require(json.loads(data)['qa']['planSha256'] == proof['uiPlanSha256'])
            else:
                require(data == (pin+'\n').encode())
        decisions.append(decision)
    require(decisions[0] == decisions[1])


def start(file, pin, old, old_plan_pin, handoff, proof_pin):
    supervisor = load_supervisor()
    private, run = supervisor.private, supervisor.run
    quiet, seal = supervisor.quiet, supervisor.seal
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
    green_pin = GREEN
    allocation = private(file, pin)
    require(allocation['format'] == 'sabalan-qa-api-allocation/v1' and allocation['releaseAdmission'] is False)
    require(allocation['preservationSha256'] == proof_pin and allocation['minimumEngineFree'] == 7494920192)
    proof = private(handoff, proof_pin)
    require(0 <= allocation['observedAt'] - proof['observedAt'] < 900000)
    require(0 <= time.time()*1000-proof['observedAt'] < 900000)
    preserved(proof, handoff.parent, private)
    require(0 <= time.time()*1000-allocation['observedAt'] < 900000)
    require(allocation['manifestSha256'] == green_pin and re.fullmatch('[a-f0-9]{64}', green_pin))
    require(allocation['cFree'] >= 4*GIB and allocation['dFree'] >= 4*GIB)
    disk = allocation['backing']
    require(disk['privateAcl'] is True and disk['bytes'] == 15*GIB)
    require(re.fullmatch(r'/mnt/c/Users/[A-Za-z0-9._-]+/sabalanerp-qa-[a-f0-9]{32}/data\.ext4', disk['path']))
    image = Path(disk['path'])
    require(image.resolve() == image and image.is_file() and image.stat().st_nlink == 1 and
            image.stat().st_size == disk['bytes'])
    require(image.parent.name[-32:] != proof['generation'][-32:])
    # This is the existing generation lock, distinct from the deployment FD9.
    # A missing lock or any live UI Engine is a custody failure.
    lock = os.open(ROOT / 'edge-generation.lock', os.O_RDWR | os.O_NOFOLLOW)
    st = os.fstat(lock)
    require(st.st_uid == 0 and st.st_nlink == 1 and st.st_mode & 0o777 == 0o600)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    quiet()
    for path in Path('/sys/class/block').glob('loop*/loop/backing_file'):
        require('/sabalanerp-qa-' + proof['generation'][-32:] + '/' not in path.read_text())
    require(not run('losetup', '-j', image))
    base = ROOT / ('api-' + image.parent.name[-32:])
    base.mkdir(mode=0o700)
    mount = base / 'filesystem'
    mount.mkdir()
    seal(base / 'claim.json', dict(allocation=pin, previous=old_plan_pin, green=green_pin, preservation=proof_pin))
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
    stat = os.statvfs(mount)
    require(stat.f_bavail * stat.f_frsize >= allocation['minimumEngineFree'])
    quiet()
    guard()
    preserved(private(handoff, proof_pin), handoff.parent, private)
    return supervisor.launch(mount, base, dev, guard, lock)


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 7)
        sys.exit(start(Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3]), sys.argv[4], Path(sys.argv[5]), sys.argv[6]))
    except Exception as error:
        print('QA_API_STOP_PRESERVE_STATE', type(error).__name__, file=sys.stderr)
        sys.exit(1)
