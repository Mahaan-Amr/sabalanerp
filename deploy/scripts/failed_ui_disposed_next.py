"""Read-only review after exact disposition and a second verified restore. No claim or allocation."""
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
IN = ROOT/'ui-9a9bac9b5b2740488a7a0c3dcd03832f/disposed-next-ui-review'
S = ROOT/'ui-64cb7491bd874964ab705bfaed0c321c/synthetic'
UI = S/'generation-transfer-once'
VAULT = S/'vault-review'
CUSTODY = '1e85b0d9c10b3bee2a5d70e9c94b23cd89fc1529ce4ac6bc68b8423cc08e3881'
TRANSFER = 'bc7dfbd11c0d2cc97147ca7f159b6907331ccca1d8e681c0de1babd5025ebb46'
CODEC = 'b6f6cf24713a14b8da60647788495a9efc28c5945c636fc89e1a291b9238d71a'
ARCHIVER = '3b6349c2df18fb69d2b1402c9f7bc654074ab2fb112eba9b095387758d288543'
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
PROBE = 'e26de7a65d6aa87734b25e19636d345edc22b5951227f187eff6173d55050a06'
WINDOWS = '3852bdc4856e9122969a291ab71056d3820e399c0e5911498c20dd1a4de4f2a0'


def disposal(checks, mandate, final, g):
    d = checks['D']
    result = read(d/'result.json',final['result'])
    p = read(d/'permit.json',result['permit'])
    auth = read(d/'authorization.json',result['authorization'])
    inspect = read(d/'inspection.json',result['inspection'])
    intent = read(d/'intent.json',result['intent'])
    require(p['format']=='failed-ui-disposition/v1' and p['action']=='REVIEW_ONLY_FAILED_9A9B')
    require(auth['format']=='failed-ui-dispose/v1' and auth['action']=='DISPOSE_ONLY_FAILED_9A9B')
    require(result['format']=='failed-ui-disposed/v1' and result['preserved']==mandate['archiveReview'])
    require(result['technical']==mandate['readback']==p['technical']==auth['technical'])
    require(result['permit']==auth['permit'] and result['inspection']==auth['inspection']==intent['inspection']
            and intent['authorization']==result['authorization'] and result['custody']==CUSTODY)
    require(result['challenge']==intent['challenge']!=inspect['challenge'] and result['joint']==intent['joint'])
    require(digest(auth['nonce'])!=digest(p['nonce']) and p['reservation']==mandate['reservation']==g['reservation'])
    require(p['uiRelease']==final['previous'] and p['deletionAuthorized'] is inspect['deletionAuthorized'] is False)
    require(p['deadline']<=mandate['deadline'] and p['deadline']<=read(d/'technical.json',p['technical'])['observedAt']+900000)
    require(p['probe']==PROBE and p['operator']==WINDOWS and p['archiveOperator']==ARCHIVER)
    require(p['index']=='2a6674ac0fc4223c017b4a12df2cef96c8090ed7a6e7d1b0dee58bdc06e6142a')
    require(mandate['issuedAt']<=p['issuedAt']<=inspect['at']<=auth['issuedAt']<=intent['at']<=result['at']
            <auth['deadline']<=p['deadline']<=p['issuedAt']+900000)
    require(result['at']<mandate['deadline']<=mandate['issuedAt']+900000)
    yes(p,'permanentHistoryHold','restoreReverified','sourceOnly','independentReview','exclusiveWindow',
        'twoRecoveryPoints','referenceAware','locksVerified','holdsPreserved','escrowPreserved','noActiveOperation')
    yes(auth,'deletionAuthorized','fullReadbackReverified','abaReviewed','permanentHistoryHold','independentReview',
        'sourceOnly','referenceAware','exclusiveWindow','holdsPreserved','escrowPreserved','twoRecoveryPoints',
        'preservationReverified','noActiveOperation')
    for record in (p,auth,inspect,intent,result):
        require(record['releaseAdmission'] is record['releaseGeneration'] is record['engineAuthorized'] is False)
        require(record['generation']==GEN and record['probe']==PROBE and record['identity']==p['identity'])
        if record is not result:
            require(record['operator']==WINDOWS)
        if record is p or record is auth:
            require(record['apiAdmission'] is record['qualified'] is record['seedAuthorized'] is False)
            require(record['custody']==CUSTODY)
        if record is not auth:
            require(record['rawBytes']==11*GIB and record['rawSha256']==p['rawSha256'])
    for row,kind,decision in ((inspect,'inspection','inspect'),(intent,'intent',result['authorization'])):
        require(row['format']=='failed-ui-'+kind+'/v1' and row['permit']==result['permit'])
        observations=['|'.join((step,digest(row['challenge']),result['permit'],decision,
                        digest(p['identity']['sample']) if step in ('before','after') else '13'))
                      for step in ('before','denied','after','final','sealed')]
        require(row['observations']==observations and sha('\n'.join(observations).encode())==row['joint'])
    i = p['identity']
    for k in ('ntfsParent','ntfsFile','ntfsVolume','wslDevice','wslParent','wslFile','mtimeNs','changeTime'):
        require(re.fullmatch('[1-9][0-9]{0,19}',i[k]))
    require(i['ntfsVolume']=='158262914271363137' and i['wslFile']=='1970324838631720'
            and i['ntfsFile']!=i['ntfsParent'] and i['wslFile']!=i['wslParent'])
    proof = checks['read'](checks['IN']/'archive-review.json',mandate['archiveReview'])
    checks['reviewed'](p,proof,mandate,historical=True)
    require(final['technical']!=p['technical'])
    rb = report('second-readback',final['technical'],'failed-ui-readback/v1')
    original = read(d/'technical.json',p['technical'])
    require(result['at']<fresh(rb['observedAt'])<=final['issuedAt'])
    require(rb==dict(original,observedAt=rb['observedAt']))
    post = report('post-disposition',final['evidencePin'],'failed-ui-disposition-review/v1')
    require(rb['observedAt']<=fresh(post['observedAt'])<=final['issuedAt'])
    require(post['generation']==GEN and post['result']==final['result'] and post['technical']==final['technical']
            and post['identity']==i and post['rawSha256']==p['rawSha256'] and post['archiveSha256']==p['archiveSha256'])
    yes(post,'independentReview','originalAbsent','unchangedParent','noOutstandingHold','allHistoryPreserved',
        'twoRecoveryPoints','permanentHold','durableKeyVerified','freshFullReadback','sourceOnly','noOtherChange')
    if rb['basis'] is not None:
        yes(post,'baseRecovered','permanentDualHold','durableBaseKeyVerified')
    require(set(post['evidence'])=={'windows','linux','archive','keys','references','custody'})
    require(len(set(post['evidence'].values()))==6)
    for k,pin in post['evidence'].items():
        raw(IN/('post-'+k+'.json'),pin,32*1024**2)
    return i


