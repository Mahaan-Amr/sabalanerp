"""Receive the detached 64cb UI generation lock only. Never boot, unlock or signal."""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import select
import signal
import stat
import sys
import time

ROOT = Path('/srv/sabalanerp-qa')
OLD = 'ui-64cb7491bd874964ab705bfaed0c321c'
S = ROOT/OLD/'synthetic'
OUT = S/'offline-custody-once'
IN = S/'vault-review'
CLAIM = S/'generation-transfer-once'
OP = 'deploy-20261224T132441Z-2d38b52d72d6e166-release'
LOCK = ROOT/'edge-generation.lock'
SOURCE = Path('/mnt/c/Users/PC/sabalanerp-qa-64cb7491bd874964ab705bfaed0c321c/data.ext4')
RAW = '23d9dd9970c9e947eec8fb981b5ca457e72ee1f6f9bdafd77baf723018a71e2b'
DETACHED = '41229e70a39fced2ebcfdc0b0d398609e2cace7db0b07c4a16164f28fc9b423b'
READY = '6184473480befdbb162bf22844109c509a7b9eea23f442d28ea5bc451f74a70c'
V2 = '4244ecbb9bfe2ee54ca09e8463b5e4f687bca7e84ad5a4c57e22be1f1d934a37'
BLUE = 'f0957f6366df809c5e1ef52571d3385f98a383c9'
GREEN = '7a8806c6a1e0cca6137e7e06a590d354b7e0ab545aac8066142506c6953ae9f9'
CONTROL = 'e72a3a787cd6da728c258d319057d8b2c5b06574'
PAYLOAD = 'ba22f06c6b670f8af2c8595ff31f2c855131fab17af3f4351b655e29ad00c355'
HOLDER = Path('/proc/142890')
SIZE = 11 * 1024**3


def check(ok):
    if not ok:
        raise ValueError('generation custody')


def now():
    return time.time_ns() // 1000000


def sha(data):
    return hashlib.sha256(data).hexdigest()


def directory(path):
    st = path.lstat()
    check(path.resolve() == path and stat.S_ISDIR(st.st_mode) and st.st_uid == 0
          and stat.S_IMODE(st.st_mode) == 0o700 and st.st_dev == os.makedev(8, 112))


def raw(path, pin):
    check(re.fullmatch('[a-f0-9]{64}', pin) and path.resolve() == path and path.is_relative_to(S))
    st = path.lstat()
    check(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1 and
          stat.S_IMODE(st.st_mode) == 0o400 and 0 < st.st_size <= 65536 and st.st_dev == os.makedev(8, 112))
    data = path.read_bytes()
    check(sha(data) == pin)
    return data


def obj(path, pin):
    item = json.loads(raw(path, pin))
    check(item['releaseAdmission'] is False)
    return item


