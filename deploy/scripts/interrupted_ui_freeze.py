"""Verify the independently pinned post-provisioning freeze. No Docker or seed action."""
import hashlib
import gzip
import io
import runpy
import json
import os
from pathlib import Path
import re
import stat
import sys
import time
import uuid

S = Path('/srv/sabalanerp-qa/ui-64cb7491bd874964ab705bfaed0c321c/synthetic')
OLD = S.parent.parent/'ui-9a9bac9b5b2740488a7a0c3dcd03832f'
IN = S.parent.parent/'interrupted-9a9b'
CLAIM = IN/'once'
PREFIX = ['erp-edge-qa-initialize.mjs','erp-edge-qa-prefix.cjs','erp-edge-qa-seed.mjs','erp-edge-qa-runtime.mjs',
          'erp-edge-qa-host.mjs','erp-edge-qa-capacity.mjs','erp-edge-qa-physical.ps1']
HOST = ['erp_native_release.py','synthetic_maintenance.py','synthetic-maintenance-target.mjs',
        'native_checkpoint.py','erp-edge-qa-runtime.mjs','protected-erp-target.mjs',
        'erp-edge-qa-capacity.mjs','prepare-synthetic-control.mjs','synthetic-maintenance-capacity.mjs',
        'backup-retention-host.mjs','synthetic-layer.py','synthetic-prelease.py','synthetic-remote-stat.mjs',
        'synthetic-diagnostics.json']


def check(ok):
    if not ok:
        raise ValueError('freeze')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def content(p, private=True):
    st = p.lstat()
    check(p.is_absolute() and p.resolve() == p and stat.S_ISREG(st.st_mode) and st.st_uid == 0
          and not st.st_mode & 0o022 and st.st_nlink == 1 and 0 < st.st_size <= 16*1024**2)
    if private:
        check(stat.S_IMODE(st.st_mode) == 0o400)
    return p.read_bytes()


def read(file, pin):
    data = content(Path(file))
    check(sha(data) == pin)
    return json.loads(data)


def engine_members(identity, daemon, startup, initial):
    """Match the independent PostgreSQL-only census in this new namespace."""
    expected=identity['engineMembers']
    check(sorted(row['comm'] for row in expected.values())==['containerd','containerd-shim','dockerd'])
    leader=expected[str(daemon['pid'])]
    check(leader['comm']=='dockerd' and leader['parent']==startup['pid']
          and leader['birth']==int(daemon['birth']) and leader['command']==identity['daemonCommand'])
    check(identity['postgresId']==initial['postgresId'] and identity['engineId']==initial['engineId'])
    check(re.fullmatch('[a-f0-9]{64}',initial['postgresId']))
    pg=Path('/proc',str(identity['pid']))
    check(os.readlink(pg/'exe')=='/usr/local/bin/postgres' and pg.stat().st_uid==70)
    pg_fields=(pg/'stat').read_text().rsplit(')',1)[1].split()
    check(pg_fields[0]!='Z' and int(pg_fields[19])==identity['birth'])
    actual={}
    for proc in Path('/proc').glob('[0-9]*'):
        try:
            name=(proc/'comm').read_text().strip()
            exe=os.readlink(proc/'exe') if (proc/'exe').is_symlink() else ''
            if not any(n in ('dockerd','containerd') or n.startswith('containerd-shim')
                       for n in (name,Path(exe).name)):
                continue
            fields=(proc/'stat').read_text().rsplit(')',1)[1].split()
            check(proc.stat().st_uid==0 and fields[0]!='Z' and exe.startswith('/') and not exe.endswith(' (deleted)'))
            check(os.readlink(proc/'ns/mnt')==daemon['mount'] and os.readlink(proc/'ns/net')==daemon['net']
                  and (proc/'ns/pid').stat().st_ino==Path('/proc/1/ns/pid').stat().st_ino)
            cmd=(proc/'cmdline').read_bytes()
            if name=='containerd-shim':
                check(initial['postgresId'].encode() in cmd.split(b'\0') and pg_fields[1]==proc.name)
            if name=='containerd':
                check(int(fields[1])==daemon['pid'])
            actual[proc.name]=dict(comm=name,exe=exe,birth=int(fields[19]),parent=int(fields[1]),command=sha(cmd))
        except (FileNotFoundError,ProcessLookupError):
            check(not proc.exists())
    check(actual==expected)