def main():
    require(sys.flags.isolated and sys.dont_write_bytecode and sys.platform=='linux'
            and os.getuid()==os.geteuid()==os.getgid()==os.getegid()==0 and len(sys.argv)==3)
    require(Path.cwd()==IN and Path(__file__)==IN/'failed_ui_disposed_next.py' and os.environ.get('WSL_DISTRO_NAME')=='sabalanerp-qa')
    require(sha(Path('/proc/sys/kernel/random/boot_id').read_bytes())=='c89c6f577a9106f0c8eb6abb752de6f5d901c2fa47ddcb9cbefbeb09552feb40')
    require([(Path('/proc/self/ns')/k).stat().st_ino for k in ('mnt','net','pid')]==[4026532848,4026531833,4026532850])
    raw(S/'held_ui_transfer.py',TRANSFER)
    t = runpy.run_path(str(S/'held_ui_transfer.py'))
    module = ROOT/GEN/'failed-disposition/failed_ui_probe.py'
    raw(module,PROBE,256*1024)
    checks = runpy.run_path(str(module))
    for folder in (S,UI,VAULT,ROOT/GEN,IN,checks['D'],checks['IN']):
        t['directory'](folder)
    custody,receiver,holder,guard = checks['escrow'](t)
    release,pin = map(digest,sys.argv[1:])
    require(release!=pin)
    final = report('review-disposition',release,'failed-ui-result-review/v1')
    g = report('next-ui',pin,'failed-ui-disposed-next/v1')
    authorization(final,'ACCEPT_DISPOSED_ARCHIVE_ONLY')
    authorization(g,'REVIEW_NEW_UI_ONLY')
    require(g['previous']==release and g['nonce']!=final['nonce'] and g['issuedAt']>=final['issuedAt'])
    raw(Path(__file__),g['operatorSha256'],256*1024)
    mandate = checks['report']('end-ui',final['previous'],'failed-ui-mandate/v1')
    require(mandate['action']=='END_FAILED_UI_MANDATE_ONLY' and mandate['custody']==CUSTODY
            and mandate['operatorSha256']==PROBE and mandate['generation']==GEN)
    require(mandate['deletionAuthorized'] is mandate['seedAuthorized'] is mandate['releaseGeneration'] is False)
    yes(mandate,'sourceRetained','independentReview','recoverableOffsite','noActiveOperation','exclusiveWindow',
        'twoRecoveryPoints','locksVerified','referenceAware','holdsPreserved')
    for item in (mandate,final,g):
        if item is not mandate:
            require(item['operatorSha256']==g['operatorSha256'])
            yes(item,'sourceDispositionVerified','freshArchiveVerified')
        require(item['generation']==GEN and item['apiAdmission'] is item['qualified'] is item['engineAuthorized'] is item['allocationAuthorized'] is False)
        yes(item,'allHistoryPreserved','failedWitnessPreserved','permanentHold','noUnresolvedClaim')
    require(g['reservation']==digest(mandate['reservation'])==final['reservation']
            and g['reservation'] not in (custody['reservation'],mandate['uiReservation']))
    new = g['newGeneration']
    require(re.fullmatch('ui-[0-9a-f]{32}',new) and new not in (GEN,t['OLD']) and mandate['newGeneration']==final['newGeneration']==new)
    target = Path('/mnt/c/Users/PC/sabalanerp-qa-'+new[3:])
    checks['no_conflict']()
    stop = checks['stopped'](t,mandate)
    checks['preservation'](mandate,stop)
    i = disposal(checks,mandate,final,g)
    root_image = checks['FILE']
    def guard_all():
        guard()
        checks['no_conflict']()
        for path in (ROOT/new,target,ROOT/GEN/'next-ui-once',IN/'hold.json',root_image):
            require(not os.path.lexists(path))
        parent = root_image.parent
        require(parent.resolve(strict=True)==parent and parent.is_dir()
                and (parent.stat().st_dev,parent.stat().st_ino)==(int(i['wslDevice']),int(i['wslParent'])))
        raw(IN/'review-disposition.json',release)
        raw(IN/'next-ui.json',pin)
        raw(checks['D']/'result.json',final['result'])
        fresh(read(IN/'second-readback.json',final['technical'])['observedAt'])
        fresh(g['issuedAt'])
        require(time.time_ns()//1000000<min(g['deadline'],final['deadline']))
    guard_all()
    for key in ('localSix','capacity','recoveryPoints','reservation','isolation'):
        item = report('next-'+key,g['observations'][key],'failed-ui-next-'+key+'/v1')
        require(item['generation']==GEN and item['newGeneration']==new and item['reservation']==g['reservation'])
        require(fresh(item['observedAt'])<=g['issuedAt'])
        yes(item,'independentReview','sufficient','holdsPreserved')
        if key=='localSix':
            yes(item,'sixHealthy','unchanged')
        if key=='capacity':
            yes(item,'bothHosts','postDispositionMeasured','fullNewAllocation','referenceAware')
            require(type(item['cFree']) is int and type(item['dFree']) is int and item['cFree']>=15*GIB and item['dFree']>=4*GIB)
            for role in ('production','qa'):
                gate = item[role]
                source = json.loads(raw(IN/('next-'+role+'.json'),gate['pin'],16*1024**2),object_pairs_hook=unique)
                require(fresh(gate['observedAt'])<=item['observedAt'])
                yes(source,'ok','sufficient')
                require(type(source['availableBytes']) is type(source['requiredBytes']) is int
                        and source['availableBytes']>=source['requiredBytes']>0)
        if key=='recoveryPoints':
            yes(item,'twoVerified','offsite')
        if key=='isolation':
            yes(item,'freshEngineRequired','freshCredentialsRequired','noActiveEngine','externalDeliveryDisabled')
        if key=='reservation':
            require(item['path']==str(target/'data.ext4') and item['bytes']==11*GIB)
            yes(item,'pathUnused','newIdentity','exclusiveWindow')
        require(len({x['sha256'] for x in item['evidence']})==len(item['evidence'])>=(2 if key in ('capacity','recoveryPoints') else 1))
        for ref in item['evidence']:
            require(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9._-]{1,119}',ref['name']))
            raw(IN/ref['name'],ref['sha256'],32*1024**2)
    guard_all()
    print('DISPOSED_NEXT_UI_REVIEW_ONLY',pin,flush=True)


if __name__=='__main__':
    try:
        main()
    except Exception:
        sys.exit('NEXT_UI_REVIEW_REFUSED')
