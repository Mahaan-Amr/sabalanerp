"""Independent empty UI only after protected interruption review."""
import ctypes
import fcntl
import signal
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
START = '9b3b791fa5e539b4d7a1fa567512a4ca3cc1e6163e212aa0a88da41d8b3b2ec8'
ALLOCATOR = '4afb3e41b34e5c4331fcd7f86409cedd02afa1cf679ddd256178e9d487849f0e'
GUEST = '239207e1d554240591230b1445def4267d5562a04a08a01be827114e147ff22e'
WINDOWS = '3767108285e80147dee7c76788a4dd6a4ac4a872e88d6c9d444660b0a78fb173'
ROOT = S.parent.parent
GEN = 'ui-9a9bac9b5b2740488a7a0c3dcd03832f'
IN = ROOT/'interrupted-9a9b'
CLAIM = IN/'once'
ANCHOR = IN/'anchor-plan.json'
SOURCE = Path('/mnt/c/Users/PC/sabalanerp-qa-'+GEN[3:]+'/data.ext4')
LOCK = ROOT/'edge-generation.lock'
GREEN = '7a8806c6a1e0cca6137e7e06a590d354b7e0ab545aac8066142506c6953ae9f9'
UNTIL = 1798224560785
def check(ok):
    if not ok:
        raise ValueError('inherited UI boundary')


def sha(data):
    return hashlib.sha256(data).hexdigest()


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
          and st.st_dev==ROOT.stat().st_dev and st.st_uid==0 and stat.S_IMODE(st.st_mode)==0o400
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



def module(name,pin):
    p=IN/name
    st=p.lstat()
    check(p.resolve()==p and stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_nlink==1
          and stat.S_IMODE(st.st_mode)==0o400 and sha(p.read_bytes())==pin)
    return runpy.run_path(str(p))


def locked(proc,fd):
    path=proc/'fd'/str(fd)
    st=LOCK.lstat()
    check(LOCK.resolve()==LOCK and path.samefile(LOCK) and st.st_ino==1254280
          and stat.S_ISREG(st.st_mode) and st.st_uid==0 and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1)
    key=f'{os.major(st.st_dev):02x}:{os.minor(st.st_dev):02x}:{st.st_ino}'
    check(re.search(r'FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+'+key+' 0 EOF',(proc/'fdinfo'/str(fd)).read_text()))


def pulse(g):
    ready=read(IN/'guardian.json',g['custody'])
    guest=module('interrupted_ui_guardian.py',GUEST)
    check(ready['releaseAdmission'] is False)
    check(ready['init']==guest['identity']() and ready['operator']==GUEST)
    p=Path('/proc',str(ready['pid']))
    check((p/'stat').read_text().rsplit(')',1)[1].split()[19]==ready['birth']
          and sha((p/'cmdline').read_bytes())==ready['command'] and p.stat().st_uid==0)
    check(ready['token']==g['token'] and re.fullmatch('[a-f0-9]{64}',g['token']))
    win=Path('/mnt/c/Users/PC/sabalan-interrupted-'+g['token'])
    check(win.resolve()==win)
    raw=(win/'guardian.json').read_bytes()
    check(sha(raw)==g['windows'])
    record=json.loads(raw,object_pairs_hook=unique)
    intent=(win/'guardian-intent.json').read_bytes()
    check(sha(intent)==record['claim'] and record['ready']==g['custody'])
    check(json.loads(intent,object_pairs_hook=unique)==dict(operator=WINDOWS,guest=GUEST,token=g['token'],pid=record['pid']))
    for path in (IN/'interrupted',win/'interrupted.json',IN/'hold.json',win/'hold.json',CLAIM/'hold.json',CLAIM/'engine-exit.json'):
        check(not os.path.lexists(path))
    for _ in range(3):
        a,b=[json.loads((d/'pulse').read_bytes(),object_pairs_hook=unique) for d in (IN,win)]
        if a['seq']==b['seq']:
            break
        time.sleep(.15)
    if os.path.lexists(CLAIM/'accepted.json'):
        check(b['keeper']==sha((CLAIM/'accepted.json').read_bytes()))
    check(a['seq']==b['seq']>=3 and a['challenge']==b['challenge'] and b['record']==g['windows'])
    for row in (a,b):
        check(row['ready']==g['custody'] and 0<=now()-row['at']<12000)


