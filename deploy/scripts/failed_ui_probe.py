"""Read-only failed UI archive and handle correlation. No claim, allocation or authorization."""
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
IN = ROOT/'ui-9a9bac9b5b2740488a7a0c3dcd03832f/failed-disposition-review'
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

    guard()
    t['held'](holder,reclaimed=True)
    return custody,receiver,holder,guard


GEN = 'ui-9a9bac9b5b2740488a7a0c3dcd03832f'
START = '481e4dfdd2e8772b8079c7f0ace331286a556fb7ca542cfa1bc4de773eec2857'
DAEMON = '006cb4fc4ee8e4fe86ce36f9f5861847db8780769bbff5bccd6af5230dd010b1'
ENGINE = '7cadb6b8-bed9-4603-9856-17fed9f6b1dc'
OPERATOR = '4c01274898529dc205b9e7e02116ba7bf6fda3ee9cd27cb8a6f031c513e8ac88'
REFREEZER = '980dbc419556ab4ee80ec27cf50934f68ba950ca732afec2348dd44c1108e4a8'
ISSUED_FREEZE = 'bb26cec71bc816990c01078b900262de3c55d1c9d0bc77ffe98139b87dc7e11f'
PRIOR_FREEZE = 'e82ee8981299f56638d39758dc6c82b97cc83b97100ff9b3c9af09880b8efdec'
FREEZER = '5ecf8d7dfd12d55c06e5a7d3ecf50ca83a2a5e5787564e69fc263d24d27aac29'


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


