"""Failed witness, returned to Blue. No escrow retirement or API admission."""
from datetime import datetime, timezone
import fcntl
import signal
import subprocess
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

ROOT = Path('/srv/sabalanerp-qa')
REMOTE = ROOT/'remote'
S = ROOT/'ui-64cb7491bd874964ab705bfaed0c321c/synthetic'
UI = S/'generation-transfer-once'
VAULT = S/'vault-review'
CUSTODY = '1e85b0d9c10b3bee2a5d70e9c94b23cd89fc1529ce4ac6bc68b8423cc08e3881'
TRANSFER = 'bc7dfbd11c0d2cc97147ca7f159b6907331ccca1d8e681c0de1babd5025ebb46'
GREEN = '7a8806c6a1e0cca6137e7e06a590d354b7e0ab545aac8066142506c6953ae9f9'
def require(ok):
    if not ok:
        raise RuntimeError('unproven handoff')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def digest(pin):
    require(re.fullmatch('[a-f0-9]{64}',pin))
    return pin


def unique(items):
    result = dict(items)
    require(len(items) == len(result))
    return result


def raw(file, pin, maximum=65536):
    st = file.lstat()
    require(file.is_absolute() and file.is_relative_to(ROOT) and not file.is_relative_to(REMOTE)
            and file.resolve(strict=True) == file and stat.S_ISREG(st.st_mode)
            and st.st_uid == 0 and stat.S_IMODE(st.st_mode) == 0o400 and st.st_nlink == 1
            and st.st_dev == os.makedev(8,112) and 0 < st.st_size <= maximum)
    data = file.read_bytes()
    require(sha(data) == digest(pin) and os.path.samestat(file.lstat(),st))
    return data


def read(file, pin):
    return json.loads(raw(file,pin), object_pairs_hook=unique)


def report(name, pin, fmt):
    record = read(IN/(name+'.json'),pin)
    require(record['format'] == fmt and record['releaseAdmission'] is False)
    return record


def yes(row,*keys):
    require(all(row[k] is True for k in keys))


# Retain held_ui_transfer.held's original reclaimed-source and history checks.
# Its pre-start empty-host assertion is applied by the post-detach operators.
def detached_history(t,handle):
    check,locked,raw,obj = require,t['locked'],t['raw'],t['obj']
    OUT,READY,V2,OP,HOLDER,S = (t[k] for k in ('OUT','READY','V2','OP','HOLDER','S'))
    DETACHED,OLD,SIZE,RAW,SOURCE = (t[k] for k in ('DETACHED','OLD','SIZE','RAW','SOURCE'))
    check(not select.select([handle], [], [], 0)[0])
    ready = obj(OUT/'transfer-ready.json', READY)
    check(ready['pid'] == 142890 and ready['generationFd'] == 11 and ready['operatorSha256'] == V2)
    check(ready['operation'] == OP and (HOLDER/'stat').read_text().rsplit(')', 1)[1].split()[19] == ready['birth'])
    check(HOLDER.stat().st_uid == 0 and os.readlink(HOLDER/'exe') == '/usr/bin/python3.12')
    check(sha((HOLDER/'cmdline').read_bytes()) == ready['commandSha256'])
    check([(HOLDER/'ns'/k).stat().st_ino for k in ('mnt','net','pid')] == [4026532942,4026532866,4026532850])
    check(not (HOLDER/'task/142890/children').read_text().strip() and not (HOLDER/'fd/9').exists())
    check((HOLDER/'syscall').read_text().split()[0] == '34')  # x86_64 pause
    locked(HOLDER/'fd/11', HOLDER/'fdinfo/11')
    check(not os.path.lexists(OUT/'hold.json') and not Path('/proc/70336').exists())
    raw(S/'held_ui_quiescence_v2.py', V2)
    check(len(list(OUT.glob('unmounted-*.json'))) == 15)
    for key in (1229,1228,1226,1357,1356,1355,1351,1335,1275,1187,1186,1185,833,832,830):
        f = OUT/('unmounted-'+str(key)+'.json')
        row = obj(f, sha(f.read_bytes()))
        check(row['operation'] == OP and row['mountId'] == key)
    detached = obj(OUT/'detached.json', DETACHED)
    check(detached['operation'] == OP and detached['generation'] == OLD and detached['outcome'] == 'rolled-back')
    check(detached['authorization'] == ready['authorization'] and detached['rawBytes'] == SIZE
          and detached['rawSha256'] == RAW and detached['custodyReleased'] is False)
    for k in ('engineStopped','unmounted','detached','cleanShutdown','generationHeld','holdsPreserved'):
        check(detached[k] is True)
    for name, pin in [('postgres',ready['stoppedSha256']),('isolated-1335',ready['isolatedSha256'][0]),
                      ('isolated-1185',ready['isolatedSha256'][1]),
                      ('holder-exited','eab092365f031b2f2e88b299874fb85f55906178e7b547775c318350c21e6d86'),
                      ('offline-fence','e8cfaa2b38580e3ba3dea3b714a8b79624d6a376ee887fe5816d707c4717b08a')]:
        check(obj(OUT/(name+'.json'), pin)['operation'] == OP)
    check(not os.path.lexists(SOURCE))
    check(not any(p.read_text().strip()==str(SOURCE) for p in Path('/sys/class/block').glob('loop*/loop/backing_file')))



def engine_members(pg, running=True):
    # The independent snapshot covers the private daemon, its containerd and the
    # one remaining PostgreSQL shim. No peer can disappear except the stopped shim.
    expected = pg['engineMembers'] if pg else {}
    if pg:
        require(sorted(r['comm'] for r in expected.values())==['containerd','containerd-shim','dockerd'])
        require(expected['144310']['comm']=='dockerd' and expected['144310']['parent']==144156
                and expected['144310']['birth']==2741345 and expected['144310']['command']==pg['daemonCommand'])
        if not running:
            expected = {k:v for k,v in expected.items() if v['comm']!='containerd-shim'}
    actual = {}
    for p in Path('/proc').glob('[0-9]*'):
        try:
            name = (p/'comm').read_text().strip()
            exe = os.readlink(p/'exe') if (p/'exe').is_symlink() else ''
            if not any(n in ('dockerd','containerd') or n.startswith('containerd-shim')
                       for n in (name,Path(exe).name)):
                continue
            fields = (p/'stat').read_text().rsplit(')',1)[1].split()
            require(p.stat().st_uid==0 and fields[0]!='Z' and exe.startswith('/') and not exe.endswith(' (deleted)'))
            require([(p/'ns'/k).stat().st_ino for k in ('mnt','net','pid')]==[MNT,NET,4026532850])
            cmd = (p/'cmdline').read_bytes()
            if name=='containerd-shim':
                require(pg and pg['postgresId'].encode() in cmd.split(b'\0')
                        and (proc(pg['pid'])/'stat').read_text().rsplit(')',1)[1].split()[1]==p.name)
            actual[p.name] = dict(comm=name,exe=exe,birth=int(fields[19]),parent=int(fields[1]),command=sha(cmd))
        except (FileNotFoundError,ProcessLookupError):
            require(not p.exists())
    require(actual==expected)
    if pg:
        require(next(r['parent'] for r in actual.values() if r['comm']=='containerd')==144310)


def escrow(t):
    custody = t['obj'](UI/'custody.json',CUSTODY)
    accept = t['obj'](VAULT/'accept.json',custody['authorization'])
    ready = t['obj'](UI/'ready.json',custody['readySha256'])
    receive = t['obj'](VAULT/'receive.json',ready['authorization'])
    require(not os.path.lexists(t['OUT']/'hold.json'))
    require(ready['previousPid'] == 142890 and ready['previousFd'] == 11 and ready['pid'] == 143730
            and ready['generationFd'] == 4 and ready['detachedSha256'] == t['DETACHED']
            and ready['authorization'] == accept['receiveSha256'] and accept['readySha256'] == custody['readySha256'])
    yes(custody,'passiveEscrow','generationHeld')
    yes(accept,'passiveEscrowApproved','bothDescriptionsVerified')
    require(custody['priorGenerationReleased'] is False and custody['restoredOid'] == 73877 and custody['safetyOid'] == 16384)
    for row in (custody,ready,accept,receive):
        require(row['reservation'] == custody['reservation'] and row['generation'] == t['OLD']
                and row['operation'] == t['OP'] and row['releaseGeneration'] is False)
    require(receive['operatorSha256'] == accept['operatorSha256'] == ready['operatorSha256'] == TRANSFER)
    receipt = t['vault'](receive['vault'])
    require(receipt['archiveSha256'] == ready['archiveSha256'] and ready['rawSha256'] == custody['rawSha256'] == t['RAW'])
    require(ready['readback'] == receive['vault']['readback']['sha256'])
    holder, receiver = os.pidfd_open(142890), os.pidfd_open(143730)
    previous = t['obj'](t['OUT']/'transfer-ready.json',t['READY'])
    proc = Path('/proc/143730')

    def guard():
        require(not select.select([receiver,holder],[],[],0)[0])
        require(not os.path.lexists(UI/'hold.json') and not os.path.lexists(t['SOURCE']))
        raw(UI/'custody.json',CUSTODY)
        for p, fd, record, mnt, net in ((proc,4,ready,4026532848,4026531833),
                                      (t['HOLDER'],11,previous,4026532942,4026532866)):
            require(p.stat().st_uid == 0 and os.readlink(p/'exe') == '/usr/bin/python3.12')
            require((p/'stat').read_text().rsplit(')',1)[1].split()[19] == record['birth'])
            require(sha((p/'cmdline').read_bytes()) == record['commandSha256'])
            require((p/'syscall').read_text().split()[0] == '34')
            require(not (p/'task'/p.name/'children').read_text().strip())
            require([(p/'ns'/k).stat().st_ino for k in ('mnt','net','pid')] == [mnt,net,4026532850])
            t['locked'](p/'fd'/str(fd), p/'fdinfo'/str(fd))
        t['inventory'](receive['offlineEvidenceSha256'])
        detached_history(t,holder)

    guard()
    return custody,receiver,holder,guard



