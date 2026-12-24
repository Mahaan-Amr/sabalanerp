"""Admission of one empty API Engine from the accepted escrow. No UI actions."""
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
BASE = ROOT/'api-admission'
IN = BASE/'review'
CLAIM = BASE/'start-once'
S = ROOT/'ui-64cb7491bd874964ab705bfaed0c321c/synthetic'
UI = S/'generation-transfer-once'
VAULT = S/'vault-review'
CUSTODY = '1e85b0d9c10b3bee2a5d70e9c94b23cd89fc1529ce4ac6bc68b8423cc08e3881'
TRANSFER = 'bc7dfbd11c0d2cc97147ca7f159b6907331ccca1d8e681c0de1babd5025ebb46'
SUPERVISOR = '9b3b791fa5e539b4d7a1fa567512a4ca3cc1e6163e212aa0a88da41d8b3b2ec8'
API = 'af5aee61963bf7a105faeb5636a31a03e2dd0e5d602bab521ad76a03d326abba'
ALLOCATOR = '4275859e7b392460f10b56c76a72faa4245594117f1d11958b4b15bef7ab443b'
WINDOWS = 'e222ab43b9d9dbb73fa19b6e9c53555326f1f019bc00889d144b281b0c8697ef'
VERIFY = '79e319252572811089119e82c3c1203c5b9e81c6c515ce062c41ae202ac1d1d0'
ANCHOR = ROOT/'blue-green-f0957f63-qenencyd/mount-f0779377/synthetic/bootstrap-target.json'
ANCHOR_PIN = '7d8f5137335672b090b113780d5642345e5e81bcc282820e55558d1bd6da0207'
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