def validate_closure(root, shutdown, original, freeze_pin, freeze):
    folder = root/'failed-closure-once'
    require(not os.path.lexists(folder/'hold.json'))
    receipt = read(folder/'detachment.json',shutdown['detachmentSha256'])
    require(receipt['custodyReleased'] is False and receipt['releaseAdmission'] is False
            and receipt['independentReview'] is False and receipt['observedAt'] <= shutdown['observedAt'])
    yes(receipt,'unmounted','detached')
    for key in ('generation','engineId','startup','daemon','engineExit','source','sourceInode','device',
                'rawBytes','rawSha256','mountGraphSha256','postgresStopSha256','closureSha256','recoveryPointsSha256'):
        require(receipt[key] == shutdown[key])
    pg = read(folder/'postgresStop.json',receipt['postgresStopSha256'])
    require(pg['postgresClean'] is True and pg['exitCode']==0 and pg['engineId']==ENGINE)
    # Original UI files remain under custody outside the detached image.
    require(root==ROOT/GEN and pg['generation']==GEN and pg['releaseAdmission'] is False)
    reports = root/'synthetic/reports'
    complete = '082bdd44dca914ba54f5105a84b324f7c20312aaa503785afcb5c7086fa1e188'
    terminal = 'e6dbc8f75a97660f959c0693cf0f564be24ccce111a4af9efc8c3e13e4ce542a'
    folder_seals = reports/'synthetic-handoff'
    handoff = read(folder_seals/'complete.json',complete)
    require(handoff['releaseAdmission'] is False and len(handoff['stages'])==3)
    for name,stage in zip(('current','accounting','reader'),handoff['stages']):
        file = folder_seals/(name+'-seal.json')
        require(stage['seal']['file']==str(file))
        seal = read(file,stage['seal']['sha256'])
        require(seal['phase']=='SYNTHETIC_MIGRATIONS_VERIFIED' and seal['stage']==name
                and seal['releaseAdmission'] is False and seal['prefixPin']==handoff['prefixPin'])
    operation = 'deploy-20261224T173658Z-a42f4088d1fc5cd9-release'
    result = read(reports/(operation+'-terminal-readback.json'),terminal)
    require(result['phase']=='SYNTHETIC_RUNTIME_VERIFIED' and result['operation']==operation
            and result['readback'] is True and result['adoption'] is False and result['releaseAdmission'] is False
            and result['receipt']['history']==digest(result['history']))
    require(pg['syntheticLineage']==dict(complete=complete,terminal=terminal,history=result['history']))
    closure = report('closure',receipt['closureSha256'],'failed-ui-closure/v1')
    require(closure['freeze']==freeze_pin and closure['generation']==GEN and closure['engineId']==ENGINE
            and closure['operationsSha256']==pg['operationsSha256'] and closure['ledgerSha256']==pg['ledgerSha256'])
    yes(closure,'failedWitnessPreserved','blueHeadVerified','rollbackVerified','journalClosed','noActiveOperation',
        'noActiveLease','noUnresolvedClaim','noOutstandingHold','fd9Closed','holdsPreserved','rollbackHealthy')
    for key in ('publications','returnSha256','supportUntil','uiPlanSha256','manifestSha256'):
        require(closure[key]==shutdown[key])
    graph = report('mountGraph',receipt['mountGraphSha256'],'failed-ui-mountGraph/v1')
    stopped = read(folder/'stopped.json',graph['stopped'])
    yes(stopped,'launcherExited','engineStopped')
    require(graph['rows']==stopped['rows'] and stopped['engineExit']==receipt['engineExit']
            and stopped['postgresStopSha256']==receipt['postgresStopSha256'])
    review = root/'failed-closure-review'
    operator = '3127a5706309a7fc52bb6f9e5f326254853d5804a088a99e023968add4ab70d2'
    raw(review/'failed_ui_closure.py',operator)
    keeper = read(folder/'ready.json',receipt['keeper'])
    require(keeper['launcher']==144156 and keeper['custody']==CUSTODY and keeper['mount']=='mnt:[4026532939]'
            and keeper['net']=='net:[4026532866]' and not Path('/proc',str(keeper['pid'])).exists())
    before = read(review/'postgres.json',keeper['postgres'])
    edges = before['edgeBinds']
    require(before['generation']==GEN and before['engineId']==ENGINE and before['independentReview'] is True
            and before['releaseAdmission'] is False and before['format']=='failed-ui-postgres/v1')
    require(edges==keeper['edgeBinds']==stopped['edgeBinds']==graph['edgeBinds'])
    commits = {'/opt/sabalan-edge-5dfbcca6':'5dfbcca6f4f889fce8680fad233f4130ef35ca01',
               '/opt/sabalan-edge-a4a703b8':'a4a703b86d0309210324fac9aab34619fc1ab039'}
    require(edges.keys()==commits.keys() and len({r['id'] for r in edges.values()})==2)
    for path,spec in edges.items():
        key = str(spec['id'])
        require(type(spec['id']) is int and spec['commit']==commits[path] and spec['device'] in ('7:2','8:112')
                and digest(before['rows'][key])==graph['rows'][key]
                and graph['order'].count(spec['id'])==int(spec['device']=='7:2'))
    previous_time = 0
    for stage, record, previous in (('keeper',keeper,None),('shutdown',pg,receipt['keeper']),
                                    ('engine',stopped,receipt['postgresStopSha256']),('detach',receipt,graph['stopped'])):
        permit = read(review/(stage+'.json'),record['authorization'])
        require(record['generation']==GEN and record['engineId']==ENGINE and record['releaseAdmission'] is False
                and record['startup']==START and record['daemon']==DAEMON and record['custodyReleased'] is False)
        require(permit['format']=='failed-ui-decision/v1' and permit['action']==stage and permit['previous']==previous
                and permit['operatorSha256']==operator and permit['closure']==receipt['closureSha256']
                and permit['releaseAdmission'] is permit['releaseGeneration'] is permit['replay'] is False
                and permit['custody']==CUSTODY and permit['generation']==GEN and permit['engineId']==ENGINE
                and previous_time<=permit['issuedAt']<=record['observedAt'])
        yes(permit,'independentReview','exclusiveWindow','holdsPreserved','referenceAware','twoRecoveryPoints')
        if stage in ('keeper','shutdown','engine'):
            require(permit['postgres']==keeper['postgres'])
        previous_time = record['observedAt']
    require(permit['mountGraph']==receipt['mountGraphSha256'] and permit['recoveryPoints']==receipt['recoveryPointsSha256']
            and permit['engineExit']==receipt['engineExit'] and permit['postgresStop']==receipt['postgresStopSha256'])
    keeper_permit = read(review/'keeper.json',keeper['authorization'])
    require(keeper_permit['retirementVerified'] is True and keeper_permit['retirement']==keeper['retirement'])
    transport = runpy.run_path(str(review/'failed_ui_closure.py'))
    transport['incident'](closure)
    require(raw(review/'closure.json',receipt['closureSha256'])==raw(IN/'closure.json',receipt['closureSha256']))
    require(raw(review/'mountGraph.json',receipt['mountGraphSha256'])==raw(IN/'mountGraph.json',receipt['mountGraphSha256']))
    raw(IN/'recoveryPoints.json',receipt['recoveryPointsSha256'])
    require(read(review/'detach-recoveryPoints.json',receipt['recoveryPointsSha256'])['twoVerified'] is True)
    transport['after_support'](shutdown['observedAt'])
    for stage in ('transport','keeper','shutdown','engine','detach'):
        decision = read(review/(stage+'.json'),sha((review/(stage+'.json')).read_bytes()))
        transport['after_support'](decision['issuedAt'])
        require(decision['qualified'] is decision['apiAdmission'] is False)
        yes(decision,'historyPreserved','supportExpiredVerified')
    historic = transport['transport_record'](keeper['retirement'],freeze,receipt['closureSha256'])
    require(read(root/'failed-transport-once/retired.json',keeper['retirement'])['observedAt']<=keeper_permit['issuedAt'])
    views = transport['transport_rows'](freeze,historic)
    require(keeper['checkpointViews']==[line for line in historic if line.split()[0]=='1266'])
    for snapshot in (before,graph):
        require(snapshot['rows']['1266']==views['1266'] and not (set(views)-{'1266'}) & snapshot['rows'].keys())
    order = graph['order']
    require(not set(map(int,views)) & set(order))
    files = [('private-',n) for n in order if str(n) in graph['private']] + [('unmounted-',n) for n in order]
    require(order and len(files)==len(receipt['history']))
    for (prefix,n), pin in zip(files, receipt['history']):
        require(type(n) is int and n>0)
        row = read(folder/(prefix+str(n)+'.json'),pin)
        require(row['mountId']==n and row['generation']==GEN and row['engineId']==ENGINE
                and row['line']==graph['private'].get(str(n),graph['rows'][str(n)]))
    require(original['newInode']==1970324838631720 and shutdown['device']=='/dev/loop2')