# Only 9a9b spans the retired 9P mount and the current Windows view.
RETIRED='/Users/PC/sabalanerp-qa-9a9bac9b5b2740488a7a0c3dcd03832f/data.ext4'
BACKING_PIN='ec51566fda76e46ac5e0d0dee8f05446b6dde15d2f0a3845071643413e262164'
ALLOCATION_PIN='709b3c339cee7b952d27af7756ff7d3e8bc3c73fdf2967444e7b530e4306c8c0'
OLD_INO=1970324838631720
OLD_PARENT=3377699722184999
OLD_MTIME=1798152264025368900
SECTORS=34200248
LOOP_ROW=['/dev/loop2','0:158',str(OLD_INO),'7:2','0','0','0','0']


def current_mount(proc):
    rows=(proc/'mountinfo').read_bytes().splitlines()
    row,=[r for r in rows if r.split()[4]==b'/mnt/c']
    fields=row.split()
    check(fields[2:5]==[b'0:159',b'/',b'/mnt/c'] and fields[-3]==b'9p')
    return fields[-3:],sha(row+b'\n')


def binding(incident):
    # The original allocation identifies the requested path only. No NTFS
    # index is inferred from that receipt or from the Linux file number.
    grant=read(IN/'cross-mount.json',incident['crossMount'])
    windows=read(IN/'windows-identity.json',grant['windowsIdentity'])
    old=read(IN/'allocation-v2.json',ALLOCATION_PIN)
    check(old['backing']['path']==str(SOURCE) and old['backing']['privateAcl'] is True
          and old['backing']['bytes']==11*1024**3)
    check(grant['format']=='interrupted-ui-cross-mount/v1' and grant['allocation']==ALLOCATION_PIN
          and grant['generation']==GEN and grant['sysfsSha256']==BACKING_PIN
          and grant['loopRow']==LOOP_ROW and grant['sectorsWritten']==SECTORS)
    check(UNTIL<windows['observedAt']<=grant['observedAt']<=incident['observedAt']
          and incident['observedAt']-windows['observedAt']<900000)
    check(windows['format']=='interrupted-ui-ntfs/v1' and windows['generation']==GEN
          and windows['path']==r'C:\Users\PC\sabalanerp-qa-9a9bac9b5b2740488a7a0c3dcd03832f\data.ext4'
          and windows['volume']=='158262914271363137'
          and windows['fileId']=='0x00000000000000000007000000194926'
          and windows['parentId']=='0x0000000000000000000c000000194925'
          and windows['bytes']==11*1024**3 and windows['links']==1)
    for row in (windows,grant):
        check(row['independentReview'] is row['noAliases'] is row['incidentHold'] is True
              and row['releaseAdmission'] is row['writeAuthorized'] is row['detachAuthorized'] is False)
    check(windows['privateAcl'] is windows['noReparsePoints'] is windows['noOpenBorrowers'] is True)
    check(grant['continuityVerified'] is grant['noReplacement'] is grant['bothMountsFenced'] is True)
    check(grant['currentDevice']=='0:159' and grant['retiredDevice']=='0:158'
          and grant['inode']==OLD_INO and grant['parentInode']==OLD_PARENT
          and grant['mtimeNs']==OLD_MTIME and grant['source']==str(SOURCE))
    for key,pin in [('ntfs-observation',windows['observation']),('continuity',grant['continuity'])]:
        proof=read(IN/(key+'.json'),pin)
        check(proof['kind']==key and proof['generation']==GEN and proof['independentReview'] is True
              and proof['verified'] is True and proof['releaseAdmission'] is False)
        check(proof['fileId']==windows['fileId'] and proof['parentId']==windows['parentId']
              and proof['volume']==windows['volume'] and proof['path']==windows['path']
              and UNTIL<proof['observedAt']<=grant['observedAt'])
        if key=='continuity':
            check(proof['allocation']==ALLOCATION_PIN and proof['windowsIdentity']==grant['windowsIdentity']
                  and proof['loopRow']==LOOP_ROW and proof['sysfsSha256']==BACKING_PIN
                  and proof['noRenameOrReplacement'] is True and proof['hostWideHold'] is True)
        else:
            check(proof['observedAt']==windows['observedAt'])
    check(windows['observation']!=grant['continuity'])
    initial=incident['guardianInit']
    check(initial['initBirth']=='5216877' and initial['initMount']=='mnt:[4026532848]'
          and initial['initNet']=='net:[4026531833]' and initial['pidNamespace']==4026532850)
    mount,pin=current_mount(Path('/proc/1'))
    check(pin==grant['currentMountSha256'] and current_mount(Path('/proc/self'))[0]==mount)
    check(SOURCE.parent.stat().st_dev==os.makedev(0,159) and SOURCE.parent.stat().st_ino==OLD_PARENT)
    check(incident['sourceDevice']==os.makedev(0,159) and incident['mtimeNs']==OLD_MTIME)