def freeze(pin):
    check(sys.flags.isolated and sys.dont_write_bytecode and os.getuid() == 0
          and os.environ.get('WSL_DISTRO_NAME') == 'sabalanerp-qa')
    f = read(IN/'interrupted-freeze.json', pin)
    check(f['format'] == 'interrupted-ui-freeze/v1' and f['releaseAdmission'] is False
          and f['seedAuthorized'] is False and f['independentReview'] is True)
    check(f['operatorSha256'] == sha(content(Path(__file__))))
    check(Path(__file__)==IN/'interrupted_ui_freeze.py' and f['action']=='VERIFY_ONLY')
    check(f['generation'] != OLD.name and f['apiAdmission'] is False)
    check(f['releaseGeneration'] is f['deletionAuthorized'] is False)
    check(re.fullmatch('[0-9a-f]{64}',f['nonce']))
    launcher = IN/'interrupted_ui_launch.py'
    check(sha(content(launcher))==f['bootOperator'])
    host = runpy.run_path(str(launcher))
    accepted,_,_,guard=host['verify_custody'](f['acceptance'],live=True)
    check(f['nonce']!=accepted['nonce'])
    check(accepted['newGeneration']==f['generation'] and accepted['reservation']==f['reservation'])
    startup = read(CLAIM/'start.json', f['startup'])
    check(startup['newGeneration'] == f['generation'] and startup['reservation'] == f['reservation'])
    check(re.fullmatch('ui-[0-9a-f]{32}', f['generation']) and f['generation'] != S.parent.name)
    check(not os.path.lexists(CLAIM/'engine-exit.json') and not os.path.lexists(CLAIM/'hold.json'))
    check(startup['acceptance']==f['acceptance'] and startup['operatorSha256']==f['bootOperator'])
    check(startup['authorization']==f['startAuthorization'] and startup['emptyEngineOnly'] is True)
    grant = read(IN/'start.json', f['startAuthorization'])
    allocation = read(IN/'allocation.json', startup['allocation'])
    check(grant['allocation']['sha256']==startup['allocation'] and grant['newGeneration']==f['generation'])
    base = S.parent.parent/f['generation']
    daemon = read(base/'daemon.json', f['daemon'])
    check(os.readlink('/proc/'+str(daemon['pid'])+'/exe')=='/usr/bin/dockerd')
    check((Path('/proc')/str(daemon['pid'])/'stat').read_text().rsplit(')',1)[1].split()[1]==str(startup['pid']))
    check(daemon['mount'] == startup['mount'] == os.readlink('/proc/self/ns/mnt'))
    check(daemon['net'] == os.readlink('/proc/self/ns/net') == grant['network'] != os.readlink('/proc/1/ns/net'))
    for record in (daemon,startup):
        proc = Path('/proc',str(record['pid']))
        check((proc/'stat').read_text().rsplit(')',1)[1].split()[19] == str(record['birth']))
        check(os.readlink(proc/'ns/mnt') == daemon['mount'])
    proc = Path('/proc',str(startup['pid']))
    check(sha((proc/'cmdline').read_bytes()) == startup['commandSha256'])
    fd = str(startup['generationFd'])
    check((proc/'fd'/fd).samefile(S.parent.parent/'edge-generation.lock'))
    host['locked'](proc,fd)
    check(daemon['device']==grant['device']!='/dev/loop2')
    check(startup['custody']==accepted['custody']==grant['custody'])
    reports=base/'synthetic/reports'
    check(Path(f['launchFile']).parent==reports)
    launch = read(f['launchFile'], f['launchSha256'])
    for item in (launch['initialReviewFile'], launch['controlInput']['file'], launch['layer']['file'], f['scripts']):
        check(Path(item).resolve(strict=True)==Path(item) and base in Path(item).parents)
    check(launch['format'] == 'sabalan-synthetic-handoff/v1' and 'recovery' not in launch)
    initial = read(launch['initialReviewFile'], launch['initialPin'])
    for item in (initial['envFile'],initial['fixtureFile'],initial['passwordFile'],
                 initial['physical']['file'],initial['manifest']['file']):
        check(Path(item).resolve(strict=True)==Path(item) and base in Path(item).parents)
    check(initial['format'] == 'sabalan-qa-prefix-review/v1' and initial['witness'] == 'ui')
    check(initial['manifest']['sha256'] == '7a8806c6a1e0cca6137e7e06a590d354b7e0ab545aac8066142506c6953ae9f9')
    check(initial['postgresId'] != '9f3822ff72bf13fd42ff2a6695d990ff18cba1ec73e6b2291ef88ae3b649ccc6')
    plan = read(base/'synthetic/bootstrap-target.json', f['planSha256'])
    check(initial['qaPlanSha256'] == f['planSha256'] != '33a788b2be6cd2b85d0f4049302f477a84778114d7ad36e73b8a50c3b1abdad0')
    check(plan['engineId'] == initial['engineId'] == f['engineId'] != '4887ff3b-4889-48d0-9c36-44efbf456917')
    check(plan['applicationCommit'] == 'f0957f6366df809c5e1ef52571d3385f98a383c9')
    check(plan['backupHost'] != plan['productionBackupHost'] and plan['networkNamespaceIdentity'] == daemon['net'])
    check(f['image'] == launch['image'] and re.fullmatch('sha256:[0-9a-f]{64}', f['image']))
    check(f['controlInputSha256'] == launch['controlInput']['sha256'])
    check(f['layerSha256'] == launch['layer']['sha256'] == sha(content(Path(launch['layer']['file']))))
    ci = read(launch['controlInput']['file'], f['controlInputSha256'])
    check(ci['target'] == launch['target'] == 'e72a3a787cd6da728c258d319057d8b2c5b06574')
    check(ci['image'] == 'sha256:5f933a655c3892ece507e03f069b645ee9890155301d130d5bf4c9de95c054e4')
    check(ci['image'] == initial['backendImage'] != f['image'] and ci['blue'] == plan['applicationCommit'])
    check(ci['payloadBytes'] == 308543 and len(ci['files']) == 10 and ci['releaseAdmission'] is False)
    check(ci['payloadSha256'] == 'ba22f06c6b670f8af2c8595ff31f2c855131fab17af3f4351b655e29ad00c355')
    where = Path(f['scripts'])
    def source(name):
        return content(where/name, False)
    def aggregate(names):
        return sha('\n'.join(n+':'+sha(source(n)) for n in names).encode())
    check(aggregate(PREFIX) == initial['operatorSha256'] == '68128f04a74b2acc12a9678bd515084b25d1bf6b7f552727a1e687afa48a5d65')
    check(aggregate(HOST) == launch['operatorSha256'] == f['hostSha256'])
    check(sha(source('synthetic-handoff.mjs')) == launch['launcherSha256'] == f['launcherSha256'])
    check(sha(source('synthetic-physical.ps1')) == launch['windowsSha256'] == f['windowsSha256'])
    check(sha(source('synthetic-layer.py'))=='af32075315fd60710587691bc9c1d0a3a3e344ede6d878d1f28089c5cc90998b')
    check(f['launcherSha256']=='d999c2975b9e457bfb12f1ca5e9465063a6e56f8f3269712b426e6e928bf9a40')
    check(f['windowsSha256']=='c385138b79bb61ef66a524a8775db2b56ce0f116cbbd7b5c29ab02bc902e21d2')
    rows = json.dumps(ci['files'], separators=(',',':')).encode()
    check(sha(rows)==ci['payloadSha256'])
    layer = content(Path(launch['layer']['file']))
    if layer.startswith(b'\x1f\x8b'):
        with gzip.GzipFile(fileobj=io.BytesIO(layer)) as stream:
            layer=stream.read(320001)
    runpy.run_path(str(where/'synthetic-layer.py'))['verify'](layer,ci['files'])
    target = source('synthetic-maintenance-target.mjs').decode('utf8')
    for key, value in [('image',f['image']), ('review.controlInput.sha256',f['controlInputSha256'])]:
        check(re.search(r"assert\.equal\(\s*"+re.escape(key)+r"\s*,\s*['\"]"+value+r"['\"]\s*[,)]", target))
    # Only the two admission literals may differ from the reviewed host.
    normalized = target.replace(f['image'],'sha256:36b4d228ceccb0f1adee4c564847bfc8e6ed1342a726655b23499ce80235b5cd')
    normalized = normalized.replace(f['controlInputSha256'],'049bf67167a0b67b663869124e26ceccb5e8da2be17cdeaf7385640823ed172c')
    check(sha(normalized.encode())=='7b7c4b23cd969dc00cb770360a887518424b7e27e034078ad29b941e217fd33d')
    normalized_rows = [name+':'+sha(normalized.encode() if name=='synthetic-maintenance-target.mjs'
                                   else source(name)) for name in HOST]
    check(sha('\n'.join(normalized_rows).encode())=='b38ed908d471cfe56e9c38c0ba343b06a26ad94385fc2582018a4447f84eb906')
    reports = base/'synthetic/reports'
    check(Path(f['launchFile']).parent==reports and Path(launch['initialReviewFile']).parent.parent==reports)
    check(Path(initial['passwordFile']).parent==Path(launch['initialReviewFile']).parent)
    token=content(Path(initial['passwordFile']))
    check(sha(token)==initial['passwordSha256'] and re.fullmatch(rb'[A-Za-z0-9_-]{43}\n',token))
    env=content(Path(initial['envFile']))
    check(sha(env)==plan['environmentSha256'])
    def setting(key):
        value, = [line[len(key)+1:] for line in env.splitlines() if line.startswith(key+b'=')]
        return value
    check(setting(b'DEPLOYMENT_REPORT_DIR_HOST')==os.fsencode(reports))
    check(base in Path(initial['envFile']).parents)
    check(base in where.parents and where.resolve()==where)
    for artifact in (launch['controlInput'],launch['layer']):
        check(base in Path(artifact['file']).parents)
    check(sha(content(Path(initial['fixtureFile'])))==initial['fixtureSha256'])
    check(sha(content(Path(initial['manifest']['file'])))==initial['manifest']['sha256'])
    evidence=read(IN/'provisioned.json', f['provisioned'])
    check(evidence['format']=='interrupted-ui-provisioned/v1' and evidence['startup']==f['startup'])
    for k in ('independentReview','credentialsRotated','isolated','noDelivery','emptyDatabase','singleEngine',
              'readbackVerified','sixHealthy','referenceAware','twoRecoveryPoints','holdsPreserved','idmapUser'):
        check(evidence[k] is True)
    check(evidence['releaseAdmission'] is evidence['seedAuthorized'] is False)
    check(initial['volumeIdentity']==evidence['volumeIdentity'])
    for k in ('system','postgresId','networkId','engineId','passwordSha256','qaPlanSha256'):
        check(initial[k]==evidence[k] and initial[k]!=evidence['previous'][k])
    check(evidence['previous']['engineId']=='7cadb6b8-bed9-4603-9856-17fed9f6b1dc')
    check(evidence['environmentSha256']==plan['environmentSha256']!=evidence['previous']['environmentSha256'])
    check(set(evidence['proofs'])=={'credentials','capacity','identity','prior','transport','images','localSix'})
    for k,p in evidence['proofs'].items():
        check(sha(content(IN/('provisioned-'+k+'.json')))==p)
    identity=read(IN/'provisioned-identity.json',evidence['proofs']['identity'])
    engine_members(identity,daemon,startup,initial)
    prior=read(IN/'provisioned-prior.json',evidence['proofs']['prior'])
    check(prior['generation']==OLD.name and prior['identity']==evidence['previous'])
    check(prior['disposition']==accepted['disposition'] and prior['inventorySha256']==accepted['inventorySha256'])
    check(prior['independentReview'] is True)
    credentials=read(IN/'provisioned-credentials.json',evidence['proofs']['credentials'])
    check(credentials['generation']==base.name and credentials['independentReview'] is True)
    fingerprints={sha(token.strip())}
    for key in ('POSTGRES_PASSWORD','BACKEND_DATABASE_PASSWORD'):
        value=setting(key.encode())
        check(re.fullmatch(rb'[A-Za-z0-9_-]{43}',value))
        check(sha(value)==credentials[key])
        fingerprints.add(sha(value))
    check(len(fingerprints)==3 and len(prior['credentialDigests'])>=3)
    check(all(re.fullmatch('[a-f0-9]{64}',v) for v in prior['credentialDigests']))
    check(fingerprints.isdisjoint(prior['credentialDigests']))
    images=read(IN/'provisioned-images.json', evidence['proofs']['images'])
    blue,control=images['blue'],images['control']
    check(blue['Id']==ci['image'] and control['Id']==f['image'])
    layers=blue['RootFS']['Layers']
    check(len(layers)==48 and control['RootFS']['Layers']==layers+['sha256:'+sha(layer)])
    image=Path(allocation['backing']['path'])
    st=image.lstat()
    check(image.resolve()==image and stat.S_ISREG(st.st_mode) and st.st_ino==grant['newInode']
          and st.st_nlink==1 and st.st_size==11*1024**3)
    check(re.fullmatch('/dev/loop[0-9]+',daemon['device']))
    dev=Path(daemon['device'])
    check((Path('/sys/class/block')/dev.name/'loop/backing_file').read_text().strip()==str(image))
    check(dev.stat().st_rdev==(base/'filesystem').stat().st_dev==Path('/var/lib/docker').stat().st_dev)
    # A reused loop minor and freshly formatted inode can have the same numbers.
    # Require the filesystem UUID in addition to the live volume identity.
    with dev.open('rb',buffering=0) as stream:
        stream.seek(1024)
        block=stream.read(120)
    check(block[56:58]==bytes.fromhex('53ef'))
    fsid=uuid.UUID(bytes=block[104:120])
    previous=read(IN/'filesystem-identity.json',
                  'dd32d30b79ee7a73da92874296295617aa05674b62492724435396b555aa1d38')
    check(previous['generation']==OLD.name and previous['engineId']==prior['identity']['engineId'])
    check(previous['rawBytes']==11*1024**3 and previous['sourceInode']==1970324838631720)
    check(previous['blkidMatchesSuperblock'] is True and previous['releaseAdmission'] is False)
    check(previous['uuid']==prior['filesystemUuid']==str(uuid.UUID(previous['uuid'])))
    check(previous['uuidSha256']==sha(previous['uuid'].encode())==
          '5aed592606399ed8e42657b3d7e5b2b50e5dd0eb04c3ac77aef28c9c6f5df5dc')
    check(fsid.int and str(fsid)==evidence['filesystemUuid']!=previous['uuid'])
    obs=read(initial['physical']['file'],initial['physical']['sha256'])
    check(obs['format']=='sabalan-qa-physical/v1' and obs['witness']=='ui' and obs['sufficient'] is True)
    check(obs['qaPlanSha256']==f['planSha256'] and obs['backing']==allocation['backing'])
    check(min(obs['cFree'],obs['dFree'])>=4*1024**3)
    check(startup['at']<obs['observedAt']<=evidence['observedAt']<=f['issuedAt']<f['deadline']<=obs['observedAt']+900000)
    fd9=read(reports.parent/'fd9/owner.json',f['owner'])
    check(fd9['fd']==9 and fd9['at']<=obs['observedAt'] and fd9['pid']==f['lockPid'])
    owner=Path('/proc',str(fd9['pid']))
    check((owner/'stat').read_text().rsplit(')',1)[1].split()[19]==str(fd9['birth']))
    check(os.readlink(owner/'ns/mnt')==daemon['mount'] and os.readlink(owner/'ns/net')==daemon['net'])
    lock=Path('/opt/sabalanerp/.deploy-state/deployment.lock')
    check(lock.resolve()==lock and (owner/'fd/9').samefile(lock) and lock.stat().st_dev==dev.stat().st_rdev)
    device=lock.stat().st_dev
    ident=f"{os.major(device):02x}:{os.minor(device):02x}:{lock.stat().st_ino}"
    check(re.search(r'FLOCK\s+ADVISORY\s+WRITE\s+'+str(fd9['pid'])+r'\s+'+ident+' 0 EOF',(owner/'fdinfo/9').read_text()))
    remote=S.parent.parent/'remote'
    transport=read(IN/'provisioned-transport.json',evidence['proofs']['transport'])
    source='sabalan-qa-backup@'+plan['backupHost']+':/checkpoints'
    check(re.fullmatch(r'sabalan-qa-backup@[A-Za-z0-9.-]+:/checkpoints',source))
    for pid in ('self',str(fd9['pid']),str(daemon['pid'])):
        mounts=[r.split() for r in (Path('/proc')/pid/'mountinfo').read_text().splitlines()]
        row, = [r for r in mounts if r[4]==str(remote)]
        check(row[0]==str(transport['mountId']) and row[2]=='0:'+str(remote.stat().st_dev))
        check(row[3]=='/' and {'rw','nosuid','nodev','noexec'}<=set(row[5].split(',')))
        check(row[-3:-1]==['fuse.sshfs',source] and {'default_permissions','allow_other','rw'}<=set(row[-1].split(',')))
        saved=[r for r in mounts if r[-3:-1]==['fuse.sshfs',source] and 'ro' in r[5].split(',')]
        check(sorted(int(r[0]) for r in saved)==sorted(transport['retainedReadOnly']) and saved)
    for p in (remote,remote/'inquiry-retirement'):
        st=p.lstat()
        check(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and st.st_dev==remote.stat().st_dev)
        check(st.st_mode & 0o700==0o700 and not os.statvfs(p).f_flag & os.ST_RDONLY)
    check(remote.stat().st_ino==1 and stat.S_IMODE(remote.stat().st_mode)==0o700)
    for name in ('prefix-439.json','synthetic-handoff'):
        check(not os.path.lexists(reports/name))
    guard()
    host['guard_history'](read(IN/'incident.json',accepted['disposition']))
    engine_members(identity,daemon,startup,initial)
    host['locked'](proc,fd)
    check((owner/'fd/9').samefile(lock) and (proc/'fd'/fd).samefile(S.parent.parent/'edge-generation.lock'))
    check(f['issuedAt']<=time.time_ns()//1000000<f['deadline'])
    print('INTERRUPTED_UI_FROZEN',pin,flush=True)


if __name__=='__main__':
    try:
        check(len(sys.argv)==2)
        freeze(sys.argv[1])
    except Exception as exc:
        sys.exit('INTERRUPTED_UI_FREEZE_REFUSED:'+type(exc).__name__)
