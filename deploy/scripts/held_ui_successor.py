"""64cb successor. Execution requires independent disposition, allocation and startup decisions."""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import select
import stat
import sys
import time

S = Path('/srv/sabalanerp-qa/ui-64cb7491bd874964ab705bfaed0c321c/synthetic')
ANCHOR = S.parent.parent/'blue-green-f0957f63-qenencyd/mount-f0779377/synthetic/bootstrap-target.json'
ANCHOR_PIN = '7d8f5137335672b090b113780d5642345e5e81bcc282820e55558d1bd6da0207'
TRANSFER = 'bc7dfbd11c0d2cc97147ca7f159b6907331ccca1d8e681c0de1babd5025ebb46'
START = '9b3b791fa5e539b4d7a1fa567512a4ca3cc1e6163e212aa0a88da41d8b3b2ec8'
WINDOWS = 'f8a46818e0fc60ef29ccb07a72e37c414c9d29f8eb98a2833303d7d0ed91f162'
ALLOCATOR = '681fdffdb363fe9be5827ee7be5ba8f0ad081ab797b824d76bb33b7fa29d66d1'
IN = S/'vault-review'
CLAIM = S/'generation-transfer-once'


def check(ok):
    if not ok:
        raise ValueError('inherited UI boundary')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def library(name, pin):
    file = S/name
    st = file.lstat()
    check(file.resolve() == file and stat.S_ISREG(st.st_mode) and st.st_uid == 0 and
          stat.S_IMODE(st.st_mode) == 0o400 and st.st_nlink == 1 and sha(file.read_bytes()) == pin)
    return runpy.run_path(str(file))