def loop_fence():
    sysroot=Path('/sys/class/block/loop2')
    raw=(sysroot/'loop/backing_file').read_bytes()
    check(raw==(RETIRED+'\n').encode() and sha(raw)==BACKING_PIN)
    check((sysroot/'dev').read_text().strip()=='7:2' and int((sysroot/'size').read_text())*512==11*1024**3)
    check(int((sysroot/'stat').read_text().split()[6])==SECTORS)
    check(all(int((sysroot/'loop'/name).read_text())==0 for name in ('offset','sizelimit','autoclear')))
    check(not any((sysroot/'holders').iterdir()))
    command=['/usr/sbin/losetup','--list','--noheadings','--raw','--output',
             'NAME,BACK-MAJ:MIN,BACK-INO,MAJ:MIN,OFFSET,SIZELIMIT,RO,AUTOCLEAR']
    result=subprocess.run(command,check=True,timeout=5,capture_output=True,env={'LC_ALL':'C'})
    check(not result.stderr)
    rows=[line.split() for line in result.stdout.decode('ascii').splitlines()]
    check(all(len(row)==8 for row in rows))
    check([row for row in rows if row[0]=='/dev/loop2' or row[3]=='7:2' or row[2]==str(OLD_INO)]==[LOOP_ROW])
    for file in Path('/sys/class/block').glob('loop*/loop/backing_file'):
        if file.parent.parent.name!='loop2':
            check(RETIRED.casefold() not in file.read_text().casefold())


def old_mapping(line):
    fields=line.split(maxsplit=5)
    device=tuple(int(value,16) for value in fields[3].split(':'))
    return (device==(7,2) or (device in ((0,158),(0,159)) and int(fields[4])==OLD_INO)
            or RETIRED.casefold() in line.casefold()
            or (len(fields)==6 and fields[5].removesuffix(' (deleted)')=='/dev/loop2'))