root_image = Path('/mnt/c/Users/PC/sabalanerp-qa-'+GEN[3:]+'/data.ext4')


def stopped(t,mandate):
    gen = mandate['generation']
    require(re.fullmatch('ui-[0-9a-f]{32}',gen) and gen != t['OLD'])
    root = ROOT/gen
    start = t['obj'](UI/'start.json',mandate['startup'])
    original = t['obj'](VAULT/'start-v2.json',start['authorization'])
    freeze = renewed(t,mandate['freeze'])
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
    require(gen == 'ui-'+Path(image).parent.name[-32:] and original['newInode']==1970324838631720)
    require(all(p.read_text().strip() != image for p in Path('/sys/class/block').glob('loop*/loop/backing_file')))
    for p in Path('/proc').glob('[0-9]*'):
        try:
            require(os.readlink(p/'ns/mnt') != daemon['mount'])
            require(all(not row.split()[4].startswith(str(root)+'/filesystem') for row in (p/'mountinfo').read_text().splitlines()))
        except (FileNotFoundError,ProcessLookupError):
            require(not p.exists())
    require(Path(image)==root_image and original['newInode']==1970324838631720)
    shutdown = report('ui-stop',mandate['shutdown'],'failed-ui-stop/v1')
    validate_closure(root,shutdown,original,mandate['freeze'],freeze)
    require(shutdown['generation']==gen and shutdown['engineId']==ENGINE and shutdown['daemon']==DAEMON
            and shutdown['startup']==START and shutdown['engineExit']==mandate['engineExit']
            and shutdown['mount']==start['mount'] and shutdown['source']==image and shutdown['sourceInode']==original['newInode']
            and shutdown['generationFd']==5 and shutdown['device']==daemon['device'] and shutdown['rawBytes']==11*GIB
            and shutdown['launcherPid']==start['pid'] and shutdown['launcherBirth']==start['birth']
            and shutdown['daemonPid']==daemon['pid'] and shutdown['daemonBirth']==daemon['birth'])
    yes(shutdown,'independentReview','postgresClean','engineStopped','cleanShutdown','unmounted','detached',
        'noActiveOperation','noUnresolvedClaim','noOutstandingHold','noActiveLease','journalClosed','fd9Closed',
        'holdsPreserved','failedWitnessPreserved','blueHeadVerified','retentionExpired','allHistoryPreserved')
    require(shutdown['qualified'] is shutdown['apiAdmission'] is False
            and shutdown['outcome']=='FAILED_UI_RETURNED_BLUE' and digest(shutdown['rawSha256'])!=t['RAW'])
    return shutdown