def fresh(g):
    check(type(g['issuedAt']) is type(g['deadline']) is int and
          g['issuedAt'] <= time.time_ns()//1000000 < g['deadline'] <= g['issuedAt']+900000)


def flags(g):
    for k in ('independentReview','referenceAware','exclusiveWindow','twoRecoveryPoints',
              'holdsPreserved','recoverableOffsite','locksVerified','noActiveOperation'):
        check(g[k] is True)
    check(g['releaseAdmission'] is False and g['releaseGeneration'] is False)


def successor(mode, pin):
    os.umask(0o077)
    check(sys.flags.isolated and sys.dont_write_bytecode and sys.platform == 'linux' and os.uname().machine == 'x86_64')
    check(os.getuid() == os.geteuid() == os.getgid() == os.getegid() == 0 and Path.cwd() == S)
    check(os.environ.get('WSL_DISTRO_NAME') == 'sabalanerp-qa')
    check(mode in ('permit','start') and Path(__file__) == S/'held_ui_successor.py')
    check(sha(Path('/proc/sys/kernel/random/boot_id').read_bytes()) ==
          'c89c6f577a9106f0c8eb6abb752de6f5d901c2fa47ddcb9cbefbeb09552feb40')
    check(Path('/proc/self/ns/pid').stat().st_ino == 4026532850)
    for d in (S, IN, CLAIM):
        st = d.lstat()
        check(d.resolve() == d and st.st_uid == 0 and stat.S_IMODE(st.st_mode) == 0o700
              and st.st_dev == os.makedev(8,112))
    t = library('held_ui_transfer.py', TRANSFER)
    ui = library('erp_edge_qa_ui.py', START)
    obj, proof, raw = t['obj'], t['proof'], t['raw']
    g = obj(IN/(mode+'.json'), pin)
    raw(Path(__file__), g['operatorSha256'])
    check(g['format'] == 'held-ui-successor/v1' and g['operation'] == t['OP'] and g['generation'] == t['OLD'])
    check(g['action'] == ('REVIEW_SOURCE_ONLY' if mode == 'permit' else 'START_ONE_EMPTY_UI'))
    check(g['engineAuthorized'] is (mode == 'start') and g['deletionAuthorized'] is False)
    check(g['safety452Preserved'] is True and g['restored439Preserved'] is True and g['durableKeyVerified'] is True)
    for key in ('nonce','referenceReviewSha256','localSixSha256','reservation'):
        check(re.fullmatch('[a-f0-9]{64}', g[key]))
    flags(g)
    fresh(g)
    check(not os.path.lexists(CLAIM/'hold.json'))
    custody = obj(CLAIM/'custody.json', g['custody'])
    accept = obj(IN/'accept.json', custody['authorization'])
    ready = obj(CLAIM/'ready.json', custody['readySha256'])
    receive = obj(IN/'receive.json', ready['authorization'])
    check(custody['passiveEscrow'] is True and custody['generationHeld'] is True
          and custody['priorGenerationReleased'] is False and custody['at'] < g['issuedAt'])
    check(ready['previousPid'] == 142890 and ready['previousFd'] == 11 and ready['detachedSha256'] == t['DETACHED'])
    check(ready['authorization'] == accept['receiveSha256'] and accept['readySha256'] == custody['readySha256'])
    check(accept['passiveEscrowApproved'] is True and accept['bothDescriptionsVerified'] is True)
    for record in (custody, accept, ready, receive):
        check(record['generation'] == t['OLD'] and record['operation'] == t['OP'] and
              record['reservation'] == g['reservation'] and record['releaseGeneration'] is False)
    check(receive['operatorSha256'] == accept['operatorSha256'] == ready['operatorSha256'] == TRANSFER)
    check(len({g['nonce'],accept['nonce'],receive['nonce'],g['reservation']}) == 4)
    receipt = t['vault'](receive['vault'])
    check(receipt['archiveSha256'] == ready['archiveSha256'] and ready['rawSha256'] == t['RAW'])
    check(ready['readback'] == receive['vault']['readback']['sha256'])
    holder = os.pidfd_open(142890)
    receiver = os.pidfd_open(ready['pid'])
    proc = Path('/proc',str(ready['pid']))
    n = ready['generationFd']

    def owners():
        check(not select.select([receiver,holder],[],[],0)[0] and not os.path.lexists(CLAIM/'hold.json'))
        check((proc/'stat').read_text().rsplit(')',1)[1].split()[19] == ready['birth'])
        check(sha((proc/'cmdline').read_bytes()) == ready['commandSha256'])
        check(proc.stat().st_uid == 0 and os.readlink(proc/'exe') == '/usr/bin/python3.12')
        check((proc/'syscall').read_text().split()[0] == '34')
        check((t['HOLDER']/'syscall').read_text().split()[0] == '34')
        for p, fd in ((proc,n),(t['HOLDER'],11)):
            t['locked'](p/'fd'/str(fd), p/'fdinfo'/str(fd))
        t['inventory'](receive['offlineEvidenceSha256'])

    owners()
    t['held'](holder, reclaimed=mode == 'start')
    if mode == 'permit':
        check([(Path('/proc/self/ns')/k).stat().st_ino for k in ('mnt','net')] == [4026532848,4026531833])
        check(g['sourceOnly'] is True and g['windows'] == WINDOWS and g['readback'] == ready['readback'])
        key = proof(receive['vault']['commit'])['keyPin']
        check(g['keyPin'] == key and g['archiveSha256'] == receipt['archiveSha256'])
        check(g['readbackVerifiedAt'] <= g['issuedAt'] and 0 <= t['now']()-g['readbackVerifiedAt'] < 900000)
        t['held'](holder)
        owners()
        fresh(g)
        result = t['seal']('permit.json', format='held-ui-disposition-permit/v1', authorization=pin,
                           custody=g['custody'], reservation=g['reservation'], readback=ready['readback'],
                           archiveSha256=receipt['archiveSha256'], vaultId=receipt['id'], keyPin=key,
                           rawBytes=t['SIZE'], rawSha256=t['RAW'], detached=t['DETACHED'],
                           nonce=g['nonce'], deadline=g['deadline'], windows=WINDOWS)
        print('HELD_UI_PERMIT', result, flush=True)
        return
    permit = obj(CLAIM/'permit.json',g['permit'])
    prior = obj(IN/'permit.json',permit['authorization'])
    reclaim = proof(g['windows'])
    disposition = proof(g['disposition'])
    allocation = proof(g['allocation'])
    reserve = proof(g['reserve'])
    check(permit['format'] == 'held-ui-disposition-permit/v1' and permit['vaultId'] == receipt['id'])
    check(reclaim['format'] == 'held-ui-windows-reclaim/v1' and reclaim['operatorSha256'] == WINDOWS)
    check(reclaim['action'] == 'RECLAIM_ONLY_64CB_SOURCE_ONCE' and reclaim['sourceOnly'] is True)
    check(reserve['format'] == 'held-ui-reservation/v1' and reserve['operatorSha256'] == ALLOCATOR)
    check(reserve['action'] == 'ALLOCATE_ONE_EMPTY_UI' and reserve['priorMandateReleased'] is True)
    check(reserve['vaultId'] == reclaim['vaultId'] == receipt['id'])
    for item in (prior, permit, reclaim, disposition, reserve):
        check(item['custody'] == g['custody'] and item['reservation'] == g['reservation'])
        check(item['releaseGeneration'] is False and item['engineAuthorized'] is False)
    for item in (reclaim, reserve, prior):
        flags(item)
    check(disposition['format'] == 'held-ui-source-reclaimed/v1' and disposition['rawBytes'] == t['SIZE'])
    check(disposition['authorization'] == g['windows']['sha256'] and disposition['permit'] == reclaim['permit'] == g['permit'])
    check(disposition['readback'] == permit['readback'] == reclaim['readback'] == ready['readback'])
    check(disposition['rawSha256'] == permit['rawSha256'] == reclaim['rawSha256'] == t['RAW'])
    check(disposition['detached'] == permit['detached'] == t['DETACHED'])
    check(permit['at'] < reclaim['issuedAt'] <= disposition['at'] <= reclaim['deadline'] <= permit['deadline'])
    check(disposition['at'] < reserve['issuedAt'] <= allocation['observedAt'] < reserve['deadline'])
    check(reserve['disposition'] == allocation['disposition'] == g['disposition']['sha256'])
    check(allocation['authorization'] == g['reserve']['sha256'] and allocation['reservation'] == g['reservation'])
    check(allocation['observedAt'] < g['issuedAt'] and g['priorMandateReleased'] is True and g['emptyOnly'] is True)
    check(g['seedAuthorized'] is False and g['anchorPlanSha256'] == ANCHOR_PIN)
    check(g['newGeneration'] == 'ui-'+Path(allocation['backing']['path']).parent.name[-32:])
    check(g['newGeneration'] != t['OLD'] and not os.path.lexists(t['ROOT']/g['newGeneration']))
    for record,expected in [(disposition,{'authorization':g['windows']['sha256'],'permit':g['permit'],'rawSha256':t['RAW']}),
                            (allocation,{'authorization':g['reserve']['sha256'],'reservation':g['reservation']})]:
        check(json.loads(raw(IN/(record['intent']+'.json'),record['intent'])) == expected)
    fn = ctypes.CDLL(None,use_errno=True).pidfd_getfd
    fn.argtypes = (ctypes.c_int, ctypes.c_int, ctypes.c_uint)
    fn.restype = ctypes.c_int
    lock = fn(receiver,n,0)
    check(lock >= 3 and not os.get_inheritable(lock))

    def guard_lock():
        owners()
        t['locked'](Path('/proc/self/fd')/str(lock), Path('/proc/self/fdinfo')/str(lock))
        check(not os.path.lexists(t['SOURCE']))
        fresh(g)

    guard_lock()
    check(g['newMountNamespace'] == os.readlink('/proc/self/ns/mnt'))
    check(Path('/proc/self/ns/mnt').stat().st_ino not in (4026532848,4026532942,4026532951))
    check(Path('/proc/self/ns/net').stat().st_ino == 4026532866)
    anchor_file = ANCHOR.parent.parent/'ready'
    check(anchor_file.resolve() == anchor_file and anchor_file.stat().st_uid == 0)
    anchor_bytes = anchor_file.read_bytes()
    check(sha(anchor_bytes) == g['anchorReadySha256'])
    anchor = json.loads(anchor_bytes)
    p = Path('/proc',str(anchor['pid']))
    check((p/'stat').read_text().rsplit(')',1)[1].split()[19] == str(anchor['start']))
    check(os.readlink(p/'ns/mnt') == anchor['mount'] != g['newMountNamespace'])
    check(str(anchor['net']) == '4026532866')
    for location in ('srv/sabalanerp-qa/remote','usr','var/lib/docker'):
        check((p/'root'/location).samefile(Path('/')/location))
    for p in Path('/proc').glob('[0-9]*'):
        try:
            if p.name != str(os.getpid()):
                check((p/'ns/mnt').stat().st_ino != Path('/proc/self/ns/mnt').stat().st_ino)
        except (FileNotFoundError, ProcessLookupError):
            check(not p.exists())
    return boot(ui,t,g,pin,lock,guard_lock)


def boot(ui,t,g,start_pin,lock,guard_lock):
    ROOT, REMOTE, GIB = ui['ROOT'], ui['REMOTE'], ui['GIB']
    require, private, quiet, run, seal = check, ui['private'], ui['quiet'], ui['run'], ui['seal']
    old, old_plan_pin, green_pin = ANCHOR, ANCHOR_PIN, t['GREEN']
    file, pin = Path(g['allocation']['file']), g['allocation']['sha256']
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
    require(str(image.parent.parent) == '/mnt/c/Users/PC')
    require(re.fullmatch('ui-[0-9a-f]{32}', g['newGeneration']))
    st = image.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_ino == g['newInode'] and st.st_ino != 4503599627403882)
    require(not os.path.lexists(CLAIM/'start.json'))
    guard_lock()
    quiet()
    require(not run('losetup', '-j', image))
    base = ROOT / ('ui-' + image.parent.name[-32:])
    require(base.name == g['newGeneration'])
    guard_lock()
    me = Path('/proc/self')
    startup = t['seal']('start.json', authorization=start_pin, reservation=g['reservation'],
                        custody=g['custody'], allocation=pin, newGeneration=base.name, generationFd=lock,
                        disposition=g['disposition']['sha256'], pid=os.getpid(), birth=(me/'stat').read_text().rsplit(')',1)[1].split()[19],
                        commandSha256=sha((me/'cmdline').read_bytes()), mount=g['newMountNamespace'],
                        operatorSha256=g['operatorSha256'], seedAuthorized=False, emptyEngineOnly=True)
    base.mkdir(mode=0o700)
    t['sync'](base.parent)
    mount = base / 'filesystem'
    mount.mkdir()
    seal(base / 'claim.json', dict(allocation=pin, previous=old_plan_pin, green=green_pin, startup=startup))
    t['sync'](base)
    # Never format a preexisting filesystem or an already-used backing file.
    guard_lock()
    require(os.path.samestat(st, image.lstat()))
    dev = run('losetup', '--find', '--show', image)
    require(re.fullmatch('/dev/loop[0-9]+', dev))
    sysroot = Path('/sys/class/block') / Path(dev).name

    def guard():
        guard_lock()
        require(0 <= time.time()*1000-allocation['observedAt'] < 900000)
        require(os.path.samestat(st, image.lstat()))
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
    status = ui['launch'](mount, base, dev, guard, lock)
    t['seal']('engine-exit.json', startup=startup, exitCode=status, cleanShutdownProven=False)
    return status


if __name__ == '__main__':
    try:
        check(len(sys.argv) == 3)
        sys.exit(successor(sys.argv[1],sys.argv[2]))
    except Exception as exc:
        lines = []
        tb = exc.__traceback__
        while tb:
            lines.append(tb.tb_lineno)
            tb = tb.tb_next
        sys.exit('HELD_UI_SUCCESSOR_REFUSED:'+type(exc).__name__+':'+str(lines))
