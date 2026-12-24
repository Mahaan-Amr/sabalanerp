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
WINDOWS = '435f1f84d11c20a130ac7adc556443ac637ddec9fd03cc5885e65e701ee727b9'
ALLOCATOR = 'c3a1c62a35bd86bce236030c2b9604b5b1e8fdde9e7f644bc113cbd7b272b9d2'
PROBE = 'b70cf24c007b23a5c92f8cd8296689aa3036bc0e83fd5a5cf00e5750e0e1edfb'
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
    check(mode in ('permit','start') and Path(__file__) == S/'held_ui_successor_v2.py')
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
    g = obj(IN/(mode+'-v2.json'), pin)
    raw(Path(__file__), g['operatorSha256'])
    check(g['format'] == 'held-ui-successor/v2' and g['operation'] == t['OP'] and g['generation'] == t['OLD'])
    check(g['action'] == ('REVIEW_64CB_V2_JOINT_ONLY' if mode == 'permit' else 'START_ONE_EMPTY_UI_V2'))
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
    corr = library('held_ui_correlation.py',PROBE)
    legacy, win, identity = corr['LEGACY'],corr['WINDOWS'],corr['IDENTITY']
    old = obj(CLAIM/'permit.json',legacy)
    original_grant = obj(IN/'windows-v1.json',win)
    check(old['authorization'] == '9cb87066dff0f17828931a6c87d0d02ca430f71cd4f5e154cc2aed955e6c110f')
    first = obj(IN/'permit.json',old['authorization'])
    check(old['format'] == 'held-ui-disposition-permit/v1' and original_grant['permit'] == legacy)
    check(original_grant['format'] == 'held-ui-windows-reclaim/v1' and original_grant['action'] == 'RECLAIM_ONLY_64CB_SOURCE_ONCE')
    check(old['windows'] == original_grant['operatorSha256'] == 'f8a46818e0fc60ef29ccb07a72e37c414c9d29f8eb98a2833303d7d0ed91f162')
    check(first['custody'] == old['custody'] == original_grant['custody'] == g['custody'] == corr['CUSTODY'])
    check(old['rawSha256'] == original_grant['rawSha256'] == t['RAW'])
    check(old['reservation'] == original_grant['reservation'] == g['reservation'])
    check(g['legacyPermit'] == legacy and g['legacyWindows'] == win and g['identity'] == identity)
    check(g['probe'] == PROBE and g['nonce'] not in (old['nonce'],original_grant['nonce']))
    for k in ('priorRefusedBeforeIntent','jointIdentityRequired','offsiteReverified','noPriorResult'):
        check(g[k] is True)
    check(not os.path.lexists(CLAIM/'start.json'))
    corr['absent'](receipt['id'],completed=mode=='start')
    verification = obj(IN/'recovery-v2.json',g['recoveryReviewSha256'])
    check(verification['format']=='held-ui-recovery-review/v2' and verification['independentReview'] is True)
    check(verification['custody']==g['custody'] and verification['rawSha256']==t['RAW'])
    check(verification['archiveSha256']==receipt['archiveSha256'] and verification['readback']==ready['readback'])
    check(verification['keyPin']==proof(receive['vault']['commit'])['keyPin'])
    for k in ('remoteDigestVerified','dpapiVerified','durableKeyVerified','authenticatedReadbackVerified'):
        check(verification[k] is True)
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
        check(verification['observedAt']==g['readbackVerifiedAt'] and verification['observedAt']>original_grant['issuedAt'])
        source = corr['FILE']
        parent = source.parent.lstat()
        check(stat.S_ISDIR(parent.st_mode) and parent.st_dev == 158 and parent.st_ino == 5910974510957161)
        with source.open('rb',buffering=0) as f:
            corr['verify_open'](f,True)
        t['held'](holder)
        owners()
        corr['absent'](receipt['id'])
        check(0 <= t['now']()-g['readbackVerifiedAt'] < 900000)
        fresh(g)
        result = t['seal']('permit-v2.json', format='held-ui-disposition-permit/v2', authorization=pin,
                           custody=g['custody'], reservation=g['reservation'], readback=ready['readback'],
                           archiveSha256=receipt['archiveSha256'], vaultId=receipt['id'], keyPin=key,
                           rawBytes=t['SIZE'], rawSha256=t['RAW'], detached=t['DETACHED'],
                           nonce=g['nonce'], deadline=g['deadline'], windows=WINDOWS,
                           legacyPermit=legacy,legacyWindows=win,identity=identity,probe=PROBE,
                           recoveryReviewSha256=g['recoveryReviewSha256'])
        print('HELD_UI_PERMIT_V2', result, flush=True)
        return
    permit = obj(CLAIM/'permit-v2.json',g['permit'])
    prior = obj(IN/'permit-v2.json',permit['authorization'])
    reclaim = proof(g['windows'])
    disposition = proof(g['disposition'])
    allocation = proof(g['allocation'])
    reserve = proof(g['reserve'])
    check(permit['format'] == 'held-ui-disposition-permit/v2' and permit['vaultId'] == receipt['id'])
    check(reclaim['format'] == 'held-ui-windows-reclaim/v2' and reclaim['operatorSha256'] == WINDOWS)
    check(reclaim['action'] == 'RECLAIM_64CB_V2_JOINT_ONLY' and reclaim['sourceOnly'] is True)
    check(reserve['format'] == 'held-ui-reservation/v2' and reserve['operatorSha256'] == ALLOCATOR)
    check(reserve['action'] == 'ALLOCATE_ONE_EMPTY_UI_V2' and reserve['priorMandateReleased'] is True)
    check(reserve['vaultId'] == reclaim['vaultId'] == receipt['id'])
    for item in (prior, permit, reclaim, disposition, reserve):
        check(item['custody'] == g['custody'] and item['reservation'] == g['reservation'])
        check(item['releaseGeneration'] is False and item['engineAuthorized'] is False)
    for item in (reclaim, reserve, prior):
        flags(item)
    check(disposition['format'] == 'held-ui-source-reclaimed/v2' and disposition['rawBytes'] == t['SIZE'])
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
    for record in (permit,prior,reclaim,disposition):
        check(record['identity']==identity and record['probe']==PROBE)
        check(record['legacyPermit']==legacy and record['legacyWindows']==win)
    check(permit['windows']==WINDOWS and prior['operatorSha256']==g['operatorSha256'])
    check(reclaim['recoveryReviewSha256']==permit['recoveryReviewSha256']==g['recoveryReviewSha256'])
    check(prior['recoveryReviewSha256']==g['recoveryReviewSha256'])
    challenge=disposition['challenge']
    check(re.fullmatch('[a-f0-9]{64}', challenge))
    joint=sha('\n'.join('|'.join((phase,challenge,g['permit'],
              identity['sample'] if phase in ('before','after') else '13'))
              for phase in ('before','denied','after','final','sealed')).encode())
    check(joint==disposition['joint']==reserve['joint']==g['joint'])
    for record,expected in [(disposition,{'authorization':g['windows']['sha256'],'permit':g['permit'],'rawSha256':t['RAW'],
                              'challenge':challenge,'joint':joint,'probe':PROBE,'legacyPermit':legacy,'legacyWindows':win}),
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
    original = library('held_ui_successor.py', '249bca2b39663eed126974a2fce8365884a9d375a60b47b28de3811cbcb2e324')
    return original['boot'](ui,t,g,pin,lock,guard_lock)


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
