"""Independent empty UI only after protected failed-witness disposition."""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import stat
import sys
import time

S = Path('/srv/sabalanerp-qa/ui-64cb7491bd874964ab705bfaed0c321c/synthetic')
ANCHOR = S.parent.parent/'blue-green-f0957f63-qenencyd/mount-f0779377/synthetic/bootstrap-target.json'
ANCHOR_PIN = '7d8f5137335672b090b113780d5642345e5e81bcc282820e55558d1bd6da0207'
TRANSFER = 'bc7dfbd11c0d2cc97147ca7f159b6907331ccca1d8e681c0de1babd5025ebb46'
START = '9b3b791fa5e539b4d7a1fa567512a4ca3cc1e6163e212aa0a88da41d8b3b2ec8'
ALLOCATOR = '95fb6c27777ccf7ead966b3a6b24070383bada969c294dff4c02ab1fff38d5af'
ROOT = S.parent.parent
GEN = 'ui-9a9bac9b5b2740488a7a0c3dcd03832f'
IN = ROOT/GEN/'disposed-next-ui-review'
CLAIM = ROOT/GEN/'next-ui-once'
CUSTODY = '1e85b0d9c10b3bee2a5d70e9c94b23cd89fc1529ce4ac6bc68b8423cc08e3881'
OLD_SOURCE = Path('/mnt/c/Users/PC/sabalanerp-qa-'+GEN[3:]+'/data.ext4')
REVIEWER = '43916b5f987c294db622d0e208edd9d29fd6663d2603c664940f13cb568bc748'
PROBE = 'e26de7a65d6aa87734b25e19636d345edc22b5951227f187eff6173d55050a06'
CLOSURE = '5307498ec7c3e1731a49082b848e8e18ef7f1824e86df1175e45bed21a4d7512'
D = ROOT/GEN/'failed-disposition'
PROBE_IN = ROOT/GEN/'failed-disposition-review'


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



def now():
    return time.time_ns()//1000000


def unique(items):
    result = dict(items)
    check(len(items)==len(result))
    return result


def read(file, pin):
    st = file.lstat()
    check(file.parent in (IN,CLAIM) and file.resolve(strict=True)==file and stat.S_ISREG(st.st_mode)
          and st.st_dev==os.makedev(8,112) and st.st_uid==0 and stat.S_IMODE(st.st_mode)==0o400
          and st.st_nlink==1 and 0<st.st_size<=65536)
    data=file.read_bytes()
    check(sha(data)==pin and os.path.samestat(st,file.lstat()))
    return json.loads(data,object_pairs_hook=unique)


def seal(name, **fields):
    check(name in ('accepted.json','start.json','engine-exit.json'))
    data=json.dumps(dict(fields,at=now(),releaseAdmission=False,seedAuthorized=False,
                         releaseGeneration=False,apiAdmission=False,deletionAuthorized=False),
                    sort_keys=True,separators=(',',':')).encode()+b'\n'
    path=CLAIM/name
    with path.open('xb') as f:
        os.fchmod(f.fileno(),0o400)
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    sync(CLAIM)
    read(path,sha(data))
    return sha(data)