def preservation(mandate,stop):
    review = report('measure-review',mandate['review'],'failed-ui-measure-review/v1')
    m = report('measure',mandate['measurement'],'failed-ui-measure/v1')
    admission = report('admission',mandate['admission'],'failed-ui-admission/v1')
    commit = report('commit',mandate['commit'],'failed-ui-commit/v1')
    check = report('readback',mandate['readback'],'failed-ui-readback/v1')
    inventory = report('inventory',m['externalRecordsSha256'],'failed-ui-records/v1')
    proof = report('archive-review',mandate['archiveReview'],'failed-ui-archive-review/v1')
    require(review['observedAt']==m['reviewedAt'] and m['review']==admission['review']==mandate['review'])
    require(stop['observedAt']<=review['observedAt']<=admission['observedAt']<=commit['observedAt']
            <=check['observedAt']<=proof['observedAt']<=mandate['issuedAt'])
    yes(review,'failedWitnessPreserved','blueHeadVerified','completeInventory')
    for item in (review,admission):
        require(item['operatorSha256']==ARCHIVER)
        yes(item,'independentReview','originalStillDetached','noActiveOperation','referenceAware',
            'exclusiveWindow','holdsPreserved')
        require(item['qualified'] is item['apiAdmission'] is False)
    for item in (review,m,admission,check,proof):
        require(item['shutdown']==mandate['shutdown'] and item['generation']==GEN
                and item['externalRecordsSha256']==m['externalRecordsSha256'])
    for item in (review,m,check,proof):
        require(item['rawSha256']==stop['rawSha256'] and item['rawBytes']==11*GIB)
    require(re.fullmatch('[a-f0-9]{32}',m['id']) and m['id']==check['id']==admission['id']==proof['id'])
    require(admission['measurement']==check['measurement']==mandate['measurement'])
    require(check['admission']==mandate['admission'] and check['commit']==mandate['commit'])
    require(commit['externalRecordsSha256']==m['externalRecordsSha256'] and check['custodyReleased'] is False)
    require(check['readbackSha256']==stop['rawSha256'] and check['bundleSha256']==digest(m['bundleSha256']))
    require(m['basis']==check['basis']==review['basis'] and m['codec']==check['codec']==CODEC)
    yes(check,'authenticatedReadback','externalRecordsVerified')
    yes(proof,'independentReview','durableKeyVerified','independentRecovery','offsite','restoreVerified',
        'completeGeneration','externalRecordsPreserved','holdsPreserved','originalStillDetached',
        'sourceCompared','allHistoryPreserved','archiveImmutable','twoRecoveryPoints')
    require(proof['operatorSha256']==ARCHIVER and proof['readback']==mandate['readback'])
    require(proof['wrappedKeyPin']==digest(commit['keyPin'])==check['wrappedKeyPin'])
    require(proof['archiveSha256']==check['archiveSha256']==digest(commit['remote']['sha256']))
    require(commit['remote']['releaseAdmission'] is False and 0<m['bytes']==check['bytes']<=12*GIB and m['bytes']%(4*1024**2)==0)
    require(commit['remote']['request']==dict(id=m['id'],bytes=m['bytes'],measurement=mandate['measurement'],
            shutdown=mandate['shutdown'],admission=mandate['admission'],production=admission['production']['requiredBytes'],
            qa=max(1100000000,admission['qa']['requiredBytes']),observedAt=admission['observedAt']))
    if m['basis'] is not None:
        for record in (proof,review,admission):
            yes(record,'dependencyAuthorized','permanentDualHold','durableBaseKeyVerified')
            require(record['retentionSha256']==digest(m['basis']['retentionSha256']))
        raw(IN/'base-retention.json',proof['retentionSha256'])
        require(m['basis']['id']!=m['id'])
        yes(proof,'baseReadbackVerified')
    yes(inventory,'completeInventory','independentReview','holdsPreserved')
    require(inventory['generation']==GEN and len(inventory['records'])<=256)
    require(len(raw(IN/'inventory.json',m['externalRecordsSha256']))==m['inventoryBytes'])
    entries = {}
    total = m['inventoryBytes']
    for row in inventory['records']:
        name = row['name']
        require(re.fullmatch('[A-Za-z0-9][A-Za-z0-9_.-]{0,119}[A-Za-z0-9]',name) and name.lower()!='inventory.json')
        require(name.lower() not in entries and 0<row['bytes']<=32*1024**2)
        entries[name.lower()] = digest(row['sha256'])
        total += row['bytes']
    require(total==m['bundleBytes']<=256*1024**2)
    require(entries['ui-stop.json']==mandate['shutdown'] and entries['record-ui-two-return.json']==stop['returnSha256'])
    require(entries['green-manifest.json']==GREEN and entries['failure-plan.json']==stop['uiPlanSha256'])
    for i,pin in enumerate(stop['publications'],1):
        require(entries[f'published-{i:08}.json']==pin)
    require(entries['synthetic-complete.json']=='082bdd44dca914ba54f5105a84b324f7c20312aaa503785afcb5c7086fa1e188'
            and entries['runtime-terminal.json']=='e6dbc8f75a97660f959c0693cf0f564be24ccce111a4af9efc8c3e13e4ce542a')
    for name in ('closure','mountGraph','detachment','postgresStop','recoveryPoints'):
        require(entries[name.lower()+'.json']==stop[name+'Sha256'])
    for name in ('startup','daemon','engineExit'):
        require(entries[name.lower()+'.json']==stop[name])
    # Original transport, closure, permits and observations remain outside the detached image.
    for directory in ('failed-transport-once','failed-closure-once','failed-closure-review'):
        for file in (ROOT/GEN/directory).iterdir():
            st = file.lstat()
            require(file.resolve()==file and stat.S_ISREG(st.st_mode) and st.st_uid==0
                    and st.st_nlink==1 and 0<st.st_size<=32*1024**2)
            require(sha(file.read_bytes()) in entries.values())
    require(set(proof['evidence'])=={'keys','restore','offsite','source','inventory'})
    for k,pin in proof['evidence'].items():
        raw(IN/('archive-'+k+'.json'),pin,32*1024**2)