GEN = 'ui-9a9bac9b5b2740488a7a0c3dcd03832f'
BASE = ROOT / GEN
IN = BASE / 'failed-closure-review'
OUT = BASE / 'failed-closure-once'
MOUNT = BASE / 'filesystem'
DISK = Path('/mnt/c/Users/PC/sabalanerp-qa-' + GEN[3:] + '/data.ext4')
SYS = Path('/sys/class/block/loop2')
DEV = os.makedev(7, 2)
SIZE = 11 * 1024**3
ENGINE = '7cadb6b8-bed9-4603-9856-17fed9f6b1dc'
START = '481e4dfdd2e8772b8079c7f0ace331286a556fb7ca542cfa1bc4de773eec2857'
DAEMON = '006cb4fc4ee8e4fe86ce36f9f5861847db8780769bbff5bccd6af5230dd010b1'
OPERATOR = '4c01274898529dc205b9e7e02116ba7bf6fda3ee9cd27cb8a6f031c513e8ac88'
BLUE = 'f0957f6366df809c5e1ef52571d3385f98a383c9'
CANDIDATE = 'e18dd4579e0454de7827dcf6c210cc04d2129a76'
MNT, NET = 4026532939, 4026532866
PGDATA = Path('/var/lib/docker/volumes/sabalanerp_postgres_data/_data')
BOOT = 'c89c6f577a9106f0c8eb6abb752de6f5d901c2fa47ddcb9cbefbeb09552feb40'
ME = Path('/proc/self')
LIB = ctypes.CDLL(None, use_errno=True)


REFREEZER = '980dbc419556ab4ee80ec27cf50934f68ba950ca732afec2348dd44c1108e4a8'
ISSUED_FREEZE = 'bb26cec71bc816990c01078b900262de3c55d1c9d0bc77ffe98139b87dc7e11f'
PRIOR_FREEZE = 'e82ee8981299f56638d39758dc6c82b97cc83b97100ff9b3c9af09880b8efdec'
FREEZER = '5ecf8d7dfd12d55c06e5a7d3ecf50ca83a2a5e5787564e69fc263d24d27aac29'


def transport_rows(freeze, lines):
    plan = json.loads(raw(ROOT/GEN/'synthetic/bootstrap-target.json',freeze['planSha256'],16*1024**2),
                      object_pairs_hook=unique)
    require(plan['engineId']==ENGINE and plan['backupHost']!=plan['productionBackupHost'])
    source = 'sabalan-qa-backup@'+plan['backupHost']+':/checkpoints'
    require(re.fullmatch(r'sabalan-qa-backup@[A-Za-z0-9.-]+:/checkpoints', source))
    writer = str(freeze['remoteMountId'])
    devices = {'1266':'0:177','1388':'0:200','1454':'0:200','1455':'0:201',writer:'0:'+str(freeze['remoteDevice'])}
    require(writer=='1483' and freeze['remoteDevice']==201)
    require(len(lines)==len(devices)==5 and {s.split()[0] for s in lines}==devices.keys())
    for line in lines:
        row = line.split()
        require(row[2]==devices[row[0]] and row[-3:-1]==['fuse.sshfs',source])
        options = set(row[5].split(','))
        if row[0] in ('1455',writer):
            require(row[3]=='/' and (row[4]==str(REMOTE))==(row[0]==writer) and 'ro' not in options
                    and {'rw','nosuid','nodev','noexec'} <= options
                    and {'default_permissions','allow_other','rw'} <= set(row[-1].split(',')))
        else:
            require('ro' in options and 'rw' not in options and row[4]!=str(REMOTE))
    return {s.split()[0]:sha(s.encode()) for s in lines}


def renewed(t, pin):
    first = t['obj'](VAULT/'freeze.json', PRIOR_FREEZE)
    require(digest(pin) == ISSUED_FREEZE)
    next_row = t['obj'](VAULT/'freeze-2.json', ISSUED_FREEZE)
    require(first['operatorSha256'] == FREEZER and next_row['operatorSha256'] == REFREEZER)
    raw(S/'held_ui_freeze.py', FREEZER)
    raw(S/'held_ui_refreeze_final.py', REFREEZER)
    for row in (first, next_row):
        require(row['format']=='held-ui-empty-engine-freeze/v1' and row['independentReview'] is True
                and row['seedAuthorized'] is False and row['generation']==GEN and row['engineId']==ENGINE
                and row['startup']==START and row['daemon']==DAEMON
                and row['issuedAt'] < row['deadline'] <= row['issuedAt']+900000)
    require(first['issuedAt'] < next_row['issuedAt'] and pin != PRIOR_FREEZE)
    require(next_row['previousFreeze']==PRIOR_FREEZE and next_row['lockPid']==155881
            and next_row['lockBirth']=='2872890' and type(next_row['remoteDevice']) is int
            and first['launchSha256']!=next_row['launchSha256'] and first['launchFile']!=next_row['launchFile'])
    for k in ('reservation','planSha256','image','controlInputSha256','layerSha256',
              'scripts','hostSha256','launcherSha256','windowsSha256'):
        require(first[k] == next_row[k])
    require(next_row['remoteDevice']>0 and next_row['remoteDevice'] not in (177,200)
            and type(next_row['remoteMountId']) is int and next_row['remoteMountId']>0
            and next_row['remoteMountId'] not in (1266,1388,1454))
    return next_row


def now():
    return time.time_ns() // 1000000


def save(name, **fields):
    data = (json.dumps(dict(fields, generation=GEN, engineId=ENGINE, startup=START, daemon=DAEMON,
                            observedAt=now(), releaseAdmission=False, custodyReleased=False),
                       sort_keys=True, separators=(',', ':')) + '\n').encode()
    with (OUT/name).open('xb') as f:
        os.fchmod(f.fileno(), 0o400)
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    T['sync'](OUT)
    raw(OUT/name, sha(data), 16*1024**2)
    return sha(data)


def fresh(g):
    after_support(g['issuedAt'])
    require(type(g['issuedAt']) is type(g['deadline']) is int
            and g['issuedAt'] <= now() < g['deadline'] <= g['issuedAt'] + 900000)