def guard_history(incident):
    check(now()>UNTIL)
    check(Path('/proc/1/ns/pid').samefile('/proc/self/ns/pid'))
    for conflict in ('api-admission/start-once',GEN+'/next-ui-once',GEN+'/failed-closure-once',
                     GEN+'/failed-transport-once',GEN+'/failed-disposition/result.json'):
        check(not os.path.lexists(ROOT/conflict))
    for key in ('oldAccessAuthorized','detachAuthorized','reclaimAuthorized','priorCustodyInherited'):
        check(incident[key] is False)
    st=SOURCE.lstat()
    check(st.st_mtime_ns==incident['mtimeNs'] and st.st_dev==incident['sourceDevice']
          and SOURCE.parent.stat().st_ino==incident['sourceParentInode'])
    check(incident['unmounted'] is True and incident['inPlace'] is True)
    check(not os.path.lexists(ROOT/'api-admission/disposition-9a9b'))
    for folder in ('api-admission/review',GEN+'/disposed-next-ui-review',GEN+'/next-ui-review'):
        for name in ('accept','reserve','allocation','start','confirm'):
            check(not os.path.lexists(ROOT/folder/(name+'.json')))
    check(SOURCE.resolve(strict=True)==SOURCE and stat.S_ISREG(st.st_mode) and st.st_ino==1970324838631720
          and st.st_size==11*1024**3 and st.st_nlink==1)
    binding(incident)
    loop_fence()
    for p in Path('/proc').glob('[0-9]*'):
        try:
            check(not any(old_mapping(line) for line in (p/'maps').read_text().splitlines()))
            for line in (p/'mountinfo').read_text().splitlines():
                fields=line.split()
                check(fields[2] not in ('7:2','0:158') and RETIRED.casefold() not in line.casefold())
                if fields[2]=='0:159':
                    root=fields[3].casefold().rstrip('/')
                    if not root or RETIRED.casefold().startswith(root+'/'):
                        check(fields[3:5]==['/','/mnt/c'] and fields[-3]=='9p')
            for fd in (p/'fd').iterdir():
                try:
                    link=os.readlink(fd)
                    check(RETIRED.casefold() not in link.casefold() and link.removesuffix(' (deleted)')!='/dev/loop2')
                    item=fd.stat()
                except (FileNotFoundError,ProcessLookupError):
                    continue
                check(not (item.st_dev in (os.makedev(0,158),os.makedev(0,159)) and item.st_ino==OLD_INO))
                check(not os.path.samestat(item,st) and item.st_dev!=os.makedev(7,2)
                      and not (stat.S_ISBLK(item.st_mode) and item.st_rdev==os.makedev(7,2)))
        except (FileNotFoundError,ProcessLookupError):
            check(not p.exists())
    end=SOURCE.lstat()
    check(os.path.samestat(st,end) and end.st_mtime_ns==OLD_MTIME and end.st_nlink==1 and end.st_size==st.st_size)
    binding(incident)
    loop_fence()