def sync(path):
    fd=os.open(path,os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def guard_history():
    for directory in (ROOT/'api-admission/review', PROBE_IN):
        for name in ('reserve','allocation','start','confirm'):
            check(not os.path.lexists(directory/(name+'.json')))
    for path in (ROOT/GEN/'failed-closure-once/hold.json', ROOT/GEN/'failed-transport-once/hold.json',
                 ROOT/'api-admission/disposition-9a9b',PROBE_IN/'hold.json',D/'hold.json',OLD_SOURCE,IN/'hold.json',CLAIM/'hold.json',ROOT/'api-admission/start-once',
                 ROOT/GEN/'closure-once',ROOT/GEN/'transport-once',CLAIM/'engine-exit.json'):
        check(not os.path.lexists(path))
    check(OLD_SOURCE.parent.resolve(strict=True)==OLD_SOURCE.parent)
    for path in Path('/sys/class/block').glob('loop*/loop/backing_file'):
        check(path.read_text().strip()!=str(OLD_SOURCE))


def custody(*, live=False):
    check(sys.flags.isolated and sys.dont_write_bytecode and sys.platform=='linux'
          and os.getuid()==os.geteuid()==os.getgid()==os.getegid()==0)
    check(Path(__file__)==IN/'fresh_ui_launch.py' and os.environ.get('WSL_DISTRO_NAME')=='sabalanerp-qa')
    check(sha(Path('/proc/sys/kernel/random/boot_id').read_bytes())=='c89c6f577a9106f0c8eb6abb752de6f5d901c2fa47ddcb9cbefbeb09552feb40')
    check(Path('/proc/self/ns/pid').stat().st_ino==4026532850)
    t=library('held_ui_transfer.py',TRANSFER)
    for folder in (S,IN,ROOT/GEN):
        t['directory'](folder)
    checker=D/'failed_ui_probe.py'
    st=checker.lstat()
    check(checker.resolve()==checker and stat.S_ISREG(st.st_mode) and st.st_uid==0 and
          stat.S_IMODE(st.st_mode)==0o400 and st.st_nlink==1 and sha(checker.read_bytes())==PROBE)
    review=runpy.run_path(str(checker))
    # The probe also checks an empty host, required through the pre-start
    # boundary. At freeze use the audited detached history with both holders.
    closure=ROOT/GEN/'failed-closure-review/failed_ui_closure.py'
    review['raw'](closure,CLOSURE,256*1024)
    if live:
        check((CLAIM/'start.json').is_file())
        review=runpy.run_path(str(closure))
    _,receiver,holder,guard=review['escrow'](t)
    guard_history()
    return t,receiver,guard


def verify_custody(pin, *, live=False):
    t,receiver,guard=custody(live=live)
    t['directory'](CLAIM)
    accepted=read(CLAIM/'accepted.json',pin)
    check(accepted['format']=='fresh-ui-accepted/v1' and accepted['custody']==CUSTODY and accepted['generation']==GEN)
    check(accepted['operatorSha256']==sha(Path(__file__).read_bytes()) and accepted['allocator']==ALLOCATOR)
    disposed=read(IN/'disposed.json',accepted['disposition'])
    st=OLD_SOURCE.parent.lstat()
    check((st.st_dev,st.st_ino)==(int(disposed['identity']['wslDevice']),int(disposed['identity']['wslParent'])))
    check(disposed['rawSha256']==accepted['rawSha256'] and disposed['generation']==GEN)
    check(accepted['sourceDisposed'] is True and accepted['reviewer']==REVIEWER)
    auth=read(IN/'accept.json',accepted['authorization'])
    for k in ('newGeneration','generation','custody','reservation','review','disposition','nonce','deadline'):
        check(auth[k]==accepted[k])
    check(read(IN/'review-disposition.json',auth['final'])['result']==auth['disposition'])
    check(read(IN/'next-ui.json',auth['review'])['previous']==auth['final'])
    review=runpy.run_path(str(D/'failed_ui_probe.py'))
    review['raw'](D/'result.json',auth['disposition'])
    review['raw'](IN/'failed_ui_disposed_next.py',REVIEWER,256*1024)
    guard()
    return accepted,t,receiver,guard


def authorize(g,action):
    fresh(g)
    check(g['nonce']!=g['reservation'])
    check(g['generation']==GEN and g['custody']==CUSTODY and g['action']==action)
    check(re.fullmatch('ui-[0-9a-f]{32}',g['newGeneration']) and g['newGeneration'] not in (GEN,S.parent.name))
    for k in ('nonce','reservation','review','disposition'):
        check(re.fullmatch('[a-f0-9]{64}',g[k]))
    for k in ('referenceAware','exclusiveWindow','twoRecoveryPoints','holdsPreserved','recoverableOffsite',
              'locksVerified','priorMandateReleased','noActiveOperation','independentReview','sourceDisposed',
              'permanentHold','sixHealthy'):
        check(g[k] is True)
    for k in ('releaseAdmission','releaseGeneration','deletionAuthorized','seedAuthorized','apiAdmission'):
        check(g[k] is False)
    check(g['engineAuthorized'] is (action=='START_EMPTY_UI_ONLY'))
    check(g['allocationAuthorized'] is (action=='ALLOCATE_ACCEPTED_UI_ONLY'))
    operator=ALLOCATOR if g['allocationAuthorized'] else sha(Path(__file__).read_bytes())
    check(g['operatorSha256']==operator)


def validate_review(g):
    final=read(IN/'review-disposition.json',g['final'])
    review=read(IN/'next-ui.json',g['review'])
    rb=read(IN/'second-readback.json',final['technical'])
    check(g['deadline']<=rb['observedAt']+900000)
    check(final['result']==g['disposition'] and review['previous']==g['final'])
    check(final['operatorSha256']==review['operatorSha256']==REVIEWER)
    check(review['issuedAt']<=g['issuedAt'] and g['deadline']<=min(review['deadline'],final['deadline']))
    check(g['nonce'] not in (review['nonce'],final['nonce']))
    check(g['allocator']==ALLOCATOR and g['deadline']<=g['issuedAt']+900000)
    for pin in review['observations'].values():
        check(re.fullmatch('[a-f0-9]{64}',pin))
    for key in ('localSix','capacity','recoveryPoints','reservation','isolation'):
        item=read(IN/('next-'+key+'.json'),review['observations'][key])
        check(g['deadline']<=item['observedAt']+900000)
        if key=='capacity':
            for site in ('production','qa'):
                check(g['deadline']<=item[site]['observedAt']+900000)
    for k in ('newGeneration','generation','custody','reservation'):
        check(g[k]==review[k]==final[k])
    reviewer=IN/'failed_ui_disposed_next.py'
    st=reviewer.lstat()
    check(reviewer.resolve()==reviewer and stat.S_ISREG(st.st_mode) and st.st_uid==0
          and stat.S_IMODE(st.st_mode)==0o400 and st.st_nlink==1 and sha(reviewer.read_bytes())==REVIEWER)
    out=subprocess.check_output(['/usr/bin/python3','-IB',str(reviewer),g['final'],g['review']],
                                timeout=120,stdin=subprocess.DEVNULL,stderr=subprocess.PIPE)
    check(out==('DISPOSED_NEXT_UI_REVIEW_ONLY '+g['review']+'\n').encode())


def accept(pin):
    t,_,guard=custody()
    g=read(IN/'accept.json',pin)
    authorize(g,'ACCEPT_DISPOSED_UI_ONLY')
    check(g['format']=='fresh-ui-accept/v1' and g['reviewer']==REVIEWER)
    check(not os.path.lexists(CLAIM) and Path.cwd()==IN)
    result=read(IN/'disposed.json',g['disposition'])
    check(result['format']=='failed-ui-disposed/v1' and result['custody']==CUSTODY
          and result['generation']==GEN and result['rawBytes']==11*1024**3 and result['at']<g['issuedAt'])
    check(re.fullmatch('[0-9a-f]{64}',result['rawSha256']))
    validate_review(g)
    guard()
    guard_history()
    fresh(g)
    CLAIM.mkdir(mode=0o700)
    sync(CLAIM.parent)
    t['directory'](CLAIM)
    receipt=seal('accepted.json',format='fresh-ui-accepted/v1',authorization=pin,generation=GEN,
                 rawSha256=result['rawSha256'],newGeneration=g['newGeneration'],nonce=g['nonce'],
                 sourceDisposed=True,custody=CUSTODY,reservation=g['reservation'],review=g['review'],
                 disposition=g['disposition'],operatorSha256=g['operatorSha256'],allocator=ALLOCATOR,
                 reviewer=REVIEWER,deadline=g['deadline'])
    print('FRESH_UI_ACCEPTED',receipt,flush=True)


def start(pin):
    g=read(IN/'start.json',pin)
    authorize(g,'START_EMPTY_UI_ONLY')
    check(g['format']=='fresh-ui-start/v1' and g['emptyOnly'] is True)
    accepted,t,receiver,owners=verify_custody(g['acceptance'])
    check({p.name for p in CLAIM.iterdir()}=={'accepted.json'})
    reserve=read(IN/'reserve.json',g['reserve'])
    authorize(reserve,'ALLOCATE_ACCEPTED_UI_ONLY')
    check(reserve['format']=='fresh-ui-reserve/v1' and reserve['acceptance']==g['acceptance'])
    for k in ('newGeneration','reservation','review','disposition'):
        check(reserve[k]==accepted[k]==g[k])
    check(len({g['nonce'],accepted['nonce'],reserve['nonce'],g['reservation']})==4)
    check(g['allocation']['file']==str(IN/'allocation.json'))
    allocation=read(IN/'allocation.json',g['allocation']['sha256'])
    check(allocation['authorization']==g['reserve'] and allocation['reservation']==g['reservation']
          and allocation['acceptance']==g['acceptance'])
    check(read(IN/'intent.json',allocation['intent'])==dict(authorization=g['reserve'],
          reservation=g['reservation'],acceptance=g['acceptance']))
    check(accepted['at']<reserve['issuedAt']<=allocation['observedAt']<g['issuedAt']<g['deadline']
          <=reserve['deadline']<=accepted['deadline'])
    target=Path('/mnt/c/Users/PC/sabalanerp-qa-'+g['newGeneration'][3:]+'/data.ext4')
    check(target.resolve(strict=True)==target and allocation['backing']['path']==str(target))
    proof=read(IN/'identity.json',g['identity'])
    check(proof['format']=='fresh-ui-identity/v1' and proof['allocation']==g['allocation']['sha256'])
    check(proof['releaseAdmission'] is False and proof['seedAuthorized'] is False)
    check(re.fullmatch('0x[0-9a-fA-F]{16,32}',proof['windowsFileId']))
    check(proof['path']==str(target) and proof['windowsFileId']==allocation['windowsFileId'])
    check(proof['inode']==g['newInode']==target.lstat().st_ino and g['newInode'] not in (1970324838631720,4503599627403882))
    check(proof['device']==target.lstat().st_dev and proof['parentInode']==target.parent.lstat().st_ino)
    check(list(target.parent.iterdir())==[target])
    correlation=read(IN/'identity-correlation.json',proof['correlation'])
    check(correlation['allocation']==g['allocation']['sha256'] and correlation['independentReview'] is True)
    check(correlation['observedAt']<=proof['observedAt'] and correlation['observedAt']>=allocation['observedAt'])
    check(correlation['windowsFileId']==proof['windowsFileId'] and correlation['path']==str(target))
    check(correlation['challenge']==g['challenge'] and re.fullmatch('[a-f0-9]{64}',g['challenge']))
    sample=dict(inode=g['newInode'],device=proof['device'],size=11*1024**3,sample=sha(bytes(65536)))
    check(correlation['before']==correlation['after']==sample and correlation['exclusiveReadErrno']==13)
    check(correlation['windowsRead']==sample['sample'] and correlation['exclusiveHandleVerified'] is True)
    check(allocation['observedAt']<=proof['observedAt']<=g['issuedAt'])
    for k in ('sameFileVerified','exclusiveWindow','privateAcl','independentReview','sixHealthy','referenceAware'):
        check(proof[k] is True)
    check(proof['cFree']>=4*1024**3 and proof['dFree']>=4*1024**3)
    statv=os.statvfs(target)
    check(statv.f_bavail*statv.f_frsize>=4*1024**3)
    physical=read(IN/'physical.json',proof['physical'])
    check(physical['backing']==allocation['backing'] and physical['sufficient'] is True)
    check(allocation['observedAt']<=physical['observedAt']<=proof['observedAt'])
    check(physical['cFree']==proof['cFree'] and physical['dFree']==proof['dFree'])
    check(not os.path.lexists(ROOT/g['newGeneration']))
    check(g['anchorPlanSha256']==ANCHOR_PIN)
    check(g['pid']==os.getpid() and str(g['birth'])==Path('/proc/self/stat').read_text().rsplit(')',1)[1].split()[19])
    check(g['commandSha256']==sha(Path('/proc/self/cmdline').read_bytes()))
    ui=library('erp_edge_qa_ui.py',START)
    n=4
    fn = ctypes.CDLL(None,use_errno=True).pidfd_getfd
    fn.argtypes = (ctypes.c_int, ctypes.c_int, ctypes.c_uint)
    fn.restype = ctypes.c_int
    lock = fn(receiver,n,0)
    check(lock >= 3 and not os.get_inheritable(lock))

    def guard_lock():
        owners()
        guard_history()
        read(IN/"start.json",pin)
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
    require, private, quiet, run, seal_claim = check, ui['private'], ui['quiet'], ui['run'], ui['seal']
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
    startup = seal('start.json', authorization=start_pin, reservation=g['reservation'],
                        custody=g['custody'], allocation=pin, newGeneration=base.name, generationFd=lock,
                        disposition=g['disposition'], acceptance=g['acceptance'], pid=os.getpid(), birth=(me/'stat').read_text().rsplit(')',1)[1].split()[19],
                        commandSha256=sha((me/'cmdline').read_bytes()), mount=g['newMountNamespace'],
                        operatorSha256=g['operatorSha256'], seedAuthorized=False, emptyEngineOnly=True)
    print('FRESH_UI_START',startup,flush=True)
    base.mkdir(mode=0o700)
    t['sync'](base.parent)
    mount = base / 'filesystem'
    mount.mkdir()
    seal_claim(base / 'claim.json', dict(allocation=pin, previous=old_plan_pin, green=green_pin, startup=startup))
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
    seal('engine-exit.json', startup=startup, exitCode=status, cleanShutdownProven=False)
    return status


if __name__=='__main__':
    try:
        check(len(sys.argv)==3 and sys.argv[1] in ('accept','start'))
        if sys.argv[1]=='start':
            check(sys.argv[2]=='-' and not sys.stdin.isatty())
            me=Path('/proc/self')
            print('FRESH_UI_WAIT',os.getpid(),(me/'stat').read_text().rsplit(')',1)[1].split()[19],
                  sha((me/'cmdline').read_bytes()),os.readlink(me/'ns/mnt'),flush=True)
            data=sys.stdin.buffer.readline(66)
            check(re.fullmatch(rb'[a-f0-9]{64}\n',data))
            sys.argv[2]=data[:64].decode('ascii')
        os.umask(0o077)
        sys.exit((accept if sys.argv[1]=='accept' else start)(sys.argv[2]))
    except Exception as exc:
        sys.exit('FRESH_UI_REFUSED:'+type(exc).__name__)