FILE = root_image
D = ROOT/GEN/'failed-disposition'
BASE = ROOT/GEN
CLAIM = ROOT/'api-admission/start-once'


def no_conflict():
    for name in ('reserve','allocation','start','confirm'):
        require(not os.path.lexists(ROOT/'api-admission/review'/(name+'.json')))
    for path in (CLAIM, IN/'reserve.json', IN/'allocation.json', IN/'start.json', IN/'confirm.json',
                 UI/'hold.json', ROOT/GEN/'failed-closure-once/hold.json', ROOT/GEN/'failed-transport-once/hold.json',
                 ROOT/GEN/'next-ui-once',ROOT/GEN/'transport-once',ROOT/GEN/'closure-once',
                 ROOT/'api-admission/disposition-9a9b',IN/'hold.json', D/'hold.json'):
        require(not os.path.lexists(path))
    require(not any(p.read_text().strip()==str(FILE) for p in Path('/sys/class/block').glob('loop*/loop/backing_file')))
    for p in Path('/proc').glob('[0-9]*'):
        try:
            name = (p/'comm').read_text().strip()
            require(name not in ('dockerd','containerd') and not name.startswith('containerd-shim'))
            require(not any(row.split()[2]=='7:2' for row in (p/'mountinfo').read_text().splitlines()))
            require(not any(line.split()[4]=='1970324838631720' or str(FILE) in line
                            for line in (p/'maps').read_text().splitlines()))
            for fd in (p/'fd').iterdir():
                try:
                    link = os.readlink(fd)
                    st = fd.stat()
                    require(st.st_ino!=1970324838631720 and st.st_dev!=os.makedev(7,2)
                            and not (stat.S_ISBLK(st.st_mode) and st.st_rdev==os.makedev(7,2)))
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