def evidence(g,initial):
    pulse(g)
    incident=read(IN/'incident.json',g['disposition'])
    guard_history(incident)
    review=read(IN/'review.json',g['review'])
    check(incident['format']=='interrupted-ui-incident/v1' and incident['generation']==GEN
          and incident['cleanExitProven'] is False and incident['sourceHeld'] is True
          and incident['loop']=='/dev/loop2' and incident['outcome']=='INTERRUPTED'
          and incident['releaseAdmission'] is False and incident['supportUntil']==UNTIL)
    check(incident['publications']==['c4da7541eea573f174ff5d6b6e62d79f7cb18b11cd1b9f971916aca6c3959570',
        '04b34e783facd35eb3378a7c9b819a88fd796d053946079879270a1a0c1b0fc0',
        '3f7cfbd14a1b3d2001d84d4dcfa09737744d07fb97dd5d3158599a1eb404231e'])
    check(incident['source']==str(SOURCE) and incident['sourceInode']==SOURCE.stat().st_ino
          and incident['mtimeNs']==SOURCE.stat().st_mtime_ns and re.fullmatch('[a-f0-9]{64}',incident['inventorySha256']))
    check(incident['guardianInit']==read(IN/'guardian.json',g['custody'])['init'])
    check(incident['failedEngine']=='7cadb6b8-bed9-4603-9856-17fed9f6b1dc')
    check(incident['returnSha256']=='34fe2237efa581cfe5fca87cd97846a7fad56671c43e951a41a96887dc7223f4')
    check(incident['custodyLost'] is True and incident['qualified'] is incident['apiAdmission'] is False)
    index=read(IN/'rollback-index.json','2a6674ac0fc4223c017b4a12df2cef96c8090ed7a6e7d1b0dee58bdc06e6142a')
    records=read(IN/'live-records.json','910c167d555d9c31229792383cb20377ed3cb64fa89515e307b69eaa0e689e04')
    check(index['receipt']==incident['returnSha256'] and index['head']==records['head']==incident['publications'][2])
    check(index['engine']==records['engine']==incident['failedEngine'] and index['generation']==records['generation']==GEN)
    check(index['publications']=={f'published-{i:08}.json':pin for i,pin in enumerate(incident['publications'],1)})
    check(records['originalJournals']==index['journals'] and records['releaseAdmission'] is False)
    check(review['nonce']!=g['reservation'] and re.fullmatch('[a-f0-9]{64}',review['nonce']))
    check(review['format']=='interrupted-ui-review/v1' and review['disposition']==g['disposition']
          and review['releaseAdmission'] is review['cleanExitProven'] is review['seedAuthorized'] is False)
    for k in ('reservation','newGeneration','custody','windows','token'):
        check(review[k]==g[k])
    check(UNTIL<incident['observedAt']<=review['observedAt']<=g['issuedAt'] and review['nonce']!=g['nonce'])
    if initial:
        cross=read(IN/'cross-mount.json',incident['crossMount'])
        check(g['deadline']<=read(IN/'windows-identity.json',cross['windowsIdentity'])['observedAt']+900000)
    payloads=set()
    for key in ('clock','support','kernel','oldOwners','mounts','journals','publication','database',
                'holds','vault64cb','retained9a9b','localSix','production','qa','recoveryPoints','isolation','capacity'):
        pin=review['proofs'][key]
        item=read(IN/(key+'.json'),pin)
        check(item['kind']==key and item['disposition']==g['disposition'] and item['independentReview'] is True
              and item['verified'] is True and item['releaseAdmission'] is False
              and UNTIL<item['observedAt']<=review['observedAt'])
        if initial:
            check(g['deadline']<=item['observedAt']+900000)
        raw=IN/(key+'.evidence')
        st=raw.lstat()
        check(raw.resolve()==raw and stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_nlink==1
              and stat.S_IMODE(st.st_mode)==0o400 and 0<st.st_size<=32*1024**2
              and sha(raw.read_bytes())==item['sha256'])
        check(item['sha256'] not in payloads)
        payloads.add(item['sha256'])
        if key in ('production','qa'):
            gate=json.loads(raw.read_bytes(),object_pairs_hook=unique)
            check(gate['ok'] is gate['sufficient'] is True and gate['availableBytes']>=gate['requiredBytes']>0)
        if key=='mounts':
            check(item['crossMount']==incident['crossMount'] and item['bothMountsFenced'] is True)
        if key=='journals':
            check(item['journals']==records['journals'] and item['apiIdentities']==records['apiIdentities']
                  and item['pending']==0 and item['chainVerified'] is True)
        if key=='publication':
            check(item['publications']==index['publications'] and item['head']==index['head']
                  and item['immutableReadback'] is True)
        if key=='database':
            check(item['ledgerSha256']==records['ledgerSha256'] and item['operationsSha256']==records['operationsSha256']
                  and item['historicalOnly'] is True and item['noCrossGenerationDependency'] is True
                  and item['cleanExitProven'] is False)
        if key=='support':
            check(item['lastDeadline']==UNTIL and item['extensions']==0)
        if key=='vault64cb':
            check(item['authenticatedReadback'] is True and item['holdsPreserved'] is True)
        if key=='capacity':
            check(item['cFree']>=15*1024**3 and item['dFree']>=4*1024**3)
        if key=='retained9a9b':
            check(item['sha256']==incident['inventorySha256'] and item['sourceHeld'] is True)
            inventory=json.loads(raw.read_bytes(),object_pairs_hook=unique)
            for k in ('generation','loop','source','sourceDevice','sourceInode','sourceParentInode',
                      'mtimeNs','inPlace','unmounted','oldAccessAuthorized','detachAuthorized','reclaimAuthorized'):
                check(inventory[k]==incident[k])
            check(inventory['size']==11*1024**3 and inventory['independentReview'] is True)
        if key=='holds':
            check(item['blocked']==['64cb','9a9b'] and item['allowedGeneration']==g['newGeneration'])
            check(item['oldAccessAuthorized'] is item['releaseGeneration'] is False)
        if key=='oldOwners':
            check(item['noOverlap'] is True and item['hostWide'] is True and item['oldMandateFenced'] is True)
    check(len(set(review['proofs'].values()))==17)
    for k in ('postExpiry','noExtension','priorMandateFenced','noActiveEngine','noBorrowers','independentReview',
              'noOverlappingOperation','allHistoryPreserved','permanentDualHold','noNewScopeHold','failurePreserved',
              'newLockMandate','separateStorage','sixHealthy','twoRecoveryPoints','vault64cbReadback','sourceHeld'):
        check(review[k] is True)
    return incident