def sync(path):
    fd = os.open(path, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def seal(name, **fields):
    data = json.dumps(dict(fields, operation=OP, generation=OLD, at=now(), releaseAdmission=False,
                           releaseGeneration=False, engineAuthorized=False, deletionAuthorized=False),
                      sort_keys=True, separators=(',', ':')).encode()+b'\n'
    f = CLAIM/name
    with f.open('xb') as stream:
        os.fchmod(stream.fileno(), 0o400)
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    sync(CLAIM)
    check(raw(f, sha(data)) == data)
    return sha(data)


def proof(ref):
    path = Path(ref['file'])
    check(set(ref) == {'file', 'sha256'} and path.parent == IN and re.fullmatch('[a-z0-9-]+[.]json', path.name))
    return obj(path, ref['sha256'])


def vault(refs):
    check(set(refs) == {'shutdown', 'measurement', 'admission', 'commit', 'readback'})
    check(len({ref['file'] for ref in refs.values()}) == 5)
    shutdown, measure, admit, commit, receipt = [proof(refs[k]) for k in
                                               ('shutdown', 'measurement', 'admission', 'commit', 'readback')]
    check(shutdown['format'] == 'isolated-ui-shutdown/v1' and shutdown['shutdownSha256'] == DETACHED)
    for k in ('rollbackVerified', 'engineStopped', 'unmounted', 'detached', 'cleanShutdown',
              'noActiveOperation', 'holdsPreserved', 'independentReview'):
        check(shutdown[k] is True)
    for item in (shutdown, measure, receipt):
        check(item['generation'] == OLD and item['outcome'] == 'rolled-back' and item['rawBytes'] == SIZE)
    check(measure['format'] == 'isolated-ui-measure/v1' and measure['frames'] == 2816)
    check(obj(OUT/'detached.json', DETACHED)['at'] <= shutdown['observedAt'] <= admit['observedAt'] <= now())
    check(measure['rawSha256'] == shutdown['rawSha256'] == receipt['readbackSha256'] == RAW)
    check(measure['shutdown'] == admit['shutdown'] == refs['shutdown']['sha256'])
    check(admit['format'] == 'isolated-ui-admission/v1' and admit['generation'] == OLD)
    for k in ('originalStillDetached', 'noActiveOperation', 'holdsPreserved', 'independentReview',
              'referenceAware', 'exclusiveWindow'):
        check(admit[k] is True)
    remote = commit['remote']
    req = remote['request']
    check(remote['releaseAdmission'] is False and receipt['custodyReleased'] is False)
    check(receipt['format'] == 'isolated-ui-readback/v1' and receipt['commit'] == refs['commit']['sha256'])
    check(receipt['admission'] == req['admission'] == refs['admission']['sha256'])
    check(receipt['measurement'] == req['measurement'] == admit['measurement'] == refs['measurement']['sha256'])
    check(req['shutdown'] == measure['shutdown'] and req['observedAt'] == admit['observedAt'])
    check(re.fullmatch('[a-f0-9]{32}', req['id']) and req['id'] == receipt['id'] == measure['id'] == admit['id'])
    check(0 < req['bytes'] == measure['bytes'] == receipt['bytes'] <= 12*1024**3)
    check(re.fullmatch('[a-f0-9]{64}', commit['keyPin']) and re.fullmatch('[a-f0-9]{64}', remote['sha256']))
    check(remote['sha256'] == receipt['archiveSha256'])
    for k in ('production', 'qa'):
        gate = admit[k]
        check(gate['ok'] is True and gate['sufficient'] is True and gate.get('releaseAdmission', False) is False)
        check(re.fullmatch('[a-f0-9]{64}', gate['pin']) and 0 < req[k] == gate['requiredBytes'])
        check(0 <= admit['observedAt'] - gate['observedAt'] < 900000)
    floor = max(req['production'], 5000000000) + max(req['qa'], 1000000000) + 1024**3 + 16*1024**2
    check(min(admit[k]['availableBytes'] for k in ('production', 'qa')) > floor + req['bytes'])
    return receipt


def locked(path, info):
    st = path.stat()
    check(os.path.samestat(st, LOCK.lstat()) and stat.S_ISREG(st.st_mode))
    check((st.st_dev, st.st_ino, st.st_uid, st.st_nlink, stat.S_IMODE(st.st_mode)) ==
          (os.makedev(8, 112), 1254280, 0, 1, 0o600))
    check(re.search(r'^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+08:70:1254280 0 EOF$',
                    info.read_text(), re.M))


def held(handle, *, reclaimed=False):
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
    if reclaimed:
        check(not os.path.lexists(SOURCE))
    else:
        st = SOURCE.lstat()
        check(SOURCE.resolve() == SOURCE and stat.S_ISREG(st.st_mode) and st.st_nlink == 1
              and st.st_ino == 4503599627403882 and st.st_size == SIZE)
    check(not any(p.read_text().strip() == str(SOURCE) for p in Path('/sys/class/block').glob('loop*/loop/backing_file')))
    for p in Path('/proc').glob('[0-9]*'):
        try:
            name = (p/'comm').read_text().strip()
            check(name not in ('dockerd','containerd') and not name.startswith('containerd-shim'))
            check(not any(line.split()[2] == '7:2' for line in (p/'mountinfo').read_text().splitlines()))
        except (FileNotFoundError, ProcessLookupError):
            check(not p.exists())


def authority(name, pin, action, operator):
    g = obj(IN/name, pin)
    check(g['format'] == 'held-ui-generation-transfer/v1' and g['operation'] == OP and g['generation'] == OLD)
    check(g['operatorSha256'] == operator and g['action'] == action and g['detachedSha256'] == DETACHED)
    check(re.fullmatch('[a-f0-9]{64}', g['nonce']))
    check(type(g['issuedAt']) is type(g['deadline']) is int
          and now()-300000 < g['issuedAt'] <= now() < g['deadline'] <= g['issuedAt']+300000)
    for k in ('independentReview','exclusiveWindow','holdsPreserved','durableKeyVerified',
              'vaultReadbackVerified','originalPreserved','capacityReviewed','referenceAware',
              'safety452Preserved','restored439Preserved'):
        check(g[k] is True)
    for k in ('releaseGeneration','engineAuthorized','deletionAuthorized','retry','signalAuthorized'):
        check(g[k] is False)
    return g


def inventory(pin):
    evidence = []
    for path in OUT.iterdir():
        check(re.fullmatch('[a-z0-9-]+[.]json', path.name))
        st = path.lstat()
        check(stat.S_ISREG(st.st_mode) and st.st_size <= 65536)
        digest = sha(path.read_bytes())
        check(obj(path, digest)['operation'] == OP)
        evidence.append(path.name+':'+digest)
    check(len(evidence) == 26 and pin == sha('\n'.join(sorted(evidence)).encode()))


def receive(pin):
    os.umask(0o077)
    check(sys.flags.isolated and sys.dont_write_bytecode and sys.platform == 'linux' and os.uname().machine == 'x86_64')
    check(os.getuid() == os.geteuid() == os.getgid() == os.getegid() == 0)
    check(os.environ.get('WSL_DISTRO_NAME') == 'sabalanerp-qa' and Path.cwd() == S)
    check([(Path('/proc/self/ns')/k).stat().st_ino for k in ('mnt','net','pid')] ==
          [4026532848,4026531833,4026532850])
    check(sha(Path('/proc/sys/kernel/random/boot_id').read_bytes()) ==
          'c89c6f577a9106f0c8eb6abb752de6f5d901c2fa47ddcb9cbefbeb09552feb40')
    for path in (S, OUT, IN):
        directory(path)
    check(Path(__file__) == S/'held_ui_transfer.py' and not os.path.lexists(CLAIM))
    operator = sha(Path(__file__).read_bytes())
    raw(Path(__file__), operator)
    g = authority('receive.json', pin, 'RECEIVE_SHARED_DESCRIPTION_ONCE', operator)
    inventory(g['offlineEvidenceSha256'])
    check(g['issuedAt'] > obj(OUT/'detached.json', DETACHED)['at'])
    check(g['blue'] == BLUE and g['greenManifest'] == GREEN and g['controlCommit'] == CONTROL
          and g['controlPayload'] == PAYLOAD)
    check(re.fullmatch('[a-f0-9]{64}', g['reservation']) and g['reservation'] != g['nonce'])
    check(g['vaultClientSha256'] == 'c683c50abb0c3c77899a74f113ea34dde30595bcd8d3ca6ba9ce1024559e5159')
    check(re.fullmatch('[a-f0-9]{64}', g['referenceReviewSha256']))
    check(g['backingBytes'] == SIZE and g['originalPlanSha256'] ==
          '33a788b2be6cd2b85d0f4049302f477a84778114d7ad36e73b8a50c3b1abdad0')
    receipt = vault(g['vault'])
    handle = os.pidfd_open(142890)
    held(handle)
    fn = ctypes.CDLL(None, use_errno=True).pidfd_getfd
    fn.argtypes = (ctypes.c_int, ctypes.c_int, ctypes.c_uint)
    fn.restype = ctypes.c_int
    fd = fn(handle, 11, 0)
    check(fd >= 3 and not os.get_inheritable(fd))

    def verify():
        held(handle)
        inventory(g['offlineEvidenceSha256'])
        locked(Path('/proc/self/fd')/str(fd), Path('/proc/self/fdinfo')/str(fd))

    verify()
    check(g == authority('receive.json', pin, 'RECEIVE_SHARED_DESCRIPTION_ONCE', operator))
    for sig in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, signal.SIG_IGN)
    CLAIM.mkdir(mode=0o700)
    try:
        sync(S)
        me = Path('/proc/self')
        ready = seal('ready.json', authorization=pin, operatorSha256=operator, previousPid=142890,
                     previousFd=11, pid=os.getpid(), birth=(me/'stat').read_text().rsplit(')',1)[1].split()[19],
                     commandSha256=sha((me/'cmdline').read_bytes()), generationFd=fd, reservation=g['reservation'],
                     detachedSha256=DETACHED, readback=g['vault']['readback']['sha256'],
                     archiveSha256=receipt['archiveSha256'], rawSha256=RAW)
        print('HELD_UI_RECEIVER_READY', ready, flush=True)
        line = b''
        while len(line) < 65:
            check(select.select([sys.stdin], [], [], max(0,(g['deadline']-now())/1000))[0])
            chunk = os.read(sys.stdin.fileno(), 65-len(line))
            check(chunk)
            line += chunk
        check(re.fullmatch(b'[0-9a-f]{64}\n', line))
        second = line[:-1].decode('ascii')
        grant = authority('accept.json', second, 'ASSUME_DETACHED_CUSTODY_KEEP_ESCROW', operator)
        check(grant['receiveSha256'] == pin and grant['readySha256'] == ready and grant['reservation'] == g['reservation'])
        check(grant['nonce'] != g['nonce'] and grant['passiveEscrowApproved'] is True
              and grant['bothDescriptionsVerified'] is True)
        check(obj(CLAIM/'ready.json', ready)['at'] < grant['issuedAt'] and grant['deadline'] <= g['deadline'])
        check(vault(g['vault']) == receipt)
        verify()
        check(g == authority('receive.json', pin, 'RECEIVE_SHARED_DESCRIPTION_ONCE', operator))
        check(grant == authority('accept.json', second, 'ASSUME_DETACHED_CUSTODY_KEEP_ESCROW', operator))
        accepted = seal('custody.json', authorization=second, readySha256=ready, reservation=g['reservation'],
                        generationHeld=True, passiveEscrow=True, priorGenerationReleased=False,
                        rawSha256=RAW, restoredOid=73877, safetyOid=16384)
        print('HELD_UI_CUSTODY_ACCEPTED', accepted, flush=True)
    except BaseException as e:
        seal('hold.json', error=type(e).__name__)
        print('HELD_UI_TRANSFER_HOLD', file=sys.stderr, flush=True)
    finally:
        while True:
            signal.pause()


if __name__ == '__main__':
    try:
        check(len(sys.argv) == 2)
        receive(sys.argv[1])
    except Exception as exc:
        sys.exit('HELD_UI_TRANSFER_REFUSED:'+type(exc).__name__)