def reviewed(p, proof, mandate, historical=False):
    def recent(at):
        require(type(at) is int and at <= p['issuedAt'] < at+900000)
        return at if historical else fresh(at)
    stop = read(IN/'ui-stop.json',mandate['shutdown'])
    recovery = read(IN/'recoveryPoints.json',stop['recoveryPointsSha256'])
    require(recovery['generation']==GEN and recovery['releaseAdmission'] is False)
    yes(recovery,'independentReview','twoVerified','offsite','holdsPreserved')
    require(len({x['sha256'] for x in recovery['evidence']})>=2)
    for x in recovery['evidence']:
        require(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9._-]{1,119}',x['name']))
        raw(ROOT/GEN/'failed-closure-review'/x['name'],x['sha256'],32*1024**2)
    require(proof['rawSha256']==p['rawSha256'] and p['archiveSha256']==proof['archiveSha256']
            and p['shutdown']==mandate['shutdown'] and p['externalRecordsSha256']==proof['externalRecordsSha256'])
    rb = read(D/'technical.json',p['technical'])
    require(rb['format']=='failed-ui-readback/v1' and rb['id']==p['vaultId'] and rb['generation']==GEN
            and rb['releaseAdmission'] is rb['custodyReleased'] is False
            and rb['readbackSha256']==p['rawSha256'] and rb['rawBytes']==11*GIB
            and rb['codec']=='b6f6cf24713a14b8da60647788495a9efc28c5945c636fc89e1a291b9238d71a')
    yes(rb,'authenticatedReadback','externalRecordsVerified')
    for key in ('shutdown','rawSha256','archiveSha256','externalRecordsSha256','bundleSha256',
                'wrappedKeyPin','commit','measurement','admission'):
        require(rb[key]==digest(p[key]))
    archive = read(IN/'commit.json',mandate['commit'])
    restore = read(IN/'archive-review.json',mandate['archiveReview'])
    require(p['technical']==mandate['readback'] and p['preservationSha256']==mandate['archiveReview'])
    require(stop['observedAt']<=recent(rb['observedAt'])<=restore['observedAt']
            and archive['observedAt']<=restore['observedAt'])
    keys = read(D/'durable.json',p['durable'])
    require(keys['format']=='failed-ui-durable-custody/v1' and keys['generation']==GEN
            and keys['technical']==p['technical'] and keys['archiveRecord']==mandate['commit']
            and keys['readback']==mandate['readback'] and keys['releaseAdmission'] is False
            and keys['archiveSha256']==p['archiveSha256'] and keys['wrappedKeyPin']==p['wrappedKeyPin']
            and keys['basis']==rb['basis'] and keys['shutdown']==mandate['shutdown']
            and restore['observedAt']<=recent(keys['observedAt'])<=p['issuedAt'])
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
    require(refs['format']=='failed-ui-disposition-references/v1' and refs['generation']==GEN
            and refs['releaseAdmission'] is False and refs['durable']==p['durable']
            and refs['preservationSha256']==p['preservationSha256'] and refs['uiRelease']==p['uiRelease']
            and refs['recoveryPointsSha256']==stop['recoveryPointsSha256']
            and max(proof['observedAt'],keys['observedAt'])<=recent(refs['observedAt'])<=p['issuedAt'])
    yes(refs,'independentReview','bothHosts','preserveLocalSix','twoRecoveryPoints','holdsPreserved',
        'noDiskReferences','noConcurrentAllocation','sourceOnly','allVaultSourcesHeld','noOutstandingHold',
        'capacityRequiresDisposition','noOperation','locksVerified','escrowVerified')
    yes(refs,'permanentHistoryHold','verifiedArchiveOnly','noPendingWork')
    require(8*GIB<=refs['cFree']<15*GIB and refs['dFree']>=4*GIB)
    require(len({refs[k]['pin'] for k in ('production','qa')})==2)
    for role in ('production','qa'):
        gate = refs[role]
        source = json.loads(raw(D/(role+'.json'),gate['pin'],16*1024**2),object_pairs_hook=unique)
        require(recent(gate['observedAt'])<=refs['observedAt'])
        yes(source,'ok','sufficient')
        require(type(source['availableBytes']) is type(source['requiredBytes']) is int
                and source['availableBytes']>=source['requiredBytes']>0)
    evidence(refs, 4)


