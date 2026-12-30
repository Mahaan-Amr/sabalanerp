"""Direct administrative setup for one reviewed deployment. Never invoked by an application or transfer account."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

from erp_sms_admin_channel import _admin_session

def check(ok):
    if not ok:
        raise RuntimeError('ERP_READER_PREPARATION_HOLD')

def digest(data):
    return hashlib.sha256(data).hexdigest()

def encode(obj):
    return json.dumps(obj,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode()

def take():
    data = sys.stdin.buffer.readline(2**21)
    obj = json.loads(data)
    check(data == encode(obj)+b'\n')
    return obj

def send(obj):
    data = encode(obj)+b'\n'
    check(len(data)<2**21)
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()

def lock(path):
    import fcntl
    check(not os.path.lexists('/proc/self/fd/9'))
    fd = os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
    if fd != 9:
        os.dup2(fd,9,inheritable=False)
        os.close(fd)
    fcntl.flock(9,fcntl.LOCK_EX|fcntl.LOCK_NB)
    st = os.fstat(9)
    check(stat.S_ISREG(st.st_mode) and not st.st_mode&0o022 and st.st_uid==0 and
          st.st_nlink==1 and os.path.samestat(path.lstat(),st) and path.resolve(strict=True)==path)

def node(script,inputs):
    result = subprocess.run(['/usr/bin/node','--input-type=module','-e',script],
            cwd=Path(__file__).parent,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'},
            input=encode(inputs),pass_fds=(9,),capture_output=True,timeout=100)
    check(result.returncode == 0 and not result.stderr and 0<len(result.stdout)<2**21)
    obj = json.loads(result.stdout)
    check(result.stdout==encode(obj))
    return obj

def write(path,obj):
    parent = path.parent
    info = parent.lstat()
    check(parent.resolve(strict=True)==parent and info.st_uid==0 and
          stat.S_ISDIR(info.st_mode) and not info.st_mode & 0o022)
    data = encode(obj)+b'\n'
    check(0<len(data)<=16384)
    with os.fdopen(os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o400),'wb') as out:
        out.write(data)
        out.flush()
        os.fsync(out.fileno())
        check(os.path.samestat(path.lstat(),os.fstat(out.fileno())) and path.read_bytes()==data)
    fd = os.open(parent,os.O_DIRECTORY|os.O_NOFOLLOW)
    try: os.fsync(fd)
    finally: os.close(fd)

def primary(commit,operation,maintenance,comparison,registry,target,approval):
    admin = _admin_session(observer_check=True)
    from erp_sms_biometric_channel import _ROLES
    from erp_sms_prepare import ROOT,BASE,InheritedHost,observer,_reviewed_inputs,armed_hold,_previous,pg,_check_sms_owner_sources
    check(re.fullmatch('deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release',operation) and
          re.fullmatch('[a-f0-9]{40}',commit) and re.fullmatch('[a-f0-9]{40}',target) and
          all(re.fullmatch('[a-f0-9]{64}',s) for s in (maintenance,comparison,registry,approval)))
    root = BASE/('operator-'+commit)
    check(Path(__file__)==root/'deploy/scripts/erp_biometric_preparation.py')
    os.chdir(ROOT)
    os.umask(0o077)
    lock(ROOT/'.deploy-state/deployment.lock')
    try:
        owner = InheritedHost()
        held = owner.check()
        host = observer()
        plan,fleet = _reviewed_inputs(host,maintenance,comparison)
        ops = plan['operations']
        check(ops['registryReceipt']['sha256']==registry and plan['applicationCommit']==target)
        files = ops['files']
        config = Path('/etc/sabalan-runtime/biometric-reader-observation.json')
        def guard():
            admin()
            check(owner.check()==held and _reviewed_inputs(host,maintenance,comparison)==(plan,fleet))
            _check_sms_owner_sources(operations=ops,operator_commit=commit)
            for name in ('active-deployment-session.json','active-deployment.jsonl',operation+'.journal.jsonl'):
                check(not os.path.lexists(ROOT/'reports/deploy'/name))
            for component in ('biometricWorkstationRegistry','biometricRegistryRecovery','deploymentHostJournal','deploymentCheckpointStorage'):
                name = 'backend/dist/services/'+component+'.js'
                path = root/name
                check(path.resolve(strict=True)==path and path.lstat().st_uid==0 and
                      not path.lstat().st_mode & 0o022 and digest(path.read_bytes())==files[name])
        guard()
        check(not os.path.lexists(config))
        pin = armed_hold(host,owner,fleet['previousBackendImage'])[0]
        database = pg.verify()
        _,rollback = _previous(pin,database)
        scope = dict(deploymentId=operation,releaseId=operation[7:],targetCommit=target,maintenanceSha256=maintenance,
            operatorPlanSha256=maintenance,publicationSha256=pin['release']['erpEdge']['head'],
            rollbackReleaseSet=rollback,controlImage=plan['images']['backend']['image'],
            **{k:database[k] for k in ('databaseOid','systemIdentifier','socketGid')})
        manifest = dict(format='sabalan-biometric-recovery-handoff/v1',maintenanceSha256=maintenance)
        manifest.update({role:files[name] for role,name in _ROLES.items()})
        result = node("""import fs from 'node:fs';