def authorize(g,action):
    fresh(g)
    check(g['nonce']!=g['reservation'])
    check(g['issuedAt']>UNTIL and g['custody']!='1e85b0d9c10b3bee2a5d70e9c94b23cd89fc1529ce4ac6bc68b8423cc08e3881')
    check(g['generation']==GEN and re.fullmatch('[a-f0-9]{64}',g['custody']) and g['action']==action)
    check(re.fullmatch('ui-[0-9a-f]{32}',g['newGeneration']) and g['newGeneration'] not in (GEN,S.parent.name))
    for k in ('nonce','reservation','review','disposition'):
        check(re.fullmatch('[a-f0-9]{64}',g[k]))
    for k in ('referenceAware','exclusiveWindow','twoRecoveryPoints','holdsPreserved','vault64cbVerified',
              'locksVerified','priorMandateFenced','noActiveOperation','independentReview','sourceHeld',
              'permanentHold','sixHealthy'):
        check(g[k] is True)
    for k in ('releaseAdmission','releaseGeneration','deletionAuthorized','seedAuthorized','apiAdmission'):
        check(g[k] is False)
    check(g['engineAuthorized'] is (action=='START_EMPTY_UI_ONLY'))
    check(g['allocationAuthorized'] is (action=='ALLOCATE_ACCEPTED_UI_ONLY'))
    operator=ALLOCATOR if g['allocationAuthorized'] else sha(Path(__file__).read_bytes())
    check(g['operatorSha256']==operator)



def verify_custody(pin,*,live=False):
    a=read(CLAIM/'accepted.json',pin)
    grant=read(IN/'accept.json',a['authorization'])
    check(a['format']=='interrupted-ui-accepted/v1' and a['operatorSha256']==sha(Path(__file__).read_bytes()))
    for key in ('custody','windows','token','reservation','newGeneration','review','disposition','deadline','nonce'):
        check(a[key]==grant[key])
    check(evidence(grant,not live)['inventorySha256']==a['inventorySha256'])
    owner=Path('/proc',str(a['pid']))
    handle=os.pidfd_open(a['pid'])
    def guard():
        pulse(grant)
        guard_history(read(IN/'incident.json',grant['disposition']))
        check((owner/'stat').read_text().rsplit(')',1)[1].split()[19]==a['birth'])
        check(sha((owner/'cmdline').read_bytes())==a['command'])
        locked(owner,a['lockFd'])
    guard()
    return a,dict(sync=sync,GREEN=GREEN),handle,guard