def transport_rows(freeze, lines):
    plan = json.loads(raw(ROOT/GEN/'synthetic/bootstrap-target.json',freeze['planSha256'],16*1024**2),
                      object_pairs_hook=unique)
    require(plan['engineId']==ENGINE and plan['backupHost']!=plan['productionBackupHost'])
    source = 'sabalan-qa-backup@'+plan['backupHost']+':/checkpoints'
    require(re.fullmatch(r'sabalan-qa-backup@[A-Za-z0-9.-]+:/checkpoints', source))
    writer = str(freeze['remoteMountId'])
    devices = {'1266':'0:177','1388':'0:200','1454':'0:200',writer:'0:'+str(freeze['remoteDevice'])}
    require(len(lines)==len(devices)==4 and {s.split()[0] for s in lines}==devices.keys())
    for line in lines:
        row = line.split()
        require(row[2]==devices[row[0]] and row[-3:-1]==['fuse.sshfs',source])
        options = set(row[5].split(','))
        if row[0]==writer:
            require(row[3]=='/' and row[4]==str(REMOTE) and 'ro' not in options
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


def validate_closure(root, shutdown, original, freeze_pin, freeze):
    folder = root/'closure-once'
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
    closure = report('closure',receipt['closureSha256'],'successor-closure/v1')
    require(closure['freeze']==freeze_pin and closure['generation']==GEN and closure['engineId']==ENGINE
            and closure['operationsSha256']==pg['operationsSha256'] and closure['ledgerSha256']==pg['ledgerSha256'])
    yes(closure,'bootstrapVerified','promotionVerified','rollbackVerified','journalClosed','noActiveOperation',
        'noActiveLease','noUnresolvedClaim','noOutstandingHold','fd9Closed','holdsPreserved','rollbackHealthy')
    for key in ('bootstrapSha256','promoteSha256','uiPlanSha256','manifestSha256'):
        require(closure[key]==shutdown[key])
    graph = report('mountGraph',receipt['mountGraphSha256'],'successor-mountGraph/v1')
    stopped = read(folder/'stopped.json',graph['stopped'])
    yes(stopped,'launcherExited','engineStopped')
    require(graph['rows']==stopped['rows'] and stopped['engineExit']==receipt['engineExit']
            and stopped['postgresStopSha256']==receipt['postgresStopSha256'])
    review = root/'closure-review'
    operator = '7a68d1188defde1a795fdf7939e8a4af747544aecd4623777cb056eb8a1d28a6'
    raw(review/'successful_ui_closure.py',operator)
    keeper = read(folder/'ready.json',receipt['keeper'])
    require(keeper['launcher']==144156 and keeper['custody']==CUSTODY and keeper['mount']=='mnt:[4026532939]'
            and keeper['net']=='net:[4026532866]' and not Path('/proc',str(keeper['pid'])).exists())
    before = read(review/'postgres.json',keeper['postgres'])
    edges = before['edgeBinds']
    require(before['generation']==GEN and before['engineId']==ENGINE and before['independentReview'] is True
            and before['releaseAdmission'] is False and before['format']=='successor-postgres/v1')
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
        require(permit['format']=='successful-ui-closure/v1' and permit['action']==stage and permit['previous']==previous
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
    views = transport_rows(freeze,keeper['checkpointViews'])
    require(all(graph['rows'][k]==v for k,v in views.items()))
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


def stopped(t,g,mandate,api):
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
    require(gen == 'ui-'+Path(image).parent.name[-32:] and original['newInode'] != g['newInode'])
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
    validate_closure(root,shutdown,original,mandate['freeze'],freeze)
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


def validate(g, mandate, allocation, release_pin, t, api):
    authorization(mandate,'RELEASE_SUCCESSFUL_UI_MANDATE_ONLY')
    authorization(g,'START_ONE_EMPTY_API')
    require(mandate['engineAuthorized'] is False and mandate['uiMandateReleased'] is True
            and g['engineAuthorized'] is True and g['emptyOnly'] is True and g['uiRelease'] == release_pin)
    digest(mandate['externalRecordsSha256'])
    raw(Path(__file__),g['operatorSha256'])
    require(g['anchorPlanSha256'] == ANCHOR_PIN and g['allocatorSha256'] == ALLOCATOR)
    require(g['greenManifest'] == GREEN and g['blue'] == t['BLUE'] and g['controlCommit'] == t['CONTROL']
            and g['controlPayload'] == t['PAYLOAD'] and set(g['images']) == {'backend','frontend'})
    require(g['priorGeneration'] == mandate['generation'])
    reservation = digest(g['reservation'])
    require(mandate['uiReservation'] == t['obj'](UI/'custody.json',CUSTODY)['reservation'])
    handoff, proof, start = stopped(t,g,mandate,api)
    reserve = report('reserve',g['reserve'],'held-api-reservation/v1')
    authorization(reserve,'ALLOCATE_ONE_EMPTY_API')
    require(reserve['engineAuthorized'] is False and reserve['reservation'] == reservation
            and reserve['uiRelease'] == release_pin and reserve['allocatorSha256'] == ALLOCATOR
            and reserve['preservationSha256'] == g['preservationSha256'] and reserve['evidence'] == g['evidence'])
    require(len({reservation,mandate['uiReservation'],mandate['nonce'],reserve['nonce'],g['nonce']}) == 5)
    physical = report('physical',g['physical'],'held-api-physical/v1')
    require(physical['operatorSha256'] == WINDOWS and physical['allocationSha256'] == g['allocation']
            and physical['preservationSha256'] == g['preservationSha256'] and physical['reservation'] == reservation
            and physical['backing'] == allocation['backing'] and physical['allocatedBytes'] == 15*GIB
            and physical['links'] == 1 and physical['ntfsHealthy'] is True)
    evidence = report('ui-evidence',g['evidence'],'held-api-evidence/v1')
    require(evidence['observedAt'] <= reserve['issuedAt'] <= fresh(allocation['observedAt'])
            <= fresh(physical['observedAt']) <= g['issuedAt'])
    gates = report('capacity',g['capacity'],'held-api-capacity/v1')
    require(gates['reservation'] == reservation and gates['physical'] == g['physical']
            and gates['allocation'] == g['allocation'] and gates['independentReview'] is True
            and physical['observedAt'] <= fresh(gates['observedAt']) <= g['issuedAt'])
    for key in ('localSixSha256','referenceReviewSha256'):
        require(digest(g[key]) == gates[key])
        raw(IN/(key.removesuffix('Sha256')+'.json'),g[key],16*1024**2)
    yes(gates,'localSixPreserved','twoRecoveryPoints','holdsPreserved','noConcurrentEngine','offsiteVerified')
    for key in ('production','qa'):
        gate = gates[key]
        source=json.loads(raw(IN/(key+'.json'),gate['pin'],16*1024**2), object_pairs_hook=unique)
        for field in ('ok','sufficient','requiredBytes','availableBytes'):
            require(source[field]==gate[field])
        require(source.get('releaseAdmission',False) is False)
        yes(gate,'ok','sufficient')
        require(gate['releaseAdmission'] is False and type(gate['requiredBytes']) is int
                and type(gate['availableBytes']) is int and gate['availableBytes'] >= gate['requiredBytes'] > 0
                and physical['observedAt'] <= fresh(gate['observedAt']) <= gates['observedAt'])
        yes(source,'ok','sufficient')
    require(gates['production']['pin'] != gates['qa']['pin'])
    for key in ('engineRequired','remoteRequired','remoteAvailable','cRequired','dRequired','controlLayerBytes','baselineBytes'):
        require(type(gates[key]) is int and gates[key] > 0)
    require(gates['controlLayerBytes'] >= 316928)
    extra = gates['controlLayerBytes']-316928
    require(gates['remoteAvailable'] >= gates['remoteRequired'] >= 840226304+extra)
    require(gates['engineRequired'] >= 7494920192+extra and gates['baselineBytes'] >= 6926356480
            and gates['engineRequired']+gates['baselineBytes'] <= 15*GIB)
    for drive in ('c','d'):
        require(physical[drive+'Free'] >= gates[drive+'Required'] >= 4*GIB)
    return handoff,proof,start,gates


def main():
    os.umask(0o077)
    require(len(sys.argv)==3 and sys.flags.isolated and sys.dont_write_bytecode and sys.platform=='linux'
            and os.uname().machine=='x86_64' and os.getuid()==os.geteuid()==os.getgid()==os.getegid()==0)
    require(Path.cwd()==BASE and Path(__file__)==BASE/'held_api_successor.py'
            and os.environ.get('WSL_DISTRO_NAME')=='sabalanerp-qa')
    require(sha(Path('/proc/sys/kernel/random/boot_id').read_bytes()) ==
            'c89c6f577a9106f0c8eb6abb752de6f5d901c2fa47ddcb9cbefbeb09552feb40')
    require(Path('/proc/self/ns/pid').stat().st_ino == 4026532850 and not os.path.lexists(CLAIM))
    for directory in (ROOT,BASE,IN,S,UI,VAULT):
        st = directory.lstat()
        require(directory.resolve()==directory and stat.S_ISDIR(st.st_mode) and st.st_uid==0
                and st.st_dev==os.makedev(8,112) and not st.st_mode & 0o022)
        if directory!=ROOT:
            require(stat.S_IMODE(st.st_mode)==0o700)
    for file,pin in ((S/'held_ui_transfer.py',TRANSFER),(BASE/'erp_edge_qa_ui.py',SUPERVISOR),
                     (BASE/'erp_edge_qa_api.py',API)):
        raw(file,pin)
    t = runpy.run_path(str(S/'held_ui_transfer.py'))
    api = runpy.run_path(str(BASE/'erp_edge_qa_api.py'))
    supervisor = api['load_supervisor']()
    run,quiet,private,seal = supervisor.run,supervisor.quiet,supervisor.private,supervisor.seal
    preserved = api['preserved']
    start_pin, release_pin = map(digest,sys.argv[1:])
    g = report('start',start_pin,'held-api-start/v1')
    mandate = report('ui-release',release_pin,'held-api-ui-release/v1')
    file,pin = IN/'allocation.json',g['allocation']
    allocation = read(file,pin)
    old,old_plan_pin,proof_pin = ANCHOR,ANCHOR_PIN,g['preservationSha256']
    custody,receiver,holder,owners = escrow(t)
    handoff,proof,previous,gates = validate(g,mandate,allocation,release_pin,t,api)
    require(not os.path.lexists(IN/'confirm.json'))
    require(custody['at'] < previous['at'] < mandate['issuedAt'])
    require(start_pin != release_pin and g['newMountNamespace'] != previous['mount'])
    require(g['newMountNamespace'] == os.readlink('/proc/self/ns/mnt'))
    require(Path('/proc/self/ns/mnt').stat().st_ino not in (4026532848,4026532942,4026532951))
    require(Path('/proc/self/ns/net').stat().st_ino == 4026532866)
    anchor_file = ANCHOR.parent.parent/'ready'
    require(anchor_file.resolve() == anchor_file and anchor_file.stat().st_uid == 0)
    anchor_bytes = anchor_file.read_bytes()
    require(sha(anchor_bytes) == g['anchorReadySha256'])
    anchor = json.loads(anchor_bytes)
    anchor_proc = p = Path('/proc',str(anchor['pid']))
    require((p/'stat').read_text().rsplit(')',1)[1].split()[19] == str(anchor['start']))
    require(os.readlink(p/'ns/mnt') == anchor['mount'] != g['newMountNamespace'])
    require(str(anchor['net']) == '4026532866')
    for location in ('srv/sabalanerp-qa/remote','usr','var/lib/docker'):
        require((p/'root'/location).samefile(Path('/')/location))
    for p in Path('/proc').glob('[0-9]*'):
        try:
            if p.name != str(os.getpid()):
                require((p/'ns/mnt').stat().st_ino != Path('/proc/self/ns/mnt').stat().st_ino)
        except (FileNotFoundError, ProcessLookupError):
            require(not p.exists())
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
    require(image.parent.parent == Path('/mnt/c/Users/PC') and image != t['SOURCE'])
    original_stat = image.lstat()
    require(stat.S_ISREG(original_stat.st_mode) and original_stat.st_ino == g['newInode'] != 4503599627403882)
    require(image.parent.name[-32:] != t['OLD'][-32:] and g['newGeneration']=='api-'+image.parent.name[-32:] and not os.path.lexists(ROOT/g['newGeneration']))
    quiet()
    owners()
    me = Path('/proc/self')
    identity = dict(pid=os.getpid(), birth=(me/'stat').read_text().rsplit(')',1)[1].split()[19],
                    commandSha256=sha((me/'cmdline').read_bytes()), mount=os.readlink(me/'ns/mnt'),
                    net=os.readlink(me/'ns/net'), exe=os.readlink(me/'exe'), reservation=g['reservation'],
                    generation=g['newGeneration'], start=start_pin, uiRelease=release_pin, custody=CUSTODY,
                    receiverPid=143730, receiverFd=4, passivePid=142890, passiveFd=11)
    require(identity['exe']=='/usr/bin/python3.12')
    waiting=t['now']()
    print(json.dumps(dict(identity,observedAt=waiting, format='held-api-waiting/v1',releaseAdmission=False,engineAuthorized=False)),flush=True)
    data=b''
    while len(data)<65:
        require(select.select([sys.stdin],[],[],max(0,(g['deadline']-t['now']())/1000))[0])
        chunk=os.read(sys.stdin.fileno(),65-len(data))
        require(chunk)
        data+=chunk
    require(re.fullmatch(b'[0-9a-f]{64}\n',data))
    confirmation=data[:-1].decode()
    confirm=report('confirm',confirmation,'held-api-confirm/v1')
    authorization(confirm,'CONFIRM_THIS_EMPTY_API_SUPERVISOR')
    require(confirm['identity']==identity and confirm['engineAuthorized'] is True
            and confirm['operatorSha256']==g['operatorSha256'] and confirm['start']==start_pin
            and confirm['nonce'] not in (g['nonce'],mandate['nonce'],g['reservation'])
            and waiting < confirm['issuedAt'] and confirm['deadline'] <= g['deadline'])
    require(validate(g,mandate,allocation,release_pin,t,api)==(handoff,proof,previous,gates))
    require(os.readlink(anchor_proc/'ns/mnt')==anchor['mount'])
    for location in ('srv/sabalanerp-qa/remote','usr','var/lib/docker'):
        require((anchor_proc/'root'/location).samefile(Path('/')/location))
    owners()
    duplicate=ctypes.CDLL(None,use_errno=True).pidfd_getfd
    duplicate.argtypes=(ctypes.c_int,ctypes.c_int,ctypes.c_uint)
    duplicate.restype=ctypes.c_int
    lock=duplicate(receiver,4,0)
    require(lock>=3 and not os.get_inheritable(lock))

    def guard_lock():
        owners()
        t['locked'](me/'fd'/str(lock),me/'fdinfo'/str(lock))
        require(os.readlink(me/'ns/mnt')==identity['mount'] and os.readlink(me/'ns/net')==identity['net'])
        require(sha((me/'cmdline').read_bytes())==identity['commandSha256'])
        require(image.resolve()==image and os.path.samestat(original_stat,image.lstat())
                and image.stat().st_nlink==1 and image.stat().st_size==15*GIB)
        require(not os.path.lexists(CLAIM/'hold.json') and not os.path.lexists(t['OUT']/'hold.json'))
        require(sha(Path(__file__).read_bytes())==g['operatorSha256'])
        require(sha(anchor_file.read_bytes())==g['anchorReadySha256'])
        require((anchor_proc/'stat').read_text().rsplit(')',1)[1].split()[19]==str(anchor['start']))
        require(os.readlink(anchor_proc/'ns/mnt')==anchor['mount'])
        require((anchor_proc/'root/srv/sabalanerp-qa/remote').samefile(REMOTE))
        for name,expected in [('start',start_pin),('ui-release',release_pin),('confirm',confirmation),
                              ('physical',g['physical']),('allocation',pin),('capacity',g['capacity']),
                              ('reserve',g['reserve']),('ui-evidence',g['evidence'])]:
            raw(IN/(name+'.json'),expected)
        for name,expected in [('ui-stop',mandate['shutdown']),('ui-archive',mandate['archiveRecord']),
                              ('ui-readback',mandate['readback'])]:
            raw(IN/(name+'.json'),expected)
        raw(handoff,proof_pin)
        raw(UI/'engine-exit.json',mandate['engineExit'])
        raw(VAULT/'freeze.json',PRIOR_FREEZE)
        raw(VAULT/'freeze-2.json',mandate['freeze'])
        for name in ('production','qa'):
            raw(IN/(name+'.json'),gates[name]['pin'],16*1024**2)
            fresh(gates[name]['observedAt'])
        for row in (confirm,g,mandate):
            require(t['now']()<row['deadline'])
        fresh(proof['observedAt'])
        fresh(allocation['observedAt'])
        fresh(gates['observedAt'])

    guard_lock()
    quiet()
    t['held'](holder,reclaimed=True)
    for path in Path('/sys/class/block').glob('loop*/loop/backing_file'):
        require('/sabalanerp-qa-' + proof['generation'][-32:] + '/' not in path.read_text())
    require(not run('losetup', '-j', image))
    CLAIM.mkdir(mode=0o700)
    t['sync'](BASE)
    try:
        seal(CLAIM/'intent.json',dict(identity=identity,confirmation=confirmation,generationFd=lock,
             operatorSha256=g['operatorSha256'],allocation=pin,physical=g['physical'],capacity=g['capacity'],
             preservation=proof_pin,at=t['now'](),seedAuthorized=False,releaseAdmission=False))
        t['sync'](CLAIM)
        base = ROOT / ('api-' + image.parent.name[-32:])
        base.mkdir(mode=0o700)
        mount = base / 'filesystem'
        mount.mkdir()
        seal(base / 'claim.json', dict(allocation=pin, previous=old_plan_pin, green=green_pin, preservation=proof_pin))
        t['sync'](base)
        t['sync'](ROOT)
        guard_lock()
        # Never format a preexisting filesystem or an already-used backing file.
        dev = run('losetup', '--find', '--show', image)
        require(re.fullmatch('/dev/loop[0-9]+', dev))
        sysroot = Path('/sys/class/block') / Path(dev).name

        def guard():
            guard_lock()
            require((sysroot / 'loop/backing_file').read_text().strip() == str(image))
            require(all(int((sysroot / 'loop' / name).read_text()) == 0 for name in ('offset', 'sizelimit')))
            require(int((sysroot / 'size').read_text())*512 == disk['bytes'])
            require(run('losetup', '-j', image).split(':', 1)[0] == dev and '\n' not in run('losetup', '-j', image))

        guard()
        zero = bytes(4*1024**2)
        with open(dev, 'rb') as stream:
            for index in range(disk['bytes']//len(zero)):
                if index % 256 == 0:
                    guard()
                require(stream.read(len(zero)) == zero)
            require(not stream.read(1))
        guard()
        quiet()
        guard()
        run('mkfs.ext4', '-q', '-m', '1', '-E', 'nodiscard,lazy_itable_init=0,lazy_journal_init=0', dev)
        guard()
        run('mount', '-t', 'ext4', '-o', 'nosuid', dev, mount)
        require(run('findmnt', '-n', '-o', 'SOURCE', '--mountpoint', mount) == dev)
        for name in ('docker', 'application', 'tools', 'operators', 'net', 'interop'):
            (mount / name).mkdir()
        free = os.statvfs(mount)
        require(free.f_bavail * free.f_frsize >= max(gates['engineRequired'],allocation['minimumEngineFree']))
        quiet()
        guard()
        preserved(private(handoff, proof_pin), handoff.parent, private)
        status=supervisor.launch(mount,base,dev,guard,lock)
        seal(CLAIM/'engine-exit.json',dict(start=start_pin,exitCode=status,cleanShutdownProven=False,
             releaseAdmission=False))
        t['sync'](CLAIM)
        return status
    except BaseException:
        seal(CLAIM/'hold.json',dict(start=start_pin,retry=False,releaseAdmission=False))
        t['sync'](CLAIM)
        raise


if __name__=='__main__':
    try:
        sys.exit(main())
    except Exception as error:
        print('HELD_API_STOP_PRESERVE_STATE',type(error).__name__,file=sys.stderr)
        sys.exit(1)
