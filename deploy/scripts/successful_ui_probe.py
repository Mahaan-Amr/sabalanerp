"""Read-only preallocation slice of 42aa0a52. No API allocation or lock release."""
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
BASE = ROOT/'api-admission'
IN = BASE/'review'
CLAIM = BASE/'start-once'
S = ROOT/'ui-64cb7491bd874964ab705bfaed0c321c/synthetic'
UI = S/'generation-transfer-once'
VAULT = S/'vault-review'
CUSTODY = '1e85b0d9c10b3bee2a5d70e9c94b23cd89fc1529ce4ac6bc68b8423cc08e3881'
TRANSFER = 'bc7dfbd11c0d2cc97147ca7f159b6907331ccca1d8e681c0de1babd5025ebb46'
API = 'af5aee61963bf7a105faeb5636a31a03e2dd0e5d602bab521ad76a03d326abba'
VERIFY = '79e319252572811089119e82c3c1203c5b9e81c6c515ce062c41ae202ac1d1d0'
GREEN = '7a8806c6a1e0cca6137e7e06a590d354b7e0ab545aac8066142506c6953ae9f9'
GIB = 1024**3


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


def fresh(at):
    require(type(at) is int and 0 <= time.time_ns()//1000000-at < 900000)
    return at


def yes(row,*keys):
    require(all(row[k] is True for k in keys))


def authorization(row, action):
    require(row['action'] == action and row['custody'] == CUSTODY and row['releaseGeneration'] is False
            and row['deletionAuthorized'] is False and row['seedAuthorized'] is False)
    yes(row,'independentReview','referenceAware','exclusiveWindow','twoRecoveryPoints','holdsPreserved',
        'recoverableOffsite','locksVerified','noActiveOperation')
    require(type(row['deadline']) is int and time.time_ns()//1000000 < row['deadline'] <= fresh(row['issuedAt'])+900000)
    digest(row['nonce'])


GEN = 'ui-9a9bac9b5b2740488a7a0c3dcd03832f'
START = '481e4dfdd2e8772b8079c7f0ace331286a556fb7ca542cfa1bc4de773eec2857'
DAEMON = '006cb4fc4ee8e4fe86ce36f9f5861847db8780769bbff5bccd6af5230dd010b1'
ENGINE = '7cadb6b8-bed9-4603-9856-17fed9f6b1dc'
OPERATOR = '4c01274898529dc205b9e7e02116ba7bf6fda3ee9cd27cb8a6f031c513e8ac88'


# Preallocation subset of the pinned API stopped() check. Only the API
# allocator can subsequently compare the distinct inode of a real new disk.
def stopped(t,g,mandate,api,checks):
    gen = mandate['generation']
    require(re.fullmatch('ui-[0-9a-f]{32}',gen) and gen != t['OLD'])
    root = ROOT/gen
    start = t['obj'](UI/'start.json',mandate['startup'])
    original = t['obj'](VAULT/'start-v2.json',start['authorization'])
    freeze = checks['renewed'](t,mandate['freeze'])
    daemon = read(root/'daemon.json',freeze['daemon'])
    exit_record = t['obj'](UI/'engine-exit.json',mandate['engineExit'])
    require(gen==GEN and mandate['startup']==START and original['format']=='held-ui-successor/v2'
            and original['releaseGeneration'] is False and original['deletionAuthorized'] is False
            and original['action']=='START_ONE_EMPTY_UI_V2' and original['engineAuthorized'] is True
            and original['seedAuthorized'] is False and original['emptyOnly'] is True)
    require(original['operatorSha256']==OPERATOR and start['generationFd']==5 and start['pid']==144156
            and daemon['pid']==144310 and str(start['birth'])=='2722403' and str(daemon['birth'])=='2741345'
            and start['mount']=='mnt:[4026532939]' and start['emptyEngineOnly'] is True and start['seedAuthorized'] is False)
    raw(S/'held_ui_successor_v2.py', OPERATOR)
    raw(S/'held_ui_successor.py','249bca2b39663eed126974a2fce8365884a9d375a60b47b28de3811cbcb2e324')
    require(original['operatorSha256'] == mandate['uiOperatorSha256']
            and freeze['operatorSha256'] == digest(mandate['freezeOperatorSha256']))
    require(start['newGeneration'] == original['newGeneration'] == freeze['generation'] == gen)
    require(start['reservation'] == freeze['reservation'] == original['reservation'] == mandate['uiReservation'])
    require(start['custody'] == original['custody'] == CUSTODY and start['operatorSha256'] == original['operatorSha256'])
    require(freeze['format'] == 'held-ui-empty-engine-freeze/v1' and freeze['independentReview'] is True
            and freeze['seedAuthorized'] is False and freeze['startup'] == exit_record['startup'] == mandate['startup'])
    require(exit_record['exitCode'] == 0 and exit_record['cleanShutdownProven'] is False)
    require(daemon['mount'] == start['mount'] and daemon['net'] == 'net:[4026532866]')
    for record in (start,daemon):
        require(type(record['pid']) is int and record['pid'] > 1 and not Path('/proc',str(record['pid'])).exists())
    require(not (root/'filesystem').is_mount() and root.resolve()==root and root.stat().st_uid==0)
    require(start['mount']==original['newMountNamespace'])
    require(freeze['issuedAt'] < exit_record['at'] and start['at'] < freeze['issuedAt'])
    require(start['pid'] != daemon['pid'] and start['generationFd']>=3)
    require(re.fullmatch('/dev/loop[0-9]+',daemon['device']))
    allocation = t['proof'](original['allocation'])
    require(start['allocation'] == original['allocation']['sha256'])
    image = allocation['backing']['path']
    require(gen == 'ui-'+Path(image).parent.name[-32:] and original['newInode']==1970324838631720 and image==str(FILE))
    require(all(p.read_text().strip() != image for p in Path('/sys/class/block').glob('loop*/loop/backing_file')))
    for p in Path('/proc').glob('[0-9]*'):
        try:
            require(os.readlink(p/'ns/mnt') != daemon['mount'])
            require(all(not row.split()[4].startswith(str(root)+'/filesystem') for row in (p/'mountinfo').read_text().splitlines()))
        except (FileNotFoundError,ProcessLookupError):
            require(not p.exists())
    handoff = ROOT/'retained-ui'/gen/'preserved.json'
    proof = read(handoff,g['preservationSha256'])
    api['preserved'](proof,handoff.parent,read)
    require(proof['generation'] == gen and proof['rawSha256'] != t['RAW'])
    shutdown = report('ui-stop',proof['shutdownSha256'],'held-api-ui-stop/v1')
    checks['validate_closure'](root,shutdown,original,mandate['freeze'],freeze)
    archive = report('ui-archive',mandate['archiveRecord'],'held-api-ui-archive/v1')
    restore = report('ui-readback',mandate['readback'],'held-api-ui-readback/v1')
    witness = report('ui-evidence',g['evidence'],'held-api-evidence/v1')
    require(mandate['shutdown'] == proof['shutdownSha256'] == archive['shutdown'] == restore['shutdown'])
    require(restore['archiveRecord'] == mandate['archiveRecord'])
    for row in (shutdown,archive,restore):
        require(row['generation'] == gen and row['rawSha256'] == proof['rawSha256']
                and row['rawBytes'] == t['SIZE'] and row['independentReview'] is True)
    for row in (archive,restore):
        require(row['archiveSha256'] == proof['archiveSha256'] and row['externalRecordsSha256'] == mandate['externalRecordsSha256'])
        yes(row,'holdsPreserved','completeGeneration','externalRecordsPreserved','durableKeyVerified')
    yes(restore,'authenticatedReadback','restoreVerified','independentRecovery','offsite')
    require(restore['readbackSha256'] == proof['readbackSha256'])
    require(shutdown['startup'] == mandate['startup'] and shutdown['engineExit'] == mandate['engineExit']
            and shutdown['daemon'] == freeze['daemon'] and shutdown['mount'] == start['mount']
            and shutdown['source'] == image and shutdown['sourceInode'] == original['newInode']
            and shutdown['generationFd'] == start['generationFd'] and shutdown['device'] == daemon['device'])
    require(shutdown['launcherPid']==start['pid'] and shutdown['launcherBirth']==start['birth']
            and shutdown['daemonPid']==daemon['pid'] and shutdown['daemonBirth']==daemon['birth'])
    yes(shutdown,'postgresClean','engineStopped','cleanShutdown','unmounted','detached','noActiveOperation',
        'noUnresolvedClaim','noOutstandingHold','noActiveLease','journalClosed','fd9Closed','holdsPreserved')
    for key in ('mountGraphSha256','postgresStopSha256','detachmentSha256','closureSha256','recoveryPointsSha256'):
        raw(IN/(key.removesuffix('Sha256')+'.json'),shutdown[key],16*1024**2)
    for key in ('bootstrapSha256','promoteSha256','uiPlanSha256','manifestSha256'):
        require(witness[key] == proof[key] == shutdown[key] == mandate[key])
    require(witness['operatorSha256'] == VERIFY and witness['reservation'] == g['reservation'])
    require(witness['engineId'] == freeze['engineId'] == shutdown['engineId'] != '4887ff3b-4889-48d0-9c36-44efbf456917')
    decision = read(handoff.parent/'bootstrap.json',proof['bootstrapSha256'])
    require(decision['evidenceSha256'] == witness['evidenceSha256'])
    run = json.loads(raw(handoff.parent/'bootstrap.json.run',witness['evidenceSha256'],32*1024**2))
    require(sha(run['qa']['rawPlan'].encode()) == proof['uiPlanSha256'])
    plan = json.loads(run['qa']['rawPlan'])
    require(plan['engineId'] == freeze['engineId'] and plan['applicationCommit'] == t['BLUE']
            and plan['networkNamespaceIdentity'] == daemon['net'])
    manifest = read(handoff.parent/'bootstrap.json.artifact',GREEN)
    require(manifest['commit'] == api['COMMIT'] and set(witness['images']) == {'backend','frontend'})
    for role,graph in witness['images'].items():
        require(graph == manifest['images'][role]['archiveGraph'] and g['images'][role] == graph['config'])
    require(exit_record['at'] <= shutdown['observedAt'] <= archive['observedAt'] <= fresh(restore['observedAt'])
            <= mandate['issuedAt'] <= fresh(proof['observedAt']) <= fresh(witness['observedAt']))
    return handoff, proof, start



FILE = Path('/mnt/c/Users/PC/sabalanerp-qa-'+GEN[3:]+'/data.ext4')
D = BASE/'disposition-9a9b'
API_PIN = 'f3b6c2e32e271a4bf5f25284d9ea6b39e2c76282cada4a0d5336928f42b6dbba'


def no_conflict():
    for path in (CLAIM, IN/'reserve.json', IN/'allocation.json', IN/'start.json', IN/'confirm.json',
                 UI/'hold.json', ROOT/GEN/'closure-once/hold.json', D/'hold.json'):
        require(not os.path.lexists(path))
    require(not any(p.read_text().strip()==str(FILE) for p in Path('/sys/class/block').glob('loop*/loop/backing_file')))
    for p in Path('/proc').glob('[0-9]*'):
        try:
            name = (p/'comm').read_text().strip()
            require(name not in ('dockerd','containerd') and not name.startswith('containerd-shim'))
            require(not any(row.split()[2]=='7:2' for row in (p/'mountinfo').read_text().splitlines()))
            for fd in (p/'fd').iterdir():
                try:
                    link = os.readlink(fd)
                    require(link not in (str(FILE),str(FILE)+' (deleted)','/dev/loop2','mnt:[4026532939]'))
                except (FileNotFoundError,ProcessLookupError):
                    continue
        except (FileNotFoundError, ProcessLookupError):
            require(not p.exists())


def evidence(item, count):
    refs = item['evidence']
    require(len(refs)>=count and len(set(x['sha256'] for x in refs))==len(refs))
    for ref in refs:
        require(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9._-]{1,119}',ref['name']))
        raw(D/ref['name'],ref['sha256'],32*1024**2)


def reviewed(p, proof, mandate):
    stop = read(IN/'ui-stop.json',mandate['shutdown'])
    recovery = read(IN/'recoveryPoints.json',stop['recoveryPointsSha256'])
    require(recovery['generation']==GEN and recovery['releaseAdmission'] is False)
    yes(recovery,'independentReview','twoVerified','offsite','holdsPreserved')
    require(len({x['sha256'] for x in recovery['evidence']})>=2)
    for x in recovery['evidence']:
        require(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9._-]{1,119}',x['name']))
        raw(ROOT/GEN/'closure-review'/x['name'],x['sha256'],32*1024**2)
    require(proof['rawSha256']==p['rawSha256'] and p['archiveSha256']==proof['archiveSha256']
            and p['shutdown']==mandate['shutdown'] and p['externalRecordsSha256']==mandate['externalRecordsSha256'])
    rb = read(D/'technical.json',p['technical'])
    require(rb['format']=='successor-readback/v1' and rb['id']==p['vaultId'] and rb['generation']==GEN
            and rb['releaseAdmission'] is rb['custodyReleased'] is False
            and rb['readbackSha256']==p['rawSha256'] and rb['rawBytes']==11*GIB
            and rb['codec']=='b6f6cf24713a14b8da60647788495a9efc28c5945c636fc89e1a291b9238d71a')
    yes(rb,'authenticatedReadback','externalRecordsVerified')
    for key in ('shutdown','rawSha256','archiveSha256','externalRecordsSha256','bundleSha256',
                'wrappedKeyPin','commit','measurement','admission'):
        require(rb[key]==digest(p[key]))
    archive = read(IN/'ui-archive.json',mandate['archiveRecord'])
    restore = read(IN/'ui-readback.json',mandate['readback'])
    require(stop['observedAt']<=fresh(rb['observedAt'])<=restore['observedAt']
            and archive['observedAt']<=restore['observedAt'])
    keys = read(D/'durable.json',p['durable'])
    require(keys['format']=='successor-durable-custody/v1' and keys['generation']==GEN
            and keys['technical']==p['technical'] and keys['archiveRecord']==mandate['archiveRecord']
            and keys['readback']==mandate['readback'] and keys['releaseAdmission'] is False
            and keys['archiveSha256']==p['archiveSha256'] and keys['wrappedKeyPin']==p['wrappedKeyPin']
            and keys['basis']==rb['basis'] and keys['shutdown']==mandate['shutdown']
            and restore['observedAt']<=fresh(keys['observedAt'])<=p['issuedAt'])
    yes(keys,'independentReview','durableKeyVerified','independentRecovery','permanentHold',
        'externalRecordsVerified','twoRecoveryPoints','holdsPreserved','restoredFromIndependentStorage')
    if rb['basis'] is not None:
        yes(keys,'permanentDualHold','durableBaseKeyVerified','baseRecovered')
        require(rb['basis']['id']!=p['vaultId'])
        raw(D/'base-hold.json',rb['basis']['retentionSha256'],32*1024**2)
        digest(rb['basis']['keyPin'])
        digest(rb['basis']['retentionSha256'])
    evidence(keys, 5 if rb['basis'] else 3)
    refs = read(D/'references.json',p['references'])
    require(refs['format']=='successor-disposition-references/v1' and refs['generation']==GEN
            and refs['releaseAdmission'] is False and refs['durable']==p['durable']
            and refs['preservationSha256']==p['preservationSha256'] and refs['uiRelease']==p['uiRelease']
            and refs['recoveryPointsSha256']==stop['recoveryPointsSha256']
            and max(proof['observedAt'],keys['observedAt'])<=fresh(refs['observedAt'])<=p['issuedAt'])
    yes(refs,'independentReview','bothHosts','preserveLocalSix','twoRecoveryPoints','holdsPreserved',
        'noDiskReferences','noConcurrentAllocation','sourceOnly','allVaultSourcesHeld','noOutstandingHold',
        'capacityRequiresDisposition','noOperation','locksVerified','escrowVerified')
    evidence(refs, 4)


def main():
    require(len(sys.argv)==5 and sys.flags.isolated and sys.dont_write_bytecode and sys.platform=='linux'
            and os.uname().machine=='x86_64' and os.getuid()==os.geteuid()==os.getgid()==os.getegid()==0)
    require(Path.cwd()==D and os.environ.get('WSL_DISTRO_NAME')=='sabalanerp-qa'
            and sha(Path('/proc/sys/kernel/random/boot_id').read_bytes()) ==
            'c89c6f577a9106f0c8eb6abb752de6f5d901c2fa47ddcb9cbefbeb09552feb40'
            and Path('/proc/self/ns/pid').stat().st_ino==4026532850)
    phase, challenge, pin, decision = sys.argv[1:]
    require(phase in ('before','denied','after','final','sealed'))
    digest(challenge)
    for folder in (ROOT,BASE,IN,S,UI,VAULT,D):
        st = folder.lstat()
        require(folder.resolve()==folder and stat.S_ISDIR(st.st_mode) and st.st_uid==0
                and st.st_dev==os.makedev(8,112) and not st.st_mode & 0o022)
        if folder!=ROOT:
            require(stat.S_IMODE(st.st_mode)==0o700)
    no_conflict()
    raw(BASE/'held_api_successor.py',API_PIN)
    raw(S/'held_ui_transfer.py',TRANSFER)
    raw(BASE/'erp_edge_qa_api.py',API)
    p = read(D/'permit.json',pin)
    raw(D/'successful_ui_probe.py',p['probe'])
    require(p['format']=='successful-ui-disposition/v1' and p['action']=='REVIEW_ONLY_STOPPED_9A9B'
            and p['generation']==GEN and p['custody']==CUSTODY and p['rawBytes']==11*GIB
            and p['releaseAdmission'] is p['engineAuthorized'] is p['releaseGeneration'] is p['seedAuthorized'] is False
            and type(p['deadline']) is int and time.time_ns()//1000000<p['deadline']<=fresh(p['issuedAt'])+900000)
    yes(p,'independentReview','sourceOnly','exclusiveWindow','twoRecoveryPoints',
        'referenceAware','locksVerified','holdsPreserved','escrowPreserved','noActiveOperation')
    require(digest(p['operator'])!=p['probe'] and p['generation']==GEN)
    require(p['deletionAuthorized'] is False and set(p['images'])=={'backend','frontend'})
    digest(p['nonce'])
    if decision!='inspect':
        auth = read(D/'authorization.json',decision)
        require(auth['format']=='successful-ui-dispose/v1' and auth['action']=='DISPOSE_ONLY_STOPPED_9A9B'
                and auth['permit']==pin and auth['generation']==GEN and auth['custody']==CUSTODY
                and auth['nonce']!=p['nonce'] and auth['identity']==p['identity']
                and auth['probe']==p['probe'] and auth['operator']==p['operator']
                and auth['releaseAdmission'] is auth['releaseGeneration'] is auth['engineAuthorized'] is auth['seedAuthorized'] is False)
        yes(auth,'deletionAuthorized','independentReview','sourceOnly','referenceAware','exclusiveWindow',
            'holdsPreserved','escrowPreserved','twoRecoveryPoints','preservationReverified','noActiveOperation')
        digest(auth['nonce'])
        check = read(D/'inspection.json',auth['inspection'])
        require(check['format']=='successful-ui-inspection/v1' and check['permit']==pin
                and check['generation']==GEN and check['rawSha256']==p['rawSha256']
                and check['deletionAuthorized'] is check['releaseAdmission'] is False
                and p['issuedAt']<=fresh(check['at'])<=fresh(auth['issuedAt'])
                and time.time_ns()//1000000<auth['deadline']<=p['deadline'])
        require(digest(check['challenge'])!=challenge)
        observations = ['|'.join((step,check['challenge'],pin,'inspect',
                        p['identity']['sample'] if step in ('before','after') else '13'))
                        for step in ('before','denied','after','final','sealed')]
        require(check['observations']==observations and sha('\n'.join(observations).encode())==check['joint']
                and check['operator']==p['operator'] and check['probe']==p['probe']
                and check['identity']==p['identity'] and check['rawBytes']==11*GIB)
    else:
        require(not os.path.lexists(D/'authorization.json'))
    require(re.fullmatch('[a-f0-9]{32}',p['vaultId']))
    t = runpy.run_path(str(S/'held_ui_transfer.py'))
    api = runpy.run_path(str(BASE/'erp_edge_qa_api.py'))
    checks = runpy.run_path(str(BASE/'held_api_successor.py'))
    custody,receiver,holder,guard = checks['escrow'](t)
    mandate = report('ui-release',p['uiRelease'],'held-api-ui-release/v1')
    authorization(mandate,'RELEASE_SUCCESSFUL_UI_MANDATE_ONLY')
    require(mandate['engineAuthorized'] is False and mandate['uiMandateReleased'] is True
            and mandate['uiReservation']==custody['reservation'] and mandate['issuedAt']<=p['issuedAt']
            and digest(p['reservation'])!=custody['reservation'] and 'newInode' not in p)
    _,proof,start = stopped(t,p,mandate,api,checks)
    witness = report('ui-evidence',p['evidence'],'held-api-evidence/v1')
    require(witness['observedAt']<=p['issuedAt'] and p['nonce']!=mandate['nonce'])
    reviewed(p,proof,mandate)
    i = p['identity']
    for k in ('ntfsParent','ntfsFile','ntfsVolume','wslDevice','wslParent','wslFile','mtimeNs'):
        require(re.fullmatch('[1-9][0-9]{0,19}',i[k]))
    require(i['wslFile']=='1970324838631720' and i['ntfsVolume']=='158262914271363137'
            and i['ntfsFile']!=i['ntfsParent'] and i['wslParent']!=i['wslFile'])
    parent = FILE.parent.lstat()
    require(stat.S_ISDIR(parent.st_mode) and FILE.parent.resolve(strict=True)==FILE.parent
            and (parent.st_dev,parent.st_ino)==(int(i['wslDevice']),int(i['wslParent'])))
    denied = phase in ('denied','final','sealed')
    sample = digest(i['sample'])
    try:
        stream = FILE.open('rb',buffering=0)
    except PermissionError as error:
        require(denied and error.errno==13)
    else:
        with stream:
            st = os.fstat(stream.fileno())
            require(not denied and stat.S_ISREG(st.st_mode) and st.st_nlink==1 and st.st_size==11*GIB
                    and st.st_dev==parent.st_dev and st.st_ino==int(i['wslFile']) and st.st_mtime_ns==int(i['mtimeNs'])
                    and os.path.samestat(FILE.lstat(),st) and FILE.resolve(strict=True)==FILE
                    and sha(stream.read(65536))==sample)
    guard()
    raw(D/'permit.json',pin)
    if decision!='inspect':
        raw(D/'authorization.json',decision)
    no_conflict()
    authorization(mandate,'RELEASE_SUCCESSFUL_UI_MANDATE_ONLY')
    require(time.time_ns()//1000000<p['deadline'])
    if decision!='inspect':
        require(time.time_ns()//1000000<auth['deadline'])
    print('|'.join((phase,challenge,pin,decision,'13' if denied else sample)),flush=True)


if __name__=='__main__':
    try:
        main()
    except Exception:
        sys.exit(1)