def accept(pin):
    g=read(IN/'accept.json',pin)
    authorize(g,'ACCEPT_INTERRUPTION_ONLY')
    check(g['format']=='interrupted-ui-accept/v1' and g['allocator']==ALLOCATOR)
    check(not os.path.lexists(CLAIM) and g['newGeneration']!=GEN)
    check(Path('/proc/1/ns/pid').samefile('/proc/self/ns/pid'))
    check((ROOT/'edge-generation.lock').lstat().st_ino==1254280)
    check(g['reservation'] not in (g['nonce'],g['custody'],g['token']))
    ui=module('erp_edge_qa_ui.py',START)
    ui['quiet']()
    old=evidence(g,True)
    check(not os.path.lexists(ROOT/g['newGeneration']))
    check(not os.path.lexists(Path('/mnt/c/Users/PC/sabalanerp-qa-'+g['newGeneration'][3:])))
    fd=os.open(LOCK,os.O_NOFOLLOW|os.O_RDWR)
    fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
    me=Path('/proc/self')
    locked(me,fd)
    ui['quiet']()
    fresh(g)
    pulse(g)
    CLAIM.mkdir(mode=0o700)
    sync(IN)
    receipt=seal('accepted.json',format='interrupted-ui-accepted/v1',authorization=pin,generation=GEN,
        inventorySha256=old['inventorySha256'],newGeneration=g['newGeneration'],nonce=g['nonce'],sourceHeld=True,
        custody=g['custody'],reservation=g['reservation'],review=g['review'],disposition=g['disposition'],
        operatorSha256=g['operatorSha256'],allocator=ALLOCATOR,deadline=g['deadline'],lockFd=fd,
        pid=os.getpid(),birth=(me/'stat').read_text().rsplit(')',1)[1].split()[19],
        command=sha((me/'cmdline').read_bytes()),token=g['token'],windows=g['windows'])
    try:
        time.sleep(5)
        pulse(g)
        print('INTERRUPTED_UI_ACCEPTED',receipt,flush=True)
        while True:
            time.sleep(4)
            pulse(g)
            guard_history(old)
            locked(me,fd)
    except BaseException:
        try:
            with (CLAIM/'hold.json').open('xb') as f:
                f.write(b'{"hold":true}\n')
                f.flush()
                os.fsync(f.fileno())
            sync(CLAIM)
            print('INTERRUPTED_UI_HOLD',flush=True)
        finally:
            while True:
                signal.pause()