def main():
    require(Path(__file__)==D/'failed_ui_probe.py')
    require(len(sys.argv)==5 and sys.flags.isolated and sys.dont_write_bytecode and sys.platform=='linux'
            and os.uname().machine=='x86_64' and os.getuid()==os.geteuid()==os.getgid()==os.getegid()==0)
    require(Path.cwd()==D and os.environ.get('WSL_DISTRO_NAME')=='sabalanerp-qa'
            and sha(Path('/proc/sys/kernel/random/boot_id').read_bytes()) ==
            'c89c6f577a9106f0c8eb6abb752de6f5d901c2fa47ddcb9cbefbeb09552feb40'
            and Path('/proc/self/ns/pid').stat().st_ino==4026532850)
    require([(Path('/proc/self/ns')/k).stat().st_ino for k in ('mnt','net')]==[4026532848,4026531833])
    phase, challenge, pin, decision = sys.argv[1:]
    require(not any(os.path.lexists(D/name) for name in ('result.json','intent.json')))
    require(phase in ('before','denied','after','final','sealed'))
    digest(challenge)
    for folder in (ROOT,BASE,IN,S,UI,VAULT,D):
        st = folder.lstat()
        require(folder.resolve()==folder and stat.S_ISDIR(st.st_mode) and st.st_uid==0
                and st.st_dev==os.makedev(8,112) and not st.st_mode & 0o022)
        if folder!=ROOT:
            require(stat.S_IMODE(st.st_mode)==0o700)
    no_conflict()
    raw(S/'held_ui_transfer.py',TRANSFER)
    p = read(D/'permit.json',pin)
    raw(D/'failed_ui_probe.py',p['probe'])
    require(p['format']=='failed-ui-disposition/v1' and p['action']=='REVIEW_ONLY_FAILED_9A9B'
            and p['generation']==GEN and p['custody']==CUSTODY and p['rawBytes']==11*GIB
            and p['releaseAdmission'] is p['engineAuthorized'] is p['releaseGeneration'] is p['seedAuthorized'] is False
            and type(p['deadline']) is int and time.time_ns()//1000000<p['deadline']<=fresh(p['issuedAt'])+900000)
    yes(p,'independentReview','sourceOnly','exclusiveWindow','twoRecoveryPoints',
        'referenceAware','locksVerified','holdsPreserved','escrowPreserved','noActiveOperation')
    require(digest(p['operator'])!=p['probe'] and p['generation']==GEN)
    require(p['deadline']<=read(IN/'end-ui.json',p['uiRelease'])['deadline'])
    require(p['deletionAuthorized'] is p['apiAdmission'] is p['qualified'] is False)
    yes(p,'permanentHistoryHold','restoreReverified','sourceOnly')
    require(p['archiveOperator']==ARCHIVER and p['index']=='2a6674ac0fc4223c017b4a12df2cef96c8090ed7a6e7d1b0dee58bdc06e6142a')
    digest(p['nonce'])
    if decision!='inspect':
        auth = read(D/'authorization.json',decision)
        require(auth['format']=='failed-ui-dispose/v1' and auth['action']=='DISPOSE_ONLY_FAILED_9A9B'
                and auth['permit']==pin and auth['generation']==GEN and auth['custody']==CUSTODY
                and auth['nonce']!=p['nonce'] and auth['identity']==p['identity']
                and auth['probe']==p['probe'] and auth['operator']==p['operator']
                and auth['releaseAdmission'] is auth['releaseGeneration'] is auth['engineAuthorized'] is auth['seedAuthorized'] is False)
        yes(auth,'deletionAuthorized','independentReview','sourceOnly','referenceAware','exclusiveWindow',
            'holdsPreserved','escrowPreserved','twoRecoveryPoints','preservationReverified','noActiveOperation')
        digest(auth['nonce'])
        require(auth['qualified'] is auth['apiAdmission'] is False and auth['technical']==p['technical'])
        yes(auth,'permanentHistoryHold','fullReadbackReverified','abaReviewed')
        check = read(D/'inspection.json',auth['inspection'])
        require(check['format']=='failed-ui-inspection/v1' and check['permit']==pin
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
    custody,receiver,holder,guard = escrow(t)
    mandate = report('end-ui',p['uiRelease'],'failed-ui-mandate/v1')
    authorization(mandate,'END_FAILED_UI_MANDATE_ONLY')
    require(mandate['engineAuthorized'] is mandate['apiAdmission'] is mandate['qualified'] is mandate['allocationAuthorized'] is False)
    require(mandate['operatorSha256']==p['probe'] and mandate['generation']==GEN and mandate['issuedAt']<=p['issuedAt'])
    yes(mandate,'allHistoryPreserved','failedWitnessPreserved','sourceRetained','permanentHold','noUnresolvedClaim')
    require(digest(p['reservation'])==mandate['reservation']!=custody['reservation'] and mandate['nonce']!=p['nonce'])
    require(re.fullmatch('ui-[0-9a-f]{32}',mandate['newGeneration']) and mandate['newGeneration'] not in (GEN,t['OLD']))
    require(not os.path.lexists(ROOT/mandate['newGeneration']) and not os.path.lexists(
        Path('/mnt/c/Users/PC/sabalanerp-qa-'+mandate['newGeneration'][3:])))
    stop = stopped(t,mandate)
    preservation(mandate,stop)
    proof = read(IN/'archive-review.json',mandate['archiveReview'])
    reviewed(p,proof,mandate)
    require(p['deadline']<=read(D/'technical.json',p['technical'])['observedAt']+900000)
    i = p['identity']
    for k in ('ntfsParent','ntfsFile','ntfsVolume','wslDevice','wslParent','wslFile','mtimeNs'):
        require(re.fullmatch('[1-9][0-9]{0,19}',i[k]))
    require(re.fullmatch('[1-9][0-9]{0,18}',i['changeTime']) and int(i['changeTime'])<2**63)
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
    authorization(mandate,'END_FAILED_UI_MANDATE_ONLY')
    require(time.time_ns()//1000000<p['deadline'])
    if decision!='inspect':
        require(time.time_ns()//1000000<auth['deadline'])
    print('|'.join((phase,challenge,pin,decision,'13' if denied else sample)),flush=True)


if __name__=='__main__':
    try:
        main()
    except Exception:
        sys.exit(1)
