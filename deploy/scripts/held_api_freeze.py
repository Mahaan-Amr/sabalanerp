"""Read-only preclaim check for a separately admitted synthetic API generation."""
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import stat
import sys
import time

ROOT = Path('/srv/sabalanerp-qa')
BASE = ROOT/'api-admission'
IN = BASE/'review'
OUT = BASE/'start-once'
SUPERVISOR = '6775c5176a51b263f613e39f62fcc3dc9ad9ab471c2236f96ab3d4cd9a154467'
SCRIPTS = Path('/opt/sabalanerp/deploy/scripts')


def require(ok):
    if not ok:
        raise ValueError()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def source(path, expected):
    s = path.lstat()
    require(path.resolve(strict=True) == path and stat.S_ISREG(s.st_mode) and s.st_uid == 0
            and s.st_nlink == 1 and not s.st_mode & 0o022 and sha(path.read_bytes()) == expected)


def live(pid, birth, daemon):
    require(type(pid) is int and pid > 1)
    proc = Path('/proc', str(pid))
    require((proc/'stat').read_text().rsplit(')', 1)[1].split()[19] == str(birth))
    for k in ('mnt', 'net'):
        require(os.readlink(proc/'ns'/k) == os.readlink('/proc/self/ns/'+k) == daemon['mount' if k=='mnt' else k])
    return proc