def admission(stage, pin, previous):
    after_support(now())
    g = report(stage, pin, 'failed-ui-decision/v1')
    require(g['action'] == stage and g['generation'] == GEN and g['engineId'] == ENGINE
            and g['startup'] == START and g['daemon'] == DAEMON and g['custody'] == CUSTODY
            and g['previous'] == previous and g['releaseGeneration'] is False and g['replay'] is False)
    after_support(g['issuedAt'])
    yes(g,'supportExpiredVerified','historyPreserved')
    require(g['qualified'] is g['apiAdmission'] is False)
    fresh(g)
    raw(Path(__file__), g['operatorSha256'], 256*1024)
    yes(g, 'independentReview', 'exclusiveWindow', 'holdsPreserved', 'referenceAware', 'twoRecoveryPoints')
    digest(g['nonce'])
    for key in ('localSix', 'capacity', 'recoveryPoints', 'closure'):
        name = key if key == 'closure' else stage+'-'+key
        row = report(name, g[key], 'failed-ui-' + key + '/v1')
        require(row['generation'] == GEN and type(row['observedAt']) is int
                and row['observedAt'] <= g['issuedAt'] and 0 <= now()-row['observedAt'] < 900000)
        yes(row, 'independentReview')
        if key == 'localSix':
            yes(row, 'sixHealthy', 'unchanged')
        if key == 'capacity':
            yes(row, 'bothHosts', 'sufficient', 'referenceAware')
        if key == 'recoveryPoints':
            yes(row, 'twoVerified', 'offsite', 'holdsPreserved')
        for ref in row['evidence']:
            require(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{1,119}',ref['name']))
            raw(IN / ref['name'], ref['sha256'], 32*1024**2)
        require(len(set(ref['sha256'] for ref in row['evidence'])) == len(row['evidence']))
        require(len(row['evidence']) >= (2 if key in ('capacity', 'recoveryPoints') else 1))
    return g


PUBLICATIONS = (
    'c4da7541eea573f174ff5d6b6e62d79f7cb18b11cd1b9f971916aca6c3959570',
    '04b34e783facd35eb3378a7c9b819a88fd796d053946079879270a1a0c1b0fc0',
    '3f7cfbd14a1b3d2001d84d4dcfa09737744d07fb97dd5d3158599a1eb404231e')
RETURN = '34fe2237efa581cfe5fca87cd97846a7fad56671c43e951a41a96887dc7223f4'
INDEX = '2a6674ac0fc4223c017b4a12df2cef96c8090ed7a6e7d1b0dee58bdc06e6142a'
LIVE_RECORDS = '910c167d555d9c31229792383cb20377ed3cb64fa89515e307b69eaa0e689e04'
# apiRoutingIdentity(browser, apiRoutingSnapshot(browser).api) in a4a703b8,
# indexed by the exact three PUBLICATIONS above. Never substitute UI identity.
API_IDENTITIES = (
    'ecb73f1fa0088de2d2e8b24104d96fe719494252a3e43eb45bc16c0cc789e18d',
    '57a05082001aa881a0bdea8b005f246359542260c92a014015fdde61f6b8f9f1',
    '4bb7257cce531de5a1f039d4cf89dfd874109965692cb0436057a2636f60a09a')
UNTIL = '2026-12-25T18:49:20.785Z'
EDGE_STATE = Path('/opt/sabalanerp/.deploy-state/erp-blue-green')


def millis(value):
    dt = datetime.fromisoformat(value)
    require(dt.tzinfo == timezone.utc and dt.isoformat(timespec='milliseconds').replace('+00:00','Z') == value)
    return round(dt.timestamp()*1000)


def after_support(at):
    require(type(at) is int and millis(UNTIL) < at <= now())


def incident(c):
    after_support(c['observedAt'])
    require(c['outcome']=='FAILED_UI_RETURNED_BLUE' and c['qualified'] is False
            and c['apiAdmission'] is False and c['supportUntil']==UNTIL and c['returnSha256']==RETURN
            and c['publications']==list(PUBLICATIONS) and c['freeze']==ISSUED_FREEZE
            and c['manifestSha256']==GREEN and c['generation']==GEN and c['engineId']==ENGINE)
    require(not {'bootstrapSha256','promoteSha256','bootstrapVerified','promotionVerified'} & c.keys())
    yes(c,'failedWitnessPreserved','blueHeadVerified','retentionExpired','allReadersDrained',
        'noPendingOperations','independentReview','clockVerified','allHistoryPreserved')
    index = read(IN/'ui-9a9b-rollback-index.json',INDEX)
    require(c['index']==INDEX and index['engine']==ENGINE and index['generation']==GEN
            and index['receipt']==RETURN and index['head']==PUBLICATIONS[2] and index['retainedUntil']==UNTIL
            and index['qualification'] is index['releaseAdmission'] is False
            and index['publications']=={f'published-{i:08}.json':pin for i,pin in enumerate(PUBLICATIONS,1)})
    observed = read(IN/'ui-9a9b-live-records-1798139144764.json',LIVE_RECORDS)
    require(c['liveRecords']==LIVE_RECORDS and observed['index']==INDEX and observed['generation']==GEN
            and observed['engine']==ENGINE and observed['head']==PUBLICATIONS[2] and observed['supportUntil']==UNTIL
            and observed['apiIdentities']==list(API_IDENTITIES) and observed['originalJournals']==index['journals']
            and observed['releaseAdmission'] is observed['shutdownAuthorized'] is observed['apiAdmission'] is observed['qualified'] is False
            and observed['ledgerSha256']==c['ledgerSha256'] and observed['operationsSha256']==c['operationsSha256'])
    for name,ref in observed['inputs'].items():
        require(name==ref['name'] and re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9_.-]+',name)
                and len(raw(IN/name,ref['sha256'],16*1024**2))==ref['bytes'])
    raw(IN/'record-ui-two-intent.json',index['intent'],32*1024**2)
    raw(IN/'record-ui-two-failure.json',index['failure'],32*1024**2)
    raw(IN/'record-ui-two-return.json',RETURN,32*1024**2)
    artifact = json.loads(raw(IN/'green-manifest.json',GREEN,16*1024**2), object_pairs_hook=unique)
    require(artifact['commit']==CANDIDATE)
    plan = json.loads(raw(IN/'failure-plan.json',c['uiPlanSha256'],16*1024**2), object_pairs_hook=unique)
    require(plan['engineId']==ENGINE and plan['applicationCommit']==BLUE
            and plan['networkNamespaceIdentity']==f'net:[{NET}]' and plan['backupHost']!=plan['productionBackupHost'])
    require(set(c['observations'])=={'clock','support','drain','failure','history','journals','rollback','holds'})
    require(len(set(c['observations'].values()))==8)
    for key,pin in c['observations'].items():
        raw(IN/('failure-'+key+'.json'),pin,32*1024**2)
    clock = report('failure-clock',c['observations']['clock'],'failed-ui-clock/v1')
    require(clock['generation']==GEN and clock['independentReview'] is True
            and clock['supportUntil']==UNTIL and clock['observedAt']<=c['observedAt']<clock['observedAt']+900000)
    after_support(clock['observedAt'])
    for k in ('support','drain','rollback','holds'):
        evidence = report('failure-'+k,c['observations'][k],'failed-ui-'+k+'/v1')
        require(clock_verified(evidence,c) and evidence['generation']==GEN and evidence['head']==PUBLICATIONS[2])
        yes(evidence,'independentReview','historyPreserved')
        if k=='support':
            require(evidence['supportUntil']==UNTIL)
            yes(evidence,'allPromisesExpired','noExtensions')
        elif k=='drain':
            for field in ('requests','sockets','inflightWrites','pendingIntents','readers','borrowers'):
                require(type(evidence[field]) is int and evidence[field]==0)
            yes(evidence,'workersStopped','noPublicWriters','clientsDrained','noPendingWork')
        elif k=='rollback':
            require(evidence['returnSha256']==RETURN and evidence['publications']==list(PUBLICATIONS))
            yes(evidence,'automaticReturn','blueHealthyBeforeStop','greenWitnessFailed','noReplay')
        else:
            yes(evidence,'referenceAware','twoVerified','noBlockingHold','historicalHoldsPreserved')
        require(len(evidence['evidence'])>0)
        for ref in evidence['evidence']:
            require(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{1,119}',ref['name']))
            raw(IN/ref['name'],ref['sha256'],32*1024**2)
    docs = []
    for i,pin in enumerate(PUBLICATIONS,1):
        row = json.loads(raw(IN/f'published-{i:08}.json',pin,8*1024**2), object_pairs_hook=unique)
        require(row['format']=='sabalan-browser-publication/v1' and row['generation']==row['registry']['generation']==i)
        require(row['previousPublicationSha256']==(PUBLICATIONS[i-2] if i>1 else None))
        docs.append(row)
    blue,green,back = [r['registry']['current']['erp'] for r in docs]
    require(blue==back and blue!=green==artifact['browserId'])
    retired, = [b for b in docs[2]['registry']['builds'] if b['id']==green]
    require(retired['retiredAt'] and retired['supportUntil']==UNTIL)
    for b in docs[2]['registry']['builds']:
        if b['retiredAt'] is not None:
            require(millis(b['supportUntil'])<=millis(UNTIL))
    return docs


def live_bytes(path, limit, uid):
    st = path.lstat()
    require(path.resolve(strict=True)==path and stat.S_ISREG(st.st_mode) and st.st_dev==DEV
            and st.st_nlink==1 and st.st_uid==uid and st.st_mode & 0o077==0 and 0<st.st_size<=limit)
    with path.open('rb') as f:
        data = f.read(limit+1)
        require(os.path.samestat(st,os.fstat(f.fileno())) and os.path.samestat(st,path.lstat()) and len(data)==st.st_size)
    return data


def clock_verified(row,c):
    after_support(row['observedAt'])
    return row['observedAt']<=c['observedAt']<row['observedAt']+900000


def live_history(c):
    docs = incident(c)
    after_support(now())
    require(not os.path.lexists(EDGE_STATE/'protected-detach.json'))
    pub = EDGE_STATE/'publications'
    require(pub.resolve(strict=True)==pub and pub.stat().st_dev==DEV and pub.stat().st_mode & 0o077==0)
    require(not any(os.path.lexists(BASE/f) for f in ('transport-once','closure-once')))
    require({p.name for p in pub.iterdir()}=={f'published-{i:08}.json' for i in range(1,4)})
    for i,pin in enumerate(PUBLICATIONS,1):
        require(sha(live_bytes(pub/f'published-{i:08}.json',8*1024**2,pub.stat().st_uid))==pin)
    catalog = report('failure-journals',c['observations']['journals'],'failed-ui-journals/v1')
    require(clock_verified(catalog,c))
    require(catalog['generation']==GEN and catalog['independentReview'] is True and catalog['head']==PUBLICATIONS[2])
    require(set(catalog['journals'])=={'ui','api','socket'})
    observed = read(IN/'ui-9a9b-live-records-1798139144764.json',LIVE_RECORDS)
    require(catalog['journals']==observed['journals'])
    index = read(IN/'ui-9a9b-rollback-index.json',INDEX)
    require(catalog['index']==INDEX and catalog['originalJournals']==index['journals'])
    yes(catalog,'originalBytesVerified','noHistoryRemoved')
    for k,spec in catalog['journals'].items():
        folder = EDGE_STATE/'journals'/k
        st = folder.lstat()
        require(folder.resolve()==folder and stat.S_ISDIR(st.st_mode) and st.st_dev==DEV
                and st.st_uid==spec['uid'] and st.st_mode & 0o077==0)
        files = sorted(p.name for p in folder.iterdir())
        require(spec['count']==index['journals'][k]['count'])
        require(len(files)==spec['count']*2 and all(re.fullmatch(r'[0-9a-f]{32}\.(intent|complete)\.json',n) for n in files))
        ids = sorted({n[:32] for n in files})
        require(len(ids)==spec['count'])
        h = hashlib.sha256()
        for rid in ids:
            a,b = (live_bytes(folder/(rid+'.'+suffix+'.json'),4096,st.st_uid) for suffix in ('intent','complete'))
            h.update((rid+':'+sha(a)+':'+sha(b)+'\n').encode())
            intent,end = (json.loads(x,object_pairs_hook=unique) for x in (a,b))
            require(set(intent)==set('format id instanceId registryIdentity generation buildId slotId image manifestSha256 method startedAt'.split()))
            require(set(end)==set('format id instanceId intentSha256 outcome completedAt'.split()))
            require(intent['format']=='sabalan-browser-operation/v1' and end['format']=='sabalan-browser-operation-completion/v1')
            require(end['id']==intent['id']==rid and digest(intent['instanceId'])==end['instanceId']
                    and end['intentSha256']==sha(a) and end['outcome'] in ('UPSTREAM_ENDED','NOT_FORWARDED'))
            require(millis(intent['startedAt'])<=millis(end['completedAt'])<=c['observedAt'])
            n = intent['generation']
            require(type(n) is int and 1<=n<=3)
            doc = docs[n-1]
            registry = doc['registry']
            build, = [b for b in registry['builds'] if b['id']==intent['buildId']]
            require(build['application']=='erp')
            if k=='ui':
                require(digest(intent['registryIdentity'])==doc['registryIdentity'])
                route = build
            else:
                require(k in ('api','socket') and digest(intent['registryIdentity'])==API_IDENTITIES[n-1])
                route, = [b for b in registry['apiBindings'] if b['buildId']==intent['buildId']]
                require(route['browserManifestSha256']==build['manifestSha256'])
            require(all(intent[field]==route[field] for field in ('slotId','image','manifestSha256')))
            digest(intent['manifestSha256'])
            require(all(re.fullmatch('[a-z][a-z0-9_-]{7,95}',intent[x]) for x in ('buildId','slotId')))
            require(re.fullmatch('sha256:[0-9a-f]{64}',intent['image']) and intent['method'] in
                    ('GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'))
        require(h.hexdigest()==spec['sha256'] and sorted(p.name for p in folder.iterdir())==files)


def decisions(g):
    c = report('closure', g['closure'], 'failed-ui-closure/v1')
    yes(c, 'failedWitnessPreserved', 'blueHeadVerified', 'rollbackVerified', 'journalClosed',
        'noActiveOperation', 'noActiveLease', 'noUnresolvedClaim', 'noOutstandingHold',
        'fd9Closed', 'writersFenced', 'rollbackHealthy', 'holdsPreserved')
    require(c['engineId'] == ENGINE and c['generation'] == GEN and c['manifestSha256'] == GREEN)
    start = T['obj'](UI/'start.json', START)
    auth = T['obj'](VAULT/'start-v2.json', start['authorization'])
    freeze = renewed(T,c['freeze'])
    daemon = read(BASE/'daemon.json', DAEMON)
    require(auth['format'] == 'held-ui-successor/v2' and auth['action'] == 'START_ONE_EMPTY_UI_V2'
            and auth['seedAuthorized'] is False and auth['emptyOnly'] is True
            and auth['engineAuthorized'] is True and auth['deletionAuthorized'] is False
            and auth['releaseGeneration'] is False and auth['newInode'] == 1970324838631720)
    require(start['newGeneration'] == auth['newGeneration'] == freeze['generation'] == GEN
            and start['custody'] == auth['custody'] == CUSTODY
            and start['operatorSha256'] == auth['operatorSha256'] == OPERATOR
            and start['reservation'] == auth['reservation'] == freeze['reservation']
            and start['emptyEngineOnly'] is True and start['seedAuthorized'] is False)
    raw(S/'held_ui_successor_v2.py', OPERATOR)
    raw(S/'held_ui_successor.py', '249bca2b39663eed126974a2fce8365884a9d375a60b47b28de3811cbcb2e324')
    require(T['proof'](auth['allocation'])['backing']['path'] == str(DISK)
            and start['allocation'] == auth['allocation']['sha256'])
    require(freeze['format'] == 'held-ui-empty-engine-freeze/v1' and freeze['independentReview'] is True
            and freeze['engineId'] == ENGINE and freeze['startup'] == START and freeze['daemon'] == DAEMON
            and freeze['seedAuthorized'] is False and start['at'] < freeze['issuedAt'] < c['observedAt'])
    require(start['mount'] == daemon['mount'] == auth['newMountNamespace'] == f'mnt:[{MNT}]'
            and daemon['net'] == f'net:[{NET}]' and daemon['device'] == '/dev/loop2'
            and start['generationFd'] == 5 and start['pid'] == 144156 and daemon['pid'] == 144310
            and str(start['birth']) == '2722403' and str(daemon['birth']) == '2741345')
    incident(c)
    return c, start


def disk(attached=True):
    st = DISK.lstat()
    require(DISK.resolve() == DISK and stat.S_ISREG(st.st_mode) and st.st_nlink == 1
            and st.st_ino == 1970324838631720 and st.st_size == SIZE)
    paths = [p for p in SYS.parent.glob('loop*/loop/backing_file') if p.read_text().strip() == str(DISK)]
    if attached:
        require(paths == [SYS/'loop/backing_file'] and (SYS/'dev').read_text().strip() == '7:2')
        require(all(int((SYS/'loop'/name).read_text()) == 0 for name in ('offset','sizelimit','autoclear')))
        require(int((SYS/'size').read_text())*512 == SIZE and not list((SYS/'holders').iterdir()))
    else:
        require(not paths and not (SYS/'loop/backing_file').exists()
                and (not SYS.exists() or int((SYS/'size').read_text()) == 0))
    return st


def proc(pid):
    return Path('/proc', str(pid))


def live(pid, birth, exe, cmd):
    p = proc(pid)
    require(p.stat().st_uid == 0 and os.readlink(p/'exe') == exe and sha((p/'cmdline').read_bytes()) == cmd)
    require((p/'stat').read_text().rsplit(')',1)[1].split()[19] == str(birth))
    require([(p/'ns'/k).stat().st_ino for k in ('mnt','net','pid')] == [MNT,NET,4026532850])


def wait(handle, pid):
    require(select.select([handle], [], [], 180)[0])
    for _ in range(100):
        if not proc(pid).exists():
            return
        time.sleep(.1)
    require(False)


def engine(start, plan, handles, running=True):
    engine_members(plan, running)
    require(not select.select(list(handles.values()), [], [], 0)[0])
    require(not os.path.lexists(UI/'engine-exit.json'))
    live(144156, 2722403, '/usr/bin/python3.12', start['commandSha256'])
    live(144310, 2741345, '/usr/bin/dockerd', plan['daemonCommand'])
    require((proc(144310)/'stat').read_text().rsplit(')',1)[1].split()[1] == '144156')
    T['locked'](proc(144156)/'fd/5', proc(144156)/'fdinfo/5')
    st = Path('/run/docker.sock').lstat()
    require(stat.S_ISSOCK(st.st_mode) and [st.st_dev, st.st_ino] == plan['socket'])
    require(Path('/run/docker.pid').read_text().strip() == '144310')


def docker(*args, timeout=60):
    return subprocess.run(['/usr/bin/docker', '--host', 'unix:///run/docker.sock', *args],
                          stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=timeout)


def inventory(plan, running):
    require(docker('info','--format','{{.ID}}').stdout.decode().strip() == ENGINE)
    ids = docker('ps','-aq','--no-trunc').stdout.decode().split()
    pg = digest(plan['postgresId'])
    require(set(ids) == set(plan['containers']) and pg in ids)
    for cid in ids:
        row, = json.loads(docker('inspect', cid).stdout)
        spec = plan['containers'][cid]
        state = row['State']
        require(row['Id'] == cid and row['Image'] == spec['image'] and row['Name'] == spec['name']
                and row['RestartCount'] == spec['restarts'] and not state['OOMKilled'] and not state['Error'])
        if cid == pg:
            require(row['Name'] == '/sabalanerp-postgres-1' and row['Image'] ==
                    'sha256:5fe8ca7fc662071188c30271cb870d1ce9a6ec4578c934b064697ae77a9241e1'
                    and row['Config']['StopSignal'] == 'SIGINT' and not row['HostConfig']['AutoRemove']
                    and row['HostConfig']['RestartPolicy']['Name'] == 'unless-stopped'
                    and row['RestartCount'] == 0 and state['StartedAt'] == plan['startedAt'])
            require([m['Name'] for m in row['Mounts'] if m['Type']=='volume'] == ['sabalanerp_postgres_data'])
        if cid == pg and running:
            require(state['Pid'] == plan['pid'] and state['Health']['Status'] == 'healthy'
                    and state['Running'] and not state['Paused'] and not state['Restarting'])
        else:
            require(state['Status'] == 'exited' and state['ExitCode'] == 0 and not state['Running'])
            if cid == pg:
                finished = state['FinishedAt']
    require(docker('ps','-q','--no-trunc').stdout.decode().split() == ([pg] if running else []))
    if not running:
        return finished


TRANSPORT = BASE/'failed-transport-once'
ORDER = (1483,1455,1454,1388)
GROUPS = {1455:(161456,161458,161459,161454),1388:(156744,156746,156747,156742)}
# PID -> (start ticks, direct parent, comm). Relay processes remain outside the private mount.
TRANSPORT_TREE = {
    156742:(2882861,156740,'Relay(156744)'),
    156744:(2882861,156742,'sshfs'),
    156746:(2882864,156742,'ssh'),
    156747:(2882864,156746,'ssh.exe'),
    161454:(2902032,161452,'Relay(161456)'),
    161456:(2902032,161454,'sshfs'),
    161458:(2902034,161454,'ssh'),
    161459:(2902035,161458,'ssh.exe'),
}
RELAYS = {156742,161454}
ANCESTOR_BIRTH = {156740:2882859,161452:2902029}
ANCESTORS = set(ANCESTOR_BIRTH)


def topology(g):
    require(set(g['clients'])==set(map(str,TRANSPORT_TREE)))
    require(set(g['ancestors'])==set(map(str,ANCESTORS)))
    for pid,(birth,parent,comm) in TRANSPORT_TREE.items():
        spec = g['clients'][str(pid)]
        require(str(spec['birth'])==str(birth) and spec['parent']==parent and spec['comm']==comm)
        digest(spec['command'])
        if pid in RELAYS or comm=='ssh.exe':
            require(spec['exe']=='/init')
    for pid in ANCESTORS:
        spec = g['ancestors'][str(pid)]
        require(str(spec['birth'])==str(ANCESTOR_BIRTH[pid]) and type(spec['uid']) is int
                and spec['mount']==4026532848 and spec['net']==4026531833
                and spec['exe']=='/init' and spec['comm']=='SessionLeader')
        digest(spec['command'])


def process_tree(g, clients, handles):
    topology(g)
    for pid in TRANSPORT_TREE.keys()-clients:
        require(select.select([handles[pid]],[],[],0)[0] and not proc(pid).exists())
    parents = {TRANSPORT_TREE[pid][1] for pid in clients} & ANCESTORS
    for pid in clients | parents:
        p = proc(pid)
        require(not select.select([handles[pid]],[],[],0)[0])
        fields = (p/'stat').read_text().rsplit(')',1)[1].split()
        if pid in parents:
            require(fields[1]=='2')
            r = g['ancestors'][str(pid)]
            mount,net,uid = r['mount'],r['net'],r['uid']
        else:
            r = g['clients'][str(pid)]
            mount,net = (4026532848,4026531833) if pid in RELAYS else (MNT,NET)
            uid = 0
            require(int(fields[1])==TRANSPORT_TREE[pid][1])
            children = set()
            for task in (p/'task').iterdir():
                require([(task/'ns'/k).stat().st_ino for k in ('mnt','net','pid')]==[mount,net,4026532850])
                children.update(map(int,(task/'children').read_text().split()))
            require(children=={child for child in clients if TRANSPORT_TREE[child][1]==pid})
        require(fields[19]==str(r['birth']) and (p/'comm').read_text().strip()==r['comm'])
        require(p.stat().st_uid==uid and os.readlink(p/'exe')==r['exe']
                and sha((p/'cmdline').read_bytes())==r['command'])
        require([(p/'ns'/k).stat().st_ino for k in ('mnt','net','pid')]==[mount,net,4026532850])
        require(not select.select([handles[pid]],[],[],0)[0])


def transport_record(pin, freeze, closure_pin):
    require(not os.path.lexists(TRANSPORT/'hold.json'))
    result = read(TRANSPORT/'retired.json',pin)
    g = report('transport',result['authorization'],'failed-ui-decision/v1')
    after_support(g['issuedAt'])
    topology(g)
    require(g['action']=='transport' and g['closure']==closure_pin and g['previous'] is None
            and g['generation']==GEN and g['engineId']==ENGINE and g['custody']==CUSTODY
            and g['startup']==START and g['daemon']==DAEMON and g['operatorSha256']==sha(Path(__file__).read_bytes())
            and g['replay'] is g['releaseGeneration'] is g['shutdownAuthorized'] is False)
    yes(g,'independentReview','exclusiveWindow','twoRecoveryPoints','holdsPreserved','referenceAware',
        'retirePrivateViewsOnly','zeroBorrowers','writesFinished','readersDrained','offsiteReadbackVerified')
    require(result['releaseAdmission'] is False and result['generation']==GEN and result['engineId']==ENGINE
            and result['order']==list(ORDER) and result['processesExited'] is True)
    ids = transport_rows(freeze,result['views'])
    require(g['views']==ids and g['issuedAt']<=result['observedAt']<g['deadline']<=g['issuedAt']+900000)
    yes(g,'custodiansReleasedSeparately','noPendingWork','receiptIntegrityVerified')
    require(set(g['observations'])=={'integrity','readers','custodians','mounts','processes','independentReadback'})
    require(len(set(g['observations'].values()))==6)
    for name,value in g['observations'].items():
        raw(IN/('transport-'+name+'.json'),value,32*1024**2)
    intent = read(TRANSPORT/'intent.json',result['intent'])
    require(intent['authorization']==result['authorization'] and intent['views']==result['views']
            and intent['order']==result['order'] and intent['generation']==GEN and intent['engineId']==ENGINE)
    pg = report('transport-postgres',g['postgres'],'failed-ui-postgres/v1')
    require(all(pg['rows'][k]==v for k,v in ids.items()))
    previous = result['intent']
    for n in ORDER:
        item = read(TRANSPORT/(str(n)+'.json'),result['history'][str(n)])
        require(item['previous']==previous and item['line']==ids[str(n)] and item['id']==n
                and item['releaseAdmission'] is False and item['naturalExits']==list(GROUPS.get(n,())))
        previous = result['history'][str(n)]
    return result['views']


def transport_save(name, **fields):
    data = (json.dumps(dict(fields,generation=GEN,engineId=ENGINE,observedAt=now(),releaseAdmission=False),
                       sort_keys=True,separators=(',',':'))+'\n').encode()
    file = TRANSPORT/(name+'.json')
    with file.open('xb') as f:
        os.fchmod(f.fileno(),0o400)
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    T['sync'](TRANSPORT)
    raw(file,sha(data))
    return sha(data)


def drained(rows, pg, clients, handles, g):
    scan(rows,pg)
    require(not proc(418646).exists() and not proc(155881).exists())
    process_tree(g,clients,handles)
    for p in Path('/proc').glob('[0-9]*'):
        try:
            ns = (p/'ns/mnt').stat().st_ino
            if ns != MNT:
                require(not any(line.split()[2] in ('0:200','0:201') for line in (p/'mountinfo').read_text().splitlines()))
            elif (p/'comm').read_text().strip() in ('sshfs','ssh','ssh.exe','fusermount','fusermount3'):
                require(int(p.name) in clients)
            for path in [p/'cwd',p/'root',p/'exe',*(p/'fd').iterdir()]:
                try:
                    require(path.stat().st_dev not in (200,201))
                except (FileNotFoundError,ProcessLookupError):
                    require(not os.path.lexists(path))
            for line in (p/'maps').read_text().splitlines():
                require(line.split()[3] not in ('00:c8','00:c9'))
        except (FileNotFoundError,ProcessLookupError):
            require(not p.exists())


def retire(g, token, c, start, guard, handles, freeze):
    require(not os.path.lexists(TRANSPORT) and not os.path.lexists(OUT))
    require(g['shutdownAuthorized'] is False)
    yes(g,'retirePrivateViewsOnly','zeroBorrowers','writesFinished','readersDrained','offsiteReadbackVerified')
    yes(g,'custodiansReleasedSeparately','noPendingWork','receiptIntegrityVerified')
    require(set(g['observations'])=={'integrity','readers','custodians','mounts','processes','independentReadback'})
    require(len(set(g['observations'].values()))==6)
    pg = report('transport-postgres',g['postgres'],'failed-ui-postgres/v1')
    require(pg['generation']==GEN and pg['engineId']==ENGINE and pg['independentReview'] is True)
    require(pg['mountNamespace'] not in (4026532848,4026532942,MNT) and type(pg['pid']) is int and pg['pid']>1)
    require((BASE/'filesystem').stat().st_dev==DEV and Path('/var/lib/docker').samefile(MOUNT/'docker'))
    rows = mounts()
    require(pins(rows)==pg['rows'])
    views = sorted(s for s in rows.values() if s.split()[-3]=='fuse.sshfs')
    require(g['views']==transport_rows(freeze,views))
    topology(g)
    clients = set(TRANSPORT_TREE)
    fds = {pid:os.pidfd_open(pid) for pid in clients | ANCESTORS}
    process_tree(g,clients,fds)
    for path in (REMOTE,REMOTE/'inquiry-retirement'):
        st = path.lstat()
        require(st.st_dev==201 and stat.S_ISDIR(st.st_mode) and st.st_uid==0 and st.st_mode & 0o700==0o700
                and not (os.statvfs(path).f_flag & os.ST_RDONLY))
    require(REMOTE.stat().st_ino==1 and stat.S_IMODE(REMOTE.stat().st_mode)==0o700)
    def fence():
        guard()
        live_history(c)
        engine(start,pg,handles)
        no_deployment_owner(c)
        edge_views(rows,pg)
        for name,value in g['observations'].items():
            raw(IN/('transport-'+name+'.json'),value,32*1024**2)
        raw(IN/'transport.json',token)
        require(not os.path.lexists(OUT))
        drained(rows,pg,clients,fds,g)
        for device in (200,201):
            if any(r.split()[2]=='0:'+str(device) for r in rows.values()):
                require((Path('/sys/fs/fuse/connections')/str(device)/'waiting').read_text().strip()=='0')
        fresh(g)
    def target(n):
        line = rows[n]
        r = line.split()
        path = Path(r[4])
        require(path.is_relative_to(ROOT) and path.resolve(strict=True)==path and path.is_dir()
                and path.stat().st_dev==int(r[2].split(':')[1]) and not tags(line) and not tags(rows[int(r[1])])
                and len([s for s in rows.values() if s.split()[4]==r[4]])==1
                and not any(int(s.split()[1])==n for s in rows.values()))
        return path
    for n in ORDER:
        target(n)
    fence()
    idle(pg,c)
    fence()
    process_tree(g,clients,fds)
    fresh(g)
    TRANSPORT.mkdir(mode=0o700)
    T['sync'](BASE)
    try:
        intent = transport_save('intent',authorization=token,views=views,order=ORDER)
        history = {}
        previous = intent
        for n in ORDER:
            fence()
            path = target(n)
            process_tree(g,clients,fds)
            require(mounts()==rows)
            fresh(g)
            # UMOUNT_NOFOLLOW only. Never force, detach lazily, remount or signal a client.
            require(LIB.umount2(os.fsencode(path),8)==0)
            line = rows.pop(n)
            require(mounts()==rows)
            for pid in GROUPS.get(n,()):
                wait(fds[pid],pid)
                clients.remove(pid)
            fence()
            previous = history[str(n)] = transport_save(str(n),previous=previous,line=sha(line.encode()),id=n,
                                                       naturalExits=GROUPS.get(n,()))
        independent_transports()
        idle(pg,c)
        fence()
        receipt = transport_save('retired',authorization=token,intent=intent,order=ORDER,views=views,
                                 history=history,processesExited=True)
        transport_record(receipt,freeze,g['closure'])
        print('TRANSPORT_REVIEW_REQUIRED',receipt,flush=True)
    except BaseException:
        transport_save('hold',authorization=token)
        raise


def checkpoint_views(freeze, processes):
    views = transport_record(retirement_pin,freeze,retirement_closure)
    kept = [line for line in views if line.split()[0]=='1266']
    require(len(kept)==1)
    for path in processes:
        lines = (path/'mountinfo').read_text().splitlines()
        require([line for line in lines if line.split()[-3]=='fuse.sshfs']==kept)
        require(not any(line.split()[2] in ('0:200','0:201') or line.split()[4]==str(REMOTE)
                        or int(line.split()[0]) in ORDER for line in lines))
    return kept


def independent_transports():
    # A transport still in this namespace would prevent the exclusive post-exit scan.
    for p in Path('/proc').glob('[0-9]*'):
        try:
            if (p/'ns/mnt').stat().st_ino == MNT:
                require((p/'comm').read_text().strip() not in ('sshfs','ssh','fusermount','fusermount3'))
        except (FileNotFoundError,ProcessLookupError):
            require(not p.exists())


def no_deployment_owner(c):
    require(c['deploymentLockInode']==401362 and not proc(155881).exists())
    state = Path('/opt/sabalanerp/.deploy-state/deployment.lock')
    runtime = Path('/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data/deployment-runtime-control.lock')
    keys = set()
    for path, key in ((state,'deploymentLockInode'),(runtime,'runtimeLockInode')):
        st = path.lstat()
        require(path.resolve()==path and st.st_dev==DEV and stat.S_ISREG(st.st_mode)
                and st.st_ino==c[key] and st.st_nlink==1 and st.st_uid==0 and stat.S_IMODE(st.st_mode)==0o600)
        require(path!=runtime or st.st_size==0)
        keys.add(st.st_ino)
    require(len(keys)==2 and not any(re.search(r'\b07:02:'+str(i)+r'\s',line)
            for i in keys for line in Path('/proc/locks').read_text().splitlines()))
    for p in Path('/proc').glob('[0-9]*'):
        try:
            for fd in (p/'fd').iterdir():
                try:
                    st = fd.stat()
                    require(st.st_dev!=DEV or st.st_ino not in keys)
                except (FileNotFoundError, ProcessLookupError):
                    continue
        except (FileNotFoundError, ProcessLookupError):
            require(not p.exists())


MIGRATION_TARGET = 'e72a3a787cd6da728c258d319057d8b2c5b06574'
RUNTIME_TARGET = 'cf716d5dfdf5d8e040cd33af98de490115e0ebcb'
HANDOFF = '082bdd44dca914ba54f5105a84b324f7c20312aaa503785afcb5c7086fa1e188'
TERMINAL = 'e6dbc8f75a97660f959c0693cf0f564be24ccce111a4af9efc8c3e13e4ce542a'
# Ordered immutable operation ID, PostgreSQL report JSONB text hash,
# ciphertext checksum and PostgreSQL checkpoint JSONB text hash.
SYNTHETIC = (
    ('deploy-20261224T164046Z-25a04e7fd8a7dd56-release',
     '639239f1112bb057a322add2247f73d6b755d1ed93e0a37497df869dae52ee68',
     'be410066410a85863c9d64576f1c2cb2cf9731993d06b61eabe75c3dcf8dbad6',
     '538f6a0d45918678e48152f4d0a5a58210535f27ed407e0d43e9db54efc395a9'),
    ('deploy-20261224T164520Z-823e9ccdf9bfad73-release',
     '028477359de88fbc8a4f0e5abb7634f43a1bbaa95589b5996e9239a3537ac370',
     '6d50b2faec0e4c06d8226714cd6088644f94a1a7834f740046135de906cf14d2',
     'ed5c30cc19526e94cd662a7b243fc134d11531c467aa3d48030891420a5bb859'),
    ('deploy-20261224T164846Z-9f026e867f9deeaa-release',
     '331d8c4f8377dd5c655cc2dcaf50b7066cf9cc512c15419a4c89dc7fddc59418',
     '4ed41f8692a99b7903391d776d7783a5b3c31e21d13787abe5203c047a63e958',
     '3c3fcfbc871183be9e48817cfea4bf679d1a9f5ef0cac9e89bf542f4daeb5e99'),
    ('deploy-20261224T173658Z-a42f4088d1fc5cd9-release',
     '01539a480f79e1a80b086c2c3a26fa47a3d81024ec16687d2a2b594f8981379f',
     '9704f705d74b85094086c89b5bfaf94c467244112067f0cea390fc184089134c',
     'b58b483c7284acee4a5a96c362bc0753da10cdb644ba94129896d30a5064fb85'),
)


def verify_lineage(snapshot):
    require(snapshot['ok'] is True)
    reports = BASE/'synthetic/reports'
    folder = reports/'synthetic-handoff'
    complete = read(folder/'complete.json', HANDOFF)
    terminal = read(reports/(SYNTHETIC[-1][0]+'-terminal-readback.json'), TERMINAL)
    require(complete['releaseAdmission'] is False and len(complete['stages']) == 3)
    require(terminal['mode']=='seal' and terminal['readback'] is True and terminal['adoption'] is False
            and terminal['releaseAdmission'] is False and terminal['phase']=='SYNTHETIC_RUNTIME_VERIFIED'
            and terminal['operation']==SYNTHETIC[-1][0])
    records = snapshot['records']
    require(len(records)==4)
    seals = []
    for index, (op, report_pin, checksum, checkpoint_pin) in enumerate(SYNTHETIC):
        item = records[index]
        require(item['pins']==[report_pin, checksum, checkpoint_pin])
        seal = item['seal']
        require(seal['id']==op and seal['releaseId']==op[7:] and seal['done'] is True)
        if index==3:
            require(seal['phase']==terminal['phase'] and seal['target']==RUNTIME_TARGET
                    and seal['report']=={'syntheticRuntime':terminal['receipt']})
            break
        stage = ('current','accounting','reader')[index]
        entry = complete['stages'][index]
        file = folder/(stage+'-seal.json')
        require(entry['operation']==op and entry['seal']['file']==str(file))
        report_row = seal['report']
        require(seal['target']==MIGRATION_TARGET and seal['phase']=='SYNTHETIC_MIGRATIONS_VERIFIED'
                and report_row['stage']==stage and report_row['verifiedCount']==(548,555,556)[index]
                and report_row['releaseAdmission'] is False and report_row['prefixPin']==complete['prefixPin']
                and report_row['reviewPin']==entry['review']['sha256']
                and read(file,entry['seal']['sha256'])==dict(report_row, phase=seal['phase']))
        seals.append(seal)
    rows = snapshot['rows']
    require(len(rows)==556 and len({row['name'] for row in rows})==556 and all(r['done'] is True for r in rows))
    require(sha('\n'.join(r['name']+':'+r['checksum'] for r in rows[:439]).encode()) ==
            '6af61eefc035a0e625ddffb53a005ea581082bcf47650582539d55fe974bdd60')
    counts = [0,0,0]
    for row in rows[439:]:
        receipt = json.loads(row['logs'], object_pairs_hook=unique)
        [owner] = [i for i,s in enumerate(seals) if receipt['deploymentId']==s['id']
                   and receipt['releaseId']==s['releaseId']]
        counts[owner] += 1
    require(counts==[109,7,1])
    # Mirror deployment-synthetic-acl.ts history(), retaining original log bytes
    # and PostgreSQL JSONB key order. No report, SQL text or log is printed.
    history = sha(json.dumps(dict(seals=seals,rows=rows),ensure_ascii=False,separators=(',',':')).encode())
    require(history==terminal['history']==terminal['receipt']['history'])
    return dict(complete=HANDOFF,terminal=TERMINAL,history=history)


def idle(plan, closure):
    inventory(plan, True)
    p = proc(plan['pid'])
    require(os.readlink(p/'exe') == '/usr/local/bin/postgres' and p.stat().st_uid == 70
            and (p/'stat').read_text().rsplit(')',1)[1].split()[19] == str(plan['birth'])
            and (p/'ns/mnt').stat().st_ino == plan['mountNamespace'])
    ids = ','.join("'"+r[0]+"'" for r in SYNTHETIC)
    sql = """BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
    SELECT json_build_object('ok', current_database()='sabalanerp_qa_road_legacy'
    AND NOT EXISTS(SELECT FROM pg_stat_activity WHERE datname IS NOT NULL AND pid<>pg_backend_pid())
    AND NOT EXISTS(SELECT FROM pg_locks WHERE locktype='advisory')
    AND NOT EXISTS(SELECT FROM pg_prepared_xacts) AND NOT EXISTS(SELECT FROM pg_replication_slots)
    AND (SELECT count(*)=556 AND bool_and(finished_at IS NOT NULL AND rolled_back_at IS NULL)
        AND encode(sha256(convert_to(string_agg(migration_name||':'||checksum,chr(10)
        ORDER BY migration_name COLLATE "C"),'UTF8')),'hex')='%s' FROM public._prisma_migrations)
    AND (SELECT count(*) FILTER (WHERE id IN (%s))=4
        AND bool_and(("activeKey" IS NULL AND "completedAt" IS NOT NULL AND
          (id IN (%s) OR phase IN ('ROLLED_BACK','COMPLETED'))) IS TRUE)
        AND encode(sha256(convert_to(string_agg(id||':'||phase,chr(10)
        ORDER BY id COLLATE "C"),'UTF8')),'hex')='%s' FROM public.deployment_operations),
    'records',(SELECT json_agg(json_build_object(
        'pins',json_build_array(encode(sha256(convert_to("reportJson"::text,'UTF8')),'hex'),
            "checkpointJson"->>'checksum',encode(sha256(convert_to("checkpointJson"::text,'UTF8')),'hex')),
        'seal',json_build_object('id',id,'releaseId',"releaseId",'phase',phase,'report',"reportJson",
            'target',"targetCommit",'done',"completedAt" IS NOT NULL AND "activeKey" IS NULL))
        ORDER BY "startedAt") FROM public.deployment_operations WHERE id IN (%s)),
    'rows',(SELECT json_agg(json_build_object('name',migration_name,'checksum',checksum,
        'done',finished_at IS NOT NULL AND rolled_back_at IS NULL,'logs',logs)
        ORDER BY migration_name COLLATE "C") FROM public._prisma_migrations));
    ROLLBACK;""" % (digest(closure['ledgerSha256']),ids,ids,digest(closure['operationsSha256']),ids)
    data = docker('exec',plan['postgresId'],'psql','-XAtq','-v','ON_ERROR_STOP=1','-U',
                  'sabalan_qa_control','-d','sabalanerp_qa_road_legacy','-c',sql).stdout
    return verify_lineage(json.loads(data,object_pairs_hook=unique))


def mounts():
    lines = (ME/'mountinfo').read_text().splitlines()
    result = {int(s.split()[0]): s for s in lines}
    require(len(result) == len(lines))
    return result


def pins(rows):
    return {str(k): sha(s.encode()) for k,s in rows.items()}


def tags(line):
    f = line.split()
    return f[6:f.index('-')]


def scan(rows, pg=None, exclusive=False):
    # Check all views and propagation peers, including retained namespace descriptors.
    require(mounts() == rows)
    peers = {t.split(':')[1] for line in rows.values() if line.split()[2]=='7:2'
             for t in tags(line) if t.startswith('shared:')}
    views, references = {MNT: rows.values()}, set()
    members = set()
    for p in Path('/proc').glob('[0-9]*'):
        try:
            ns = (p/'ns/mnt').stat().st_ino
            if ns == MNT:
                members.add(int(p.name))
            if ns not in views:
                views[ns] = (p/'mountinfo').read_text().splitlines()
            for task in (p/'task').iterdir():
                try:
                    require((task/'ns/mnt').stat().st_ino == ns)
                except (FileNotFoundError, ProcessLookupError):
                    require(not task.exists())
            for fd in (p/'fd').iterdir():
                try:
                    target = os.readlink(fd)
                    if match := re.fullmatch(r'mnt:\[(\d+)\]', target):
                        references.add(int(match[1]))
                    if exclusive:
                        st = fd.stat()
                        require(st.st_dev != DEV and not (stat.S_ISBLK(st.st_mode) and st.st_rdev == DEV)
                                and target != str(DISK))
                except (FileNotFoundError, ProcessLookupError):
                    continue
        except (FileNotFoundError, ProcessLookupError):
            require(not p.exists())
    if exclusive:
        require(members == {os.getpid()})
    for ns, lines in views.items():
        if pg and ns == pg['mountNamespace']:
            require(sha(('\n'.join(lines)+'\n').encode()) == pg['mountinfoSha256'])
        for line in lines:
            fields = line.split()
            if ' - nsfs ' in line and (m := re.fullmatch(r'/?mnt:\[(\d+)\]',fields[3])):
                references.add(int(m[1]))
            if ns == MNT or (pg and ns == pg['mountNamespace']):
                continue
            require(fields[2] != '7:2' and not fields[4].startswith(str(MOUNT))
                    and not any(t.partition(':')[2] in peers for t in tags(line)))
    require(references <= views.keys() and MNT not in references)
    if pg:
        require(pg['mountNamespace'] in views and pg['mountNamespace'] != MNT)


EDGE = {
    '/opt/sabalan-edge-5dfbcca6': ('5dfbcca6f4f889fce8680fad233f4130ef35ca01',
        '7e219d9ca80c4034fae42e7444e413a287b2989b25b152105ba718b1eb05e358'),
    '/opt/sabalan-edge-a4a703b8': ('a4a703b86d0309210324fac9aab34619fc1ab039',
        '7acfa066c4afd8b70f5275e0bc4ced588e3c6a32611900405fcda02be4522534'),
}


def edge_target(k, line, spec):
    fields = line.split()
    target = Path(fields[4])
    commit, legacy = EDGE[str(target)]
    require(type(spec['id']) is int and spec['id']==k and spec['commit']==commit
            and spec['device']==fields[2] and spec['sourceRoot']==fields[3]
            and fields[3].startswith('/') and fields[3]!='/' and '\\' not in fields[3]
            and ' - ext4 ' in line and ('ro' in fields[5].split(',') and 'rw' not in fields[5].split(',')))
    require((fields[2]=='7:2' and ' - ext4 /dev/loop2 ' in line) or fields[2]=='8:112')
    require(target.resolve(strict=True)==target and os.statvfs(target).f_flag & os.ST_RDONLY)
    fd = os.open(target,os.O_PATH|os.O_NOFOLLOW|os.O_DIRECTORY)
    try:
        st = os.fstat(fd)
        require(stat.S_ISDIR(st.st_mode) and str(st.st_ino)==spec['inode']
                and f'{os.major(st.st_dev)}:{os.minor(st.st_dev)}'==fields[2]
                and re.search(r'^mnt_id:\s+'+str(k)+'$',(ME/'fdinfo'/str(fd)).read_text(),re.M))
        for filename,pin in [('deploy.sh','1280c4985eb1ef56ffdfc25904cc09d9e162fdb77eb472cd1e451c6fbee17ed6'),
                             ('legacy-backend-signal.py',legacy)]:
            file = target/'deploy/scripts'/filename
            info = file.lstat()
            require(file.resolve(strict=True)==file and stat.S_ISREG(info.st_mode) and info.st_dev==st.st_dev
                    and 0<info.st_size<=4*1024**2 and sha(file.read_bytes())==pin)
    finally:
        os.close(fd)


def edge_views(rows, pg):
    specs = pg['edgeBinds']
    require(set(specs)==set(EDGE))
    selected = {k:s for k,s in rows.items() if s.split()[4].startswith('/opt/sabalan-edge-')}
    require(len(selected)==2 and {s.split()[4] for s in selected.values()}==set(EDGE))
    for k,line in selected.items():
        spec = specs[line.split()[4]]
        edge_target(k,line,spec)
        require(pg['rows'][str(k)]==sha(line.encode()) and not any(int(s.split()[1])==k for s in rows.values()))
    return specs


def inspect_target(k, line, edges):
    f = line.split()
    target = Path(f[4])
    require(str(target) == f[4] and target.resolve(strict=True) == target and '\\' not in f[4])
    if str(target) in EDGE:
        require(f[2]=='7:2')
        edge_target(k,line,edges[str(target)])
    elif f[2] == '7:2':
        require(' - ext4 /dev/loop2 ' in line and
                (target == MOUNT or target.is_relative_to(MOUNT) or
                 target == Path('/var/lib/docker') or target.is_relative_to('/var/lib/docker') or
                 str(target) in ('/opt/sabalanerp','/usr/local/bin')))
    else:
        require(target in (MOUNT/'net/qa', MOUNT/'interop'))
    fd = os.open(target, os.O_PATH | os.O_NOFOLLOW)
    try:
        require(re.search(r'^mnt_id:\s+'+str(k)+'$', (ME/'fdinfo'/str(fd)).read_text(), re.M))
    finally:
        os.close(fd)
    return target


def plan_order(rows, order, edges):
    require(all(type(k) is int for k in order) and len(order) == len(set(order)))
    targets = {k for k,s in rows.items() if s.split()[2]=='7:2' or s.split()[4].startswith(str(MOUNT)+'/')}
    require(targets == set(order) and rows[order[-1]].split()[4] == str(MOUNT))
    pending = dict(rows)
    for k in order:
        require(not any(int(s.split()[1]) == k for s in pending.values()))
        line = pending.pop(k)
        inspect_target(k, line, edges)
        require(not tags(line) or (line.split()[2]=='7:2' and len(tags(line))==1
                                  and re.fullmatch('shared:[0-9]+',tags(line)[0])))
        parent = rows[int(line.split()[1])]
        require(not tags(parent) or int(line.split()[1]) in targets)


def detach(g, plan, guard):
    rows = mounts()
    require(pins(rows) == plan['rows'])
    order = plan['order']
    edges = plan['edgeBinds']
    plan_order(rows, order, edges)
    shared = {k for k in order if tags(rows[k])}
    require(set(plan['private']) == set(map(str, shared)))
    scan(rows, exclusive=True)
    fd = os.open(MOUNT, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        require(os.fstat(fd).st_dev == DEV and LIB.syncfs(fd) == 0)
    finally:
        os.close(fd)
    history = []
    for k in order:
        if k not in shared:
            continue
        guard()
        scan(rows, exclusive=True)
        name = inspect_target(k, rows[k], edges)
        fd = os.open(name, os.O_PATH | os.O_NOFOLLOW)
        try:
            require(re.search(r'^mnt_id:\s+'+str(k)+'$', (ME/'fdinfo'/str(fd)).read_text(), re.M))
            attr = (ctypes.c_uint64*4)(0,0,1 << 18,0)  # MS_PRIVATE on this one mount, never recursive
            fresh(g)
            require(LIB.mount_setattr(fd, b'', 0x1000, ctypes.byref(attr), ctypes.sizeof(attr)) == 0)
        finally:
            os.close(fd)
        rows[k] = rows[k].replace(' '+tags(rows[k])[0]+' - ', ' - ', 1)
        require(not tags(rows[k]) and sha(rows[k].encode()) == plan['private'][str(k)])
        scan(rows, exclusive=True)
        history.append(save('private-'+str(k)+'.json', mountId=k, line=plan['private'][str(k)]))
    for k in order:
        guard()
        scan(rows, exclusive=True)
        target = inspect_target(k,rows[k], edges)
        fresh(g)
        subprocess.run(['/usr/bin/umount','--internal-only','--no-mtab','--no-canonicalize','--',str(target)],
                       stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=60)
        old = rows.pop(k)
        scan(rows, exclusive=True)
        history.append(save('unmounted-'+str(k)+'.json', mountId=k, line=sha(old.encode())))
    guard()
    scan(rows, exclusive=True)
    require(not any(s.split()[2]=='7:2' for s in rows.values()))
    fd = os.open('/dev/loop2',os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        st = os.fstat(fd)
        require(stat.S_ISBLK(st.st_mode) and st.st_rdev == DEV)
        guard()
        fresh(g)
        fcntl.ioctl(fd, 0x4C01, 0)
    finally:
        os.close(fd)
    for _ in range(50):
        if not (SYS/'loop/backing_file').exists():
            break
        time.sleep(.1)
    st = disk(False)
    scan(rows, exclusive=True)
    result = hashlib.sha256()
    with DISK.open('rb') as image:
        require(os.path.samestat(st,os.fstat(image.fileno())))
        for _ in range(2816):
            block = image.read(4194304)
            require(len(block)==4194304)
            result.update(block)
        require(not image.read(1) and os.path.samestat(st,os.fstat(image.fileno())))
    require(os.path.samestat(st,disk(False)))
    scan(rows, exclusive=True)
    return result.hexdigest(), history


def next_grant(stage, previous):
    print('WAITING', stage, previous, flush=True)
    pin = digest(sys.stdin.readline(66).removesuffix('\n'))
    g = admission(stage, pin, previous)
    record = {'shutdown':'ready.json','engine':'postgresStop.json','detach':'stopped.json'}[stage]
    require(g['issuedAt'] >= read(OUT/record,previous)['observedAt'])
    return g, pin


def supervisor(grant, token, c, start, guard, handles, views):
    pg = report('postgres', grant['postgres'], 'failed-ui-postgres/v1')
    yes(pg,'independentReview')
    require(pg['generation'] == GEN and pg['engineId'] == ENGINE)
    require(pg['mountNamespace'] not in (4026532848,4026532942,MNT)
            and type(pg['pid']) is int and pg['pid']>1)
    require((PGDATA/'postmaster.pid').is_file() and PGDATA.stat().st_dev==DEV)
    require((ME/'ns/mnt').stat().st_ino == MNT and (ME/'ns/net').stat().st_ino == NET)
    require((BASE/'filesystem').stat().st_dev == DEV and Path('/var/lib/docker').samefile(MOUNT/'docker'))
    engine(start,pg,handles)
    independent_transports()
    rows = mounts()
    require(pins(rows) == pg['rows'])
    edges = edge_views(rows,pg)
    no_deployment_owner(c)
    scan(rows, pg)
    guard()
    fresh(grant)
    global claimed
    live_history(c)
    fresh(grant)
    OUT.mkdir(mode=0o700)
    claimed = True
    T['sync'](BASE)
    T['directory'](OUT)
    ready = save('ready.json', authorization=token, pid=os.getpid(), birth=(ME/'stat').read_text().rsplit(')',1)[1].split()[19],
                 commandSha256=sha((ME/'cmdline').read_bytes()), mount=os.readlink(ME/'ns/mnt'), net=os.readlink(ME/'ns/net'),
                 launcher=144156, edgeBinds=edges, retirement=retirement_pin, checkpointViews=views, postgres=grant['postgres'], custody=CUSTODY)
    go, approval = next_grant('shutdown', ready)
    require(go['postgres']==grant['postgres'] and go['closure']==grant['closure'])
    yes(go, 'keeperVerified', 'postgresStopAuthorized')
    require(go['engineStopAuthorized'] is False)
    guard()
    engine(start,pg,handles)
    scan(rows, pg)
    no_deployment_owner(c)
    independent_transports()
    lineage = idle(pg,c)
    pgfd = os.pidfd_open(pg['pid'])
    require((proc(pg['pid'])/'stat').read_text().rsplit(')',1)[1].split()[19] == str(pg['birth']))
    cid = pg['postgresId']
    guard()
    engine(start,pg,handles)
    scan(rows,pg)
    no_deployment_owner(c)
    require(not select.select([pgfd], [], [], 0)[0])
    require(not proc(418646).exists())
    edge_views(rows,pg)
    live_history(c)
    fresh(go)
    save('shutdown-intent.json', authorization=approval, ready=ready)
    then = int(time.time())
    require(docker('stop','--timeout=-1',cid,timeout=300).stdout.decode().strip()==cid)
    wait(pgfd,pg['pid'])
    finished = inventory(pg,False)
    logs = docker('logs','--since',str(then),cid)
    require(b'database system is shut down' in logs.stdout+logs.stderr
            and not os.path.lexists(PGDATA/'postmaster.pid'))
    stopped = save('postgresStop.json', postgresId=cid, finishedAt=finished, exitCode=0, postgresClean=True,
                   ledgerSha256=c['ledgerSha256'], operationsSha256=c['operationsSha256'], authorization=approval,
                   syntheticLineage=lineage)
    stop, engine_pin = next_grant('engine',stopped)
    require(stop['closure']==go['closure'] and stop['postgres']==go['postgres'])
    yes(stop,'postgresCleanVerified','engineStopAuthorized','keeperVerified')
    guard()
    engine(start,pg,handles,running=False)
    require(inventory(pg,False)==finished)
    no_deployment_owner(c)
    after = mounts()
    require(sha((ME/'mountinfo').read_bytes()) == stop['mountinfoSha256'])
    scan(after)
    edge_views(after,pg)
    require(not proc(418646).exists())
    independent_transports()
    live_history(c)
    save('engine-intent.json', authorization=engine_pin, postgresStopSha256=stopped)
    fresh(stop)
    signal.pidfd_send_signal(handles[144310],signal.SIGTERM)
    wait(handles[144310],144310)
    wait(handles[144156],144156)
    engine_members(None)
    guard()
    exit_file = UI/'engine-exit.json'
    exit_pin = sha(exit_file.read_bytes())
    exit_row = T['obj'](exit_file,exit_pin)
    require(exit_row['startup']==START and exit_row['exitCode']==0 and exit_row['cleanShutdownProven'] is False
            and exit_row['at']>=go['issuedAt'])
    rows = mounts()
    scan(rows,exclusive=True)
    edge_views(rows,pg)
    stopped_pin = save('stopped.json', edgeBinds=edges, postgresStopSha256=stopped, engineExit=exit_pin, rows=pins(rows),
                       launcherExited=True, engineStopped=True, authorization=engine_pin)
    auth, det = next_grant('detach',stopped_pin)
    yes(auth,'privateMountsApproved','cleanExitVerified','detachAuthorized','noForeignViews')
    require(auth['engineExit']==exit_pin and auth['closure']==go['closure'] and auth['postgresStop']==stopped)
    plan = report('mountGraph',auth['mountGraph'],'failed-ui-mountGraph/v1')
    require(plan['generation']==GEN and plan['engineId']==ENGINE and plan['stopped']==stopped_pin and plan['rows']==pins(rows))
    yes(plan,'independentReview')
    def fence():
        guard()
        engine_members(None)
        raw(exit_file,exit_pin)
        require(not proc(144156).exists() and not proc(144310).exists())
        fresh(auth)
    live_history(c)
    fence()
    require(not set(plan['order']) & {int(s.split()[0]) for s in views})
    require(plan['edgeBinds']==edges)
    edge_views(rows,pg)
    plan_order(rows,plan['order'],edges)
    save('detach-intent.json', authorization=det, stopped=stopped_pin, mountGraphSha256=auth['mountGraph'])
    raw_pin, history = detach(auth,plan,fence)
    keeper_guard()
    engine_members(None)
    require(checkpoint_views(T['obj'](VAULT/'freeze-2.json', c['freeze']),[ME])==views)
    require(not proc(144156).exists() and not proc(144310).exists())
    receipt = save('detachment.json', authorization=det, keeper=ready, postgresStopSha256=stopped, engineExit=exit_pin,
                   closureSha256=auth['closure'], recoveryPointsSha256=auth['recoveryPoints'], mountGraphSha256=auth['mountGraph'],
                   source=str(DISK), sourceInode=1970324838631720, device='/dev/loop2', history=history,
                   rawSha256=raw_pin, rawBytes=SIZE, detached=True, unmounted=True, independentReview=False)
    print('DETACHED_REVIEW_REQUIRED', receipt, flush=True)

def main():
    global T, keeper_guard, retirement_pin, retirement_closure
    os.umask(0o077)
    retiring = len(sys.argv)==3 and sys.argv[1]=='retire-transport'
    require((retiring or len(sys.argv)==2) and sys.flags.isolated and sys.dont_write_bytecode and sys.platform=='linux'
            and os.uname().machine=='x86_64' and os.getuid()==os.geteuid()==os.getgid()==os.getegid()==0)
    require(Path.cwd()==IN and Path(__file__)==IN/'failed_ui_closure.py'
            and os.environ.get('WSL_DISTRO_NAME')=='sabalanerp-qa')
    require(sha(Path('/proc/sys/kernel/random/boot_id').read_bytes())==BOOT)
    require([(ME/'ns'/k).stat().st_ino for k in ('mnt','net','pid')] == [4026532848,4026531833,4026532850])
    for entry in ('closure-once','transport-once'):
        require(not os.path.lexists(BASE/entry))
    require(not os.path.lexists(OUT) and not os.path.lexists(UI/'engine-exit.json'))
    os.environ.clear()
    os.environ.update(PATH='/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL='C', HOME='/root')
    raw(S/'held_ui_transfer.py',TRANSFER)
    T = runpy.run_path(str(S/'held_ui_transfer.py'))
    for folder in (S,UI,VAULT,BASE,IN):
        T['directory'](folder)
    token = digest(sys.argv[-1])
    g = admission('transport' if retiring else 'keeper',token,None)
    if not retiring:
        yes(g,'keeperOnly','retirementVerified')
        retirement_pin = digest(g['retirement'])
        retirement_closure = g['closure']
        require(not proc(418646).exists())
        require(read(TRANSPORT/'retired.json',retirement_pin)['observedAt']<=g['issuedAt'])
    require(g['shutdownAuthorized'] is False and g['detachAuthorized'] is False)
    c,start = decisions(g)
    require(c['deploymentLockInode']==401362 and not proc(155881).exists())
    freeze = renewed(T,c['freeze'])
    _, receiver, holder, keeper_guard = escrow(T)
    handles = {pid: os.pidfd_open(pid) for pid in (144156,144310)}
    views = None
    def guard():
        keeper_guard()
        if views is not None:
            require(checkpoint_views(freeze,[ME])==views)
        disk()
        raw(UI/'start.json',START)
        raw(BASE/'daemon.json',DAEMON)
        raw(IN/'closure.json',g['closure'])
        require(not os.path.lexists(OUT/'hold.json'))
    guard()
    live(144156,2722403,'/usr/bin/python3.12',start['commandSha256'])
    T['locked'](proc(144156)/'fd/5', proc(144156)/'fdinfo/5')
    require(not select.select(list(handles.values()), [], [], 0)[0])
    fresh(g)
    # This independent process joins both pinned namespaces atomically. No target fd or lock is taken.
    require(LIB.setns(handles[144156], 0x00020000 | 0x40000000) == 0)
    os.chdir(IN)
    require(Path.cwd()==IN and (ME/'ns/mnt').stat().st_ino == MNT and (ME/'ns/net').stat().st_ino == NET)
    require(not os.path.lexists(OUT))
    live_history(c)
    if retiring:
        retire(g,token,c,start,guard,handles,freeze)
        return
    for sig in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, interrupt)
    try:
        views = checkpoint_views(freeze,[ME,proc(144156),proc(144310)])
        supervisor(g,token,c,start,guard,handles,views)
    except BaseException as e:
        try:
            if claimed:
                save('hold.json', refusal=location(e), authorization=token)
            print('FAILED_UI_CLOSURE_HOLD', location(e), flush=True)
        finally:
            for sig in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):
                signal.signal(sig, signal.SIG_IGN)
            # Never lose the last namespace reference on an error, even on EOF.
            while True:
                signal.pause()


def interrupt(*args):
    raise InterruptedError()


def location(exc):
    tb = exc.__traceback__
    lines = []
    while tb:
        if tb.tb_frame.f_code.co_filename == __file__:
            lines.append(str(tb.tb_lineno))
        tb = tb.tb_next
    return '-'.join(lines)


if __name__ == '__main__':
    claimed = False
    try:
        main()
    except Exception as error:
        sys.exit('FAILED_UI_CLOSURE_REFUSED:'+location(error))
