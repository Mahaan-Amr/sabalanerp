"""Verify the independently pinned post-provisioning freeze. No Docker or seed action."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import time

S = Path('/srv/sabalanerp-qa/ui-64cb7491bd874964ab705bfaed0c321c/synthetic')
CLAIM = S/'generation-transfer-once'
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


def freeze(pin):
    check(sys.flags.isolated and sys.dont_write_bytecode and os.getuid() == 0
          and os.environ.get('WSL_DISTRO_NAME') == 'sabalanerp-qa')
    review = S/'vault-review'
    prior_pin = 'e82ee8981299f56638d39758dc6c82b97cc83b97100ff9b3c9af09880b8efdec'
    old = read(review/'freeze.json', prior_pin)
    f = read(review/'freeze-2.json', pin)
    check(f['previousFreeze'] == prior_pin and old['issuedAt'] < f['issuedAt'])
    check(old['operatorSha256'] == sha(content(S/'held_ui_freeze.py')))
    for key in ('startup', 'generation', 'daemon', 'reservation', 'engineId', 'planSha256',
                'image', 'controlInputSha256', 'layerSha256', 'scripts', 'hostSha256',
                'launcherSha256', 'windowsSha256'):
        check(f[key] == old[key])
    check(f['generation'] == 'ui-9a9bac9b5b2740488a7a0c3dcd03832f')
    reports = S.parent.parent/f['generation']/'synthetic/reports'
    prev = read(old['launchFile'], old['launchSha256'])
    current = read(f['launchFile'], f['launchSha256'])
    check(Path(f['launchFile']).parent == reports and f['launchFile'] != old['launchFile'])
    check(prev['initialReviewFile'] != current['initialReviewFile'] and prev['initialPin'] != current['initialPin'])
    check(all(current[k] == v for k,v in prev.items() if k not in ('initialReviewFile','initialPin')))
    previous = read(prev['initialReviewFile'], prev['initialPin'])
    updated = read(current['initialReviewFile'], current['initialPin'])
    for k in ('system','oid','postgresId','qaPlanSha256','engineId','backendImage','witness',
              'networkId','volumeIdentity','fixtureSha256','operatorSha256'):
        check(updated[k] == previous[k])
    check(previous['manifest']['sha256']==updated['manifest']['sha256'])
    # Each independent preparation generates a fresh synthetic business login.
    check(previous['passwordSha256'] != updated['passwordSha256'])
    for item, instruction in ((previous,prev), (updated,current)):
        credential = Path(item['passwordFile'])
        check(credential.parent == Path(instruction['initialReviewFile']).parent)
        token = content(credential)
        check(sha(token)==item['passwordSha256'] and re.fullmatch(rb'[A-Za-z0-9_-]{32,72}',token.strip()))
    physical = updated['physical']
    check(physical['sha256'] != previous['physical']['sha256'])
    obs = read(physical['file'], physical['sha256'])
    check(obs['sufficient'] is True and previous['physical']['file'] != physical['file'])
    check(old['issuedAt'] < obs['observedAt'] <= f['issuedAt'])
    check(f['deadline'] <= obs['observedAt'] + 900000)
    fd9 = read(reports.parent/'fd9/owner.json', '88a198b822ae42334a9135f872257302267dae3105cae61295fd53bca96687a1')
    check(fd9['pid']==155881 and str(fd9['birth'])=='2872890' and fd9['fd']==9)
    check(fd9['at'] <= obs['observedAt'])
    def guard():
        for name in ('prefix-439.json', 'synthetic-handoff'):
            check(not os.path.lexists(reports/name))
        check(f['lockPid']==155881 and f['lockBirth']=='2872890')
        owner = Path('/proc',str(f['lockPid']))
        check((owner/'stat').read_text().rsplit(')',1)[1].split()[19] == f['lockBirth'])
        check(os.readlink(owner/'ns/mnt') == os.readlink('/proc/self/ns/mnt'))
        check(os.readlink(owner/'ns/net') == 'net:[4026532866]')
        lock = Path('/opt/sabalanerp/.deploy-state/deployment.lock')
        check(lock.resolve()==lock and lock.stat().st_ino==401362 and (owner/'fd/9').samefile(lock))
        check(re.search(r'FLOCK\s+ADVISORY\s+WRITE\s+155881\s+07:02:401362 0 EOF', (owner/'fdinfo/9').read_text()))
        remote = Path('/srv/sabalanerp-qa/remote')
        plan = read(reports.parent/'bootstrap-target.json', f['planSha256'])
        check(plan['backupHost'] != plan['productionBackupHost'])
        source = 'sabalan-qa-backup@'+plan['backupHost']+':/checkpoints'
        check(re.fullmatch(r'sabalan-qa-backup@[A-Za-z0-9.-]+:/checkpoints', source))
        check(f['remoteDevice'] not in (177, 200))
        for pid in ('self', str(f['lockPid']), '144310'):
            lines = (Path('/proc')/pid/'mountinfo').read_text().splitlines()
            mounts = [r.split() for r in lines if r.split()[4] == str(remote)]
            check(len(mounts) == 1)
            row = mounts[0]
            check(int(row[0]) == f['remoteMountId'] and row[2] == '0:'+str(f['remoteDevice']))
            check(row[3] == '/' and {'rw','nosuid','nodev','noexec'} <= set(row[5].split(',')))
            check(row[-3:-1] == ['fuse.sshfs',source])
            check({'default_permissions','allow_other','rw'} <= set(row[-1].split(',')))
            for old_id, dev in [('1266','0:177'),('1388','0:200'),('1454','0:200')]:
                saved = [r.split() for r in lines if r.split()[0]==old_id]
                check(len(saved)==1 and saved[0][2]==dev and saved[0][-3:-1]==['fuse.sshfs',source])
                check('ro' in saved[0][5].split(',') and saved[0][4]!=str(remote))
        check(remote.stat().st_ino==1 and remote.stat().st_mode & 0o777==0o700)
        for path in (remote,remote/'inquiry-retirement'):
            st = path.lstat()
            check(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and st.st_mode & 0o700 == 0o700)
            check(st.st_dev == f['remoteDevice'] and not (os.statvfs(path).f_flag & os.ST_RDONLY))
    guard()
    check(f['format'] == 'held-ui-empty-engine-freeze/v1' and f['releaseAdmission'] is False
          and f['seedAuthorized'] is False and f['independentReview'] is True)
    check(f['operatorSha256'] == sha(content(Path(__file__))))
    startup = read(CLAIM/'start.json', f['startup'])
    check(startup['newGeneration'] == f['generation'] and startup['reservation'] == f['reservation'])
    check(re.fullmatch('ui-[0-9a-f]{32}', f['generation']) and f['generation'] != S.parent.name)
    check(not os.path.lexists(CLAIM/'engine-exit.json') and not os.path.lexists(CLAIM/'hold.json'))
    base = S.parent.parent/f['generation']
    daemon = read(base/'daemon.json', f['daemon'])
    check(daemon['mount'] == startup['mount'] == os.readlink('/proc/self/ns/mnt'))
    check(daemon['net'] == os.readlink('/proc/self/ns/net') == 'net:[4026532866]')
    for record in (daemon,startup):
        proc = Path('/proc',str(record['pid']))
        check((proc/'stat').read_text().rsplit(')',1)[1].split()[19] == str(record['birth']))
        check(os.readlink(proc/'ns/mnt') == daemon['mount'])
    proc = Path('/proc',str(startup['pid']))
    check(sha((proc/'cmdline').read_bytes()) == startup['commandSha256'])
    fd = str(startup['generationFd'])
    check((proc/'fd'/fd).samefile(S.parent.parent/'edge-generation.lock'))
    check(re.search(r'FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+08:70:1254280 0 EOF', (proc/'fdinfo'/fd).read_text()))
    launch = read(f['launchFile'], f['launchSha256'])
    check(launch['format'] == 'sabalan-synthetic-handoff/v1' and 'recovery' not in launch)
    initial = read(launch['initialReviewFile'], launch['initialPin'])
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
    target = source('synthetic-maintenance-target.mjs').decode('utf8')
    for key, value in [('image',f['image']), ('review.controlInput.sha256',f['controlInputSha256'])]:
        check(re.search(r"assert\.equal\(\s*"+re.escape(key)+r"\s*,\s*['\"]"+value+r"['\"]\s*[,)]", target))
    check(startup['at'] < f['issuedAt'] <= time.time_ns()//1000000 < f['deadline'] <= f['issuedAt']+900000)
    guard()
    print('HELD_UI_REFROZEN', pin, flush=True)


if __name__ == '__main__':
    try:
        check(len(sys.argv) == 2)
        freeze(sys.argv[1])
    except Exception as exc:
        sys.exit('HELD_UI_FREEZE_REFUSED:'+type(exc).__name__)