def verify(pin, launch_pin):
    require(sys.flags.isolated and sys.dont_write_bytecode and os.getuid() == os.geteuid() == 0)
    require(os.environ.get('WSL_DISTRO_NAME') == 'sabalanerp-qa' and Path(__file__) == SCRIPTS/'held_api_freeze.py')
    require(sha(Path('/proc/sys/kernel/random/boot_id').read_bytes()) ==
            'c89c6f577a9106f0c8eb6abb752de6f5d901c2fa47ddcb9cbefbeb09552feb40')
    operator = BASE/'held_api_successor.py'
    source(operator, SUPERVISOR)
    api = runpy.run_path(str(operator))
    read, raw = api['read'], api['raw']
    raw(operator, SUPERVISOR, 256*1024)
    transfer = api['S']/'held_ui_transfer.py'
    raw(transfer, api['TRANSFER'])
    t = runpy.run_path(str(transfer))
    _, receiver, passive, guard = api['escrow'](t)
    guard()
    f = api['report']('api-freeze', pin, 'held-api-preclaim/v1')
    source(Path(__file__), f['operatorSha256'])
    require(f['seedAuthorized'] is False and f['independentReview'] is True and f['launch'] == launch_pin)
    api['yes'](f, 'exclusiveWindow', 'twoRecoveryPoints', 'holdsPreserved', 'deliveryDisabled',
               'freshCredentials', 'independentWriterReviewed', 'noActiveOperation')
    intent = read(OUT/'intent.json', f['intent'])
    i = intent['identity']
    start = api['report']('start', i['start'], 'held-api-start/v1')
    release = api['report']('ui-release', i['uiRelease'], 'held-api-ui-release/v1')
    confirm = api['report']('confirm', intent['confirmation'], 'held-api-confirm/v1')
    require(confirm['identity'] == i and confirm['engineAuthorized'] is True and i['custody'] == api['CUSTODY'])
    require(intent['operatorSha256'] == start['operatorSha256'] == confirm['operatorSha256'] == SUPERVISOR)
    require(intent['releaseAdmission'] is False and intent['seedAuthorized'] is False)
    require(i['reservation'] == start['reservation'] and release['freeze'] == api['ISSUED_FREEZE'])
    require((i['receiverPid'],i['receiverFd'],i['passivePid'],i['passiveFd']) == (143730,4,142890,11))
    gen = f['generation']
    require(re.fullmatch('api-[a-f0-9]{32}', gen) and gen == start['newGeneration'] == i['generation'])
    base = ROOT/gen
    reports = base/'synthetic/reports'
    absent = [OUT/'hold.json', OUT/'engine-exit.json', reports/'prefix-439.json', reports/'synthetic-handoff',
              reports/'active-deployment-session.json', reports/'active-deployment.jsonl']
    require(not any(os.path.lexists(p) for p in absent))
    claim = read(base/'claim.json', f['claim'])
    require(claim['previous'] == api['ANCHOR_PIN'] and claim['green'] == api['GREEN'])
    require(claim['preservation'] == intent['preservation'] == start['preservationSha256'])
    raw(ROOT/'retained-ui'/api['GEN']/'preserved.json', claim['preservation'])
    require(claim['allocation'] == intent['allocation'] == start['allocation'])
    allocation = read(IN/'allocation.json', claim['allocation'])
    daemon = read(base/'daemon.json', f['daemon'])
    require(daemon['net'] == i['net'] == 'net:[4026532866]' and daemon['mount'] == i['mount'] == start['newMountNamespace'])
    live(daemon['pid'],daemon['birth'],daemon)
    supervisor = live(i['pid'],i['birth'],daemon)
    require(sha((supervisor/'cmdline').read_bytes()) == i['commandSha256'])
    fd = str(intent['generationFd'])
    t['locked'](supervisor/'fd'/fd,supervisor/'fdinfo'/fd)
    require(re.fullmatch('/dev/loop[0-9]+',daemon['device']))
    dev = Path('/sys/class/block')/Path(daemon['device']).name
    backing = Path(allocation['backing']['path'])
    require(backing == Path('/mnt/c/Users/PC/sabalanerp-qa-'+gen[4:]+'/data.ext4'))
    require((dev/'loop/backing_file').read_text().strip() == str(backing) and backing.stat().st_ino == f['wslInode'])
    require(backing.stat().st_size == int((dev/'size').read_text())*512 == 15*1024**3)
    require(all(int((dev/'loop'/name).read_text())==0 for name in ('offset','sizelimit')))
    owner = live(f['lockPid'],f['lockBirth'],daemon)
    lock = Path('/opt/sabalanerp/.deploy-state/deployment.lock')
    st = lock.lstat()
    require(lock.resolve()==lock and stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_nlink==1)
    require(st.st_dev == (base/'filesystem').stat().st_dev == os.stat(daemon['device']).st_rdev)
    require(st.st_ino == f['lockInode'] and (owner/'fd/9').samefile(lock) and os.path.samestat(os.fstat(9),st))
    pattern = r'FLOCK\s+ADVISORY\s+WRITE\s+%d\s+%02x:%02x:%d 0 EOF' % (
        f['lockPid'],os.major(st.st_dev),os.minor(st.st_dev),st.st_ino)
    for p in (owner,Path('/proc/self')):
        require(re.search(pattern,(p/'fdinfo/9').read_text()))
    launch = read(f['launchFile'], launch_pin)
    initial = read(launch['initialReviewFile'], launch['initialPin'])
    require(initial['witness']=='api' and initial['manifest']['sha256']==api['GREEN'] and 'recovery' not in launch)
    plan_path = base/'synthetic/bootstrap-target.json'
    require(os.environ['DEPLOYMENT_QA_REHEARSAL_PLAN_FILE']==str(plan_path))
    require(f['plan']==initial['qaPlanSha256']==os.environ['DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256'])
    plan = json.loads(raw(plan_path,f['plan'],16*1024**2), object_pairs_hook=api['unique'])
    require(plan['engineId']==f['engine']==initial['engineId'] and f['engine'] not in (
        api['ENGINE'],'4887ff3b-4889-48d0-9c36-44efbf456917'))
    require(plan['networkNamespaceIdentity']==daemon['net'] and plan['applicationCommit']==t['BLUE'])
    require(plan['backupHost']!=plan['productionBackupHost'] and plan['qaRoot']==str(ROOT))
    source_name = 'sabalan-qa-backup@'+plan['backupHost']+':/checkpoints'
    require(re.fullmatch('sabalan-qa-backup@[A-Za-z0-9.-]+:/checkpoints',source_name))
    lines = Path('/proc/self/mountinfo').read_text().splitlines()
    rows = sorted(line for line in lines if line.split()[-3]=='fuse.sshfs')
    require(sha(('\n'.join(rows)+'\n').encode())==f['mounts'])
    remote = ROOT/'remote'
    writer, = [line.split() for line in rows if line.split()[4]==str(remote)]
    require(writer[3]=='/' and writer[-2]==source_name and {'rw','nodev','noexec','nosuid'}<=set(writer[5].split(',')))
    require({'rw','default_permissions','allow_other'}<=set(writer[-1].split(',')))
    for path in (remote,remote/'inquiry-retirement'):
        st = path.lstat()
        require(st.st_uid==0 and stat.S_ISDIR(st.st_mode) and stat.S_IMODE(st.st_mode)==0o700
                and writer[2]=='0:'+str(st.st_dev) and not os.statvfs(path).f_flag & os.ST_RDONLY)
    guard()
    require(not any(os.path.lexists(p) for p in absent))
    require(intent['at'] < f['issuedAt'] <= time.time_ns()//1000000 < f['deadline'] <= f['issuedAt']+900000)
    print('API_PRECLAIM_VERIFIED',pin)


if __name__=='__main__':
    try:
        verify(*sys.argv[1:])
    except Exception:
        sys.exit('API_PRECLAIM_REFUSED')