def start(pin):
    g=read(IN/'start.json',pin)
    authorize(g,'START_EMPTY_UI_ONLY')
    check(g['format']=='interrupted-ui-start/v1' and g['emptyOnly'] is True)
    accepted,t,receiver,owners=verify_custody(g['acceptance'])
    check({p.name for p in CLAIM.iterdir()}=={'accepted.json'})
    reserve=read(IN/'reserve.json',g['reserve'])
    authorize(reserve,'ALLOCATE_ACCEPTED_UI_ONLY')
    check(reserve['format']=='interrupted-ui-reserve/v1' and reserve['acceptance']==g['acceptance'])
    for k in ('newGeneration','reservation','review','disposition','custody','windows','token'):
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
    check(proof['format']=='interrupted-ui-identity/v1' and proof['allocation']==g['allocation']['sha256'])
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
    read(ANCHOR,g['anchorPlanSha256'])
    check(g['pid']==os.getpid() and str(g['birth'])==Path('/proc/self/stat').read_text().rsplit(')',1)[1].split()[19])
    check(g['commandSha256']==sha(Path('/proc/self/cmdline').read_bytes()))
    ui=module('erp_edge_qa_ui.py',START)
    n=accepted['lockFd']
    fn = ctypes.CDLL(None,use_errno=True).pidfd_getfd
    fn.argtypes = (ctypes.c_int, ctypes.c_int, ctypes.c_uint)
    fn.restype = ctypes.c_int
    lock = fn(receiver,n,0)
    check(lock >= 3 and not os.get_inheritable(lock))

    def guard_lock():
        owners()
        read(IN/"start.json",pin)
        locked(Path('/proc/self'),lock)
        fresh(g)

    guard_lock()
    check(g['device']!='/dev/loop2' and re.fullmatch('/dev/loop[0-9]+',g['device']))
    check(g['network'] not in ('net:[4026532866]',os.readlink('/proc/1/ns/net')))
    check(g['newMountNamespace'] == os.readlink('/proc/self/ns/mnt'))
    check(Path('/proc/self/ns/mnt').stat().st_ino not in (4026532848,4026532942,4026532951))
    check(os.readlink('/proc/self/ns/net')==g['network']!=os.readlink('/proc/1/ns/net'))
    anchor=read(IN/'anchor.json',g['anchorReadySha256'])
    check(anchor['releaseAdmission'] is False and anchor['independentReview'] is True)
    check(anchor['custody']==g['custody'] and anchor['newGeneration']==g['newGeneration'])
    p = Path('/proc',str(anchor['pid']))
    check((p/'stat').read_text().rsplit(')',1)[1].split()[19] == str(anchor['start']))
    check(os.readlink(p/'ns/mnt') == anchor['mount'] != g['newMountNamespace'])
    check(os.readlink(p/'ns/net')==g['network']==anchor['net'])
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
    old, old_plan_pin, green_pin = ANCHOR, g['anchorPlanSha256'], t['GREEN']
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
    require(not Path('/var/lib/docker').is_mount())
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
    print('INTERRUPTED_UI_START',startup,flush=True)
    base.mkdir(mode=0o700)
    t['sync'](base.parent)
    mount = base / 'filesystem'
    mount.mkdir()
    seal_claim(base / 'claim.json', dict(allocation=pin, previous=old_plan_pin, green=green_pin, startup=startup))
    t['sync'](base)
    # Never format a preexisting filesystem or an already-used backing file.
    guard_lock()
    require(os.path.samestat(st, image.lstat()))
    dev=g['device']
    require(re.fullmatch('/dev/loop[0-9]+',dev) and dev!='/dev/loop2' and Path(dev).resolve()==Path(dev))
    require(stat.S_ISBLK(Path(dev).stat().st_mode) and os.major(Path(dev).stat().st_rdev)==7
            and os.minor(Path(dev).stat().st_rdev)==int(dev[9:])!=2)
    require(not (Path('/sys/class/block')/Path(dev).name/'loop/backing_file').exists())
    guard_lock()
    run('losetup',dev,image)
    require(dev!='/dev/loop2')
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
    quiet()
    guard()
    run('mkfs.ext4', '-q', '-m', '1', '-E', 'nodiscard,lazy_itable_init=0,lazy_journal_init=0', dev)
    guard()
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
            print('INTERRUPTED_UI_WAIT',os.getpid(),(me/'stat').read_text().rsplit(')',1)[1].split()[19],
                  sha((me/'cmdline').read_bytes()),os.readlink(me/'ns/mnt'),flush=True)
            data=sys.stdin.buffer.readline(66)
            check(re.fullmatch(rb'[a-f0-9]{64}\n',data))
            sys.argv[2]=data[:64].decode('ascii')
        check(sys.flags.isolated and sys.dont_write_bytecode and sys.platform=='linux'
              and os.environ.get('WSL_DISTRO_NAME')=='sabalanerp-qa' and os.getuid()==os.geteuid()==0
              and Path(__file__)==IN/'interrupted_ui_launch.py' and IN.resolve()==IN
              and IN.stat().st_uid==0 and stat.S_IMODE(IN.stat().st_mode)==0o700)
        os.umask(0o077)
        sys.exit((accept if sys.argv[1]=='accept' else start)(sys.argv[2]))
    except Exception as exc:
        sys.exit('INTERRUPTED_UI_REFUSED:'+type(exc).__name__)