import {captureReaderPreview} from './biometric-reader-preview.mjs';
import {maintenanceImageBinding} from '../../backend/scripts/maintenance-image-binding.mjs';
import {readPinnedContent} from './prebuilt-release-plan.mjs';
const {scope,path}=JSON.parse(fs.readFileSync(0,'utf8'));
const get=()=>maintenanceImageBinding(JSON.parse(readPinnedContent(path,scope.maintenanceSha256,
 {privatePlan:true,maximum:8*1024**2})),scope.maintenanceSha256);
scope.maintenanceImages=get();
const payload=await captureReaderPreview({scope,guard:async()=>JSON.stringify(get())===JSON.stringify(scope.maintenanceImages)});
process.stdout.write(JSON.stringify({scope,payload}));""",
          dict(scope=scope,path=str(BASE/('review-maintenance-'+maintenance+'.json'))))
        guard()
        check(dict(scope,maintenanceImages=result['scope']['maintenanceImages'])==result['scope'])
        send(dict(**result,manifest=manifest))
        reply=take()
        guard()
        e=reply['readerRecovery']
        check(reply['approvalSha256']==approval and reply['maintenanceSha256']==maintenance and
            reply['initialMemberSha256']==result['payload']['initialMemberSha256'] and
            e['executorSha256']==manifest['earlyRecovery'] and reply['legacy'] is None and
            all(e[k]==scope[k] for k in ('deploymentId','releaseId','targetCommit','maintenanceSha256','publicationSha256')))
        write(config,dict(format='sabalan-biometric-reader-observation/v1',
            deploymentId=operation,releaseId=operation[7:],targetCommit=target,maintenanceSha256=maintenance,
            approvalSha256=approval,rollbackInventory=e['rollbackInventory'],legacyCheckpoint=None,
            initialMemberSha256=reply['initialMemberSha256'],readerRecovery=e))
        guard()
        send(dict(verified=digest(encode(reply))))
    finally: os.close(9)

def backup(commit,pins):
    admin = _admin_session()
    check(re.fullmatch('[a-f0-9]{40}',commit))
    base = Path('/root/sabalan-recovery-private')/('biometric-owner-'+commit)
    check(Path(__file__)==base/'deploy/scripts/erp_biometric_preparation.py')
    keys = Path('/etc/sabalan/biometric-admission')
    def guard():
        admin()
        for name,value in pins.items():
            path=base/name
            check(path.is_relative_to(base) and path.resolve(strict=True)==path and
                  path.lstat().st_uid==0 and stat.S_ISREG(path.lstat().st_mode) and
                  not path.lstat().st_mode&0o022 and digest(path.read_bytes())==value)
    guard()
    data=take()
    os.umask(0o077)
    lock(Path('/run/lock/sabalan-backup-storage.lock'))
    try:
        guard()
        check(not any(os.path.lexists(keys/name) for name in ('installation.json','recovery.json')))
        result=node("""import fs from 'node:fs';
import {verifyReaderPreview} from './biometric-reader-custody.mjs';
process.stdout.write(JSON.stringify(verifyReaderPreview(JSON.parse(fs.readFileSync(0,'utf8')))));""",data)
        guard()
        write(keys/'recovery.json',result['recovery'])
        write(keys/'installation.json',result['mandate'])
        guard()
        send(result['recovery'])
    finally: os.close(9)


def approve_pc03():
    admin=_admin_session()
    keys=Path('/etc/sabalan/biometric-admission')
    os.umask(0o077)
    lock(Path('/run/lock/sabalan-backup-storage.lock'))
    try:
        admin()
        mandate=take()
        previous=keys/'installation.json'
        st=previous.lstat()
        check(previous.resolve(strict=True)==previous and stat.S_ISREG(st.st_mode) and
              st.st_uid==0 and st.st_nlink==1 and stat.S_IMODE(st.st_mode)==0o400)
        initial=json.loads(previous.read_bytes())
        check(mandate['format']=='sabalan-pc03-mandate/v1' and mandate['approved'] is True and
              initial['approved'] is True and mandate['target']=='production' and
              all(initial[k]==mandate[k] for k in ('target','releaseId','targetCommit','maintenanceSha256',
                                                  'databaseOid','systemIdentifier')))
        admin()
        write(keys/'pc03.json',mandate)
        send(dict(sha256=digest(encode(mandate))))
    finally:
        os.close(9)
