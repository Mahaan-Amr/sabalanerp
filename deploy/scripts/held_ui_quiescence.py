"""One held UI generation only. Independent review, then separate custody approval."""
import ctypes
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import select
import signal
import stat
import subprocess
import sys
import time

BASE = Path('/srv/sabalanerp-qa/ui-64cb7491bd874964ab705bfaed0c321c')
S = BASE / 'synthetic'
R = S / 'reports'
OUT = S / 'offline-custody-once'
MOUNT = BASE / 'filesystem'
GUEST = S / 'prelease-guest'
DISK = Path('/mnt/c/Users/PC/sabalanerp-qa-64cb7491bd874964ab705bfaed0c321c/data.ext4')
SYS = Path('/sys/class/block/loop2')
DEVICE = os.makedev(7, 2)
VOLUMES = Path('/var/lib/docker/volumes')
COORD = VOLUMES / 'sabalanerp_recovery_coordination/_data'
PGDATA = VOLUMES / 'sabalanerp_postgres_data/_data'
OP = 'deploy-20261224T132441Z-2d38b52d72d6e166-release'
STATE = Path('/opt/sabalanerp/.deploy-state')
ATTEMPT = STATE / ('seed-rollback-' + OP)
ENGINE = '4887ff3b-4889-48d0-9c36-44efbf456917'
PG = '9f3822ff72bf13fd42ff2a6695d990ff18cba1ec73e6b2291ef88ae3b649ccc6'
PACKAGE = '30c1cf4fb90e701f13b559213134d59f08d1f1f7a951d319860e41c680780226'
PINS = {
    BASE/'private-cgroup2/daemon.json': '7c53150bfb9da3e7193aa135cab33e6803f441c0fb87e6cef361298863fd271d',
    BASE/'mapped-checkpoints/receipt.json': 'fef6801ff11570edc9a8aac8ddefd11d5cbab08be818b60a7569d4093e69da6e',
    S/'fd9/owner.json': 'b2f58da0eea70b77bd09fd8cbe2a82fa885e88045875bc2ce13f19559afb6914',
    ATTEMPT/'hold.json': '0b07bf850c722f88d1c4adc6a2c4235f533e7b88d4792f95c5e6f6075d1a57e5',
    ATTEMPT/'authority.json': '7e9d361fb83202231f76a533bbca015c10776e3670775df6a93bc50034d849a6',
    ATTEMPT/'intent.json': 'bda853cc81500b0a77cb1e8f591f4fdd12a885306c1d0d40de8e43da99ad81d3',
    STATE/('synthetic-'+OP+'.json'): '1078f892f99571a2c23dbb5ab1e105de8b42cd18ea62ece704bd5ae82d518c64',
    STATE/('native-accounting-grant-'+OP+'.json'): '4ac3bc1a6ffa930620e37ada0ea53f5899cf26b05b7299062f30cbe6691945e8',
    ATTEMPT/'active-deployment.jsonl': '73746068f1c180be78fe6dc21bc166563ebb92664b6470d13b340d4dbc12a8fe',
    ATTEMPT/'active-deployment-session.json': '667894dd6c891a02f63d0d3758e5d5536211f281cec93dc2e8787b5a6595e790',
    R/'active-deployment.jsonl': 'b9e5327ac7d0d34fbcf25cbee89fbab9a9835308a9586879665bc8d2b6044111',
    R/'active-deployment-session.json': '7140c22890a35d62bfb71006164d277bc4d559d3f2efa7393d6a6156ceb41f25',
    COORD/'deployment-maintenance.json': '86333a25c41970f6995bf3d62aa9897006cfd8ab0034515b0d65d8265289620b',
    COORD/'pending-restore.json': 'e76c699f68c9e2b9394bf7be8ade27646c54aa505a3210226a8e37d4fd0ca45e',
    COORD/'deployment-checkpoint.json': '12797d575ecc67f7cb309cb8f5baa881a928beafdd30d27bfed349b0b9bde882',
    VOLUMES/('sabalanerp_backend_recovery/_data/packages/'+OP+'.sabrec'): PACKAGE,
}


def require(ok):
    if not ok:
        raise RuntimeError('custody boundary')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def now():
    return time.time_ns() // 1000000


def canonical(obj):
    return json.dumps(obj, sort_keys=True, separators=(',', ':')).encode() + b'\n'


def private(path, pin):
    require(path.is_absolute() and path.is_relative_to(S) and path.resolve() == path)
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1
            and stat.S_IMODE(st.st_mode) == 0o400 and 0 < st.st_size <= 65536)
    data = path.read_bytes()
    require(sha(data) == pin)
    return data


def seal(name, data):
    raw = canonical(dict(data, at=now(), operation=OP, releaseAdmission=False, retry=False))
    with (OUT/name).open('xb') as f:
        os.fchmod(f.fileno(), 0o400)
        f.write(raw)
        f.flush()
        os.fsync(f.fileno())
    fd = os.open(OUT, os.O_DIRECTORY | os.O_NOFOLLOW)
    os.fsync(fd)
    os.close(fd)
    require(private(OUT/name, sha(raw)) == raw)
    return sha(raw)


def review(path, pin):
    approval = json.loads(private(path, pin))
    require(approval['format'] == 'sabalan-held-ui-offline-authorization/v1'
            and approval['operation'] == OP and approval['generation'] == BASE.name
            and approval['action'] == 'QUIESCE_TRANSFER_DETACH_ONCE_HOLD'
            and approval['operatorSha256'] == sha(Path(__file__).read_bytes()))
    for flag in ('preserveSafety', 'preserveMaintenance', 'preserveEvidence', 'transferBothLocks',
                 'independentReconciliation', 'exclusiveWindow', 'localSixVerified', 'capacityVerified'):
        require(approval[flag] is True)
    for flag in ('releaseAdmission', 'delete', 'replay', 'releaseGeneration'):
        require(approval[flag] is False)
    for field in ('nonce', 'capacitySha256', 'localSixSha256'):
        require(re.fullmatch('[a-f0-9]{64}', approval[field]))
    capacity = json.loads(private(Path(approval['capacityFile']), approval['capacitySha256']))
    require(capacity['format'] == 'held-ui-capacity/v1' and capacity['operation'] == OP
            and capacity['releaseAdmission'] is False and capacity['sufficient'] is True
            and 0 <= now() - capacity['observedAt'] < 900000)
    for key in ('local', 'forecast', 'independent'):
        gate = capacity[key]
        require(gate['sufficient'] is True and gate['availableBytes'] >= gate['requiredBytes'] > 0)
    physical = capacity['physical']
    require(physical['qaPlanSha256'] == '33a788b2be6cd2b85d0f4049302f477a84778114d7ad36e73b8a50c3b1abdad0')
    require(physical['witness'] == 'ui' and physical['backing']['path'] == str(DISK)
            and physical['backing']['privateAcl'] is True and physical['backing']['bytes'] == 11*1024**3
            and physical['cFree'] >= 4*1024**3 and physical['dFree'] >= 4*1024**3
            and physical['observedAt'] == capacity['observedAt'])
    records = []
    for key in ('first', 'second', 'verdict', 'decision'):
        ref = approval[key]
        require(set(ref) == {'file', 'sha256'})
        require(Path(ref['file']).parent == S/'custody-observations')
        raw = private(Path(ref['file']), ref['sha256'])
        item = json.loads(raw)
        require(item['operation'] == OP and item['releaseAdmission'] is False)
        if key != 'decision':
            require(canonical(item) == raw and type(item['observedAt']) is int)
        records.append(item)
    first, second, result, decision = records
    require(result['operatorSha256'] == 'eaf91a5a735e7b3ac686e5b536c99bf0e0223ca532367b709c4815e003b554b7'
            and result['evidenceSha256'] == 'cf2c84da835733ee22dc01f357c2876359a731c3782ba3be2f280f3431a967ab')
    require(decision['format'] == 'sabalan-ui-custody-decision/v1'
            and decision['action'] == 'RECONCILE_HELD_CUSTODY_ONLY' and decision['shutdownAuthorized'] is False
            and decision['stateSha256'] == result['stateSha256']
            and decision['operatorSha256'] == result['operatorSha256']
            and decision['evidenceSha256'] == result['evidenceSha256']
            and decision['issuedAt'] <= result['observedAt'] <= now() < decision['deadline'] <= decision['issuedAt']+300000)
    for key, obs in [('first', first), ('second', second)]:
        require(decision[key]['observation'] == approval[key])
        request = decision[key]['request']
        require(Path(request['file']).parent == S/'custody-observations' and request['sha256'] == obs['requestSha256'])
        req = json.loads(private(Path(request['file']), request['sha256']))
        require(req['format'] == 'sabalan-ui-custody-request/v1' and req['operation'] == OP
                and req['releaseAdmission'] is False and req['shutdownAuthorized'] is False
                and req['nonce'] == obs['nonce'] and req['evidenceSha256'] == result['evidenceSha256']
                and req['operatorSha256'] == result['operatorSha256']
                and req['issuedAt'] <= obs['observedAt'] < decision['issuedAt']
                and now() < req['deadline'] <= req['issuedAt']+300000)
        require(obs['format'] == 'sabalan-ui-custody-observation/v1')
        for field in ('nonce', 'requestSha256'):
            require(re.fullmatch('[a-f0-9]{64}', obs[field]))
        for field in ('operatorSha256', 'stateSha256', 'evidenceSha256'):
            require(re.fullmatch('[a-f0-9]{64}', obs[field]) and obs[field] == result[field])
    require(len({first['nonce'], second['nonce'], approval['nonce'], decision['nonce']}) == 4
            and first['requestSha256'] != second['requestSha256'])
    require(result['format'] == 'sabalan-ui-custody-verdict/v1' and result['quiescent'] is True
            and result['holdPreserved'] is True and result['terminalPresent'] is False
            and result['shutdownAuthorized'] is False and result['firstSha256'] == approval['first']['sha256']
            and result['secondSha256'] == approval['second']['sha256']
            and result['decisionSha256'] == approval['decision']['sha256']
            and re.fullmatch('[a-f0-9]{64}', result['decisionSha256']))
    require(type(approval['issuedAt']) is int and type(approval['deadline']) is int
            and first['observedAt'] + 10000 <= second['observedAt'] <= result['observedAt']
            < approval['issuedAt'] <= now() < approval['deadline'] <= approval['issuedAt'] + 1200000
            and result['observedAt'] - first['observedAt'] <= 300000
            and result['observedAt'] - second['observedAt'] <= 120000)
    return approval


def evidence():
    for path, pin in PINS.items():
        require(path.resolve() == path and path.is_file() and sha(path.read_bytes()) == pin)
    require(not os.path.lexists(ATTEMPT/'terminal.json'))
    for path in (STATE/('synthetic-'+OP+'.json'), STATE/('native-accounting-grant-'+OP+'.json'),
                 COORD/'deployment-checkpoint.json', COORD/'deployment-maintenance.json'):
        require(sha((ATTEMPT/path.name).read_bytes()) == PINS[path])
    payload = VOLUMES/('sabalanerp_backend_recovery/_data/work/restore-rollback-'+OP+'-OgQ0hJ/payload')
    components = json.loads((COORD/'deployment-checkpoint.json').read_bytes())['manifest']['components']
    require(len(components) == 4)
    for row in components:
        file = payload/row['path']
        require(file.is_relative_to(payload) and file.resolve() == file and file.is_file()
                and file.stat().st_size == row['size'] and sha(file.read_bytes()) == row['sha256'])
    require(json.loads((R/'active-deployment.jsonl').read_bytes().splitlines()[-1])['hash'] ==
            'e857722548cfab2526d75fbfffe571e1e76265396306ca28c458876214c40e02')
    for oid, ino in [('73877', 157936), ('16384', 157594)]:
        path = PGDATA/'base'/oid
        require(path.is_dir() and path.resolve() == path and path.stat().st_ino == ino)
    lock = COORD/'deployment-runtime-control.lock'
    st = lock.lstat()
    require(st.st_dev == DEVICE and st.st_ino == 158224 and st.st_size == 0 and stat.S_ISREG(st.st_mode))
    require('07:02:158224 ' not in Path('/proc/locks').read_text())


def process(pid, birth, exe, namespace, network):
    proc = Path('/proc')/str(pid)
    require(proc.stat().st_uid == 0 and os.readlink(proc/'exe') == exe)
    require((proc/'stat').read_text().rsplit(')', 1)[1].split()[19] == str(birth))
    for key, ino in [('mnt', namespace), ('net', network), ('pid', 4026532850)]:
        require((proc/'ns'/key).stat().st_ino == ino)
    return proc


def locked(fd, device, inode):
    st = os.fstat(fd)
    require((st.st_dev, st.st_ino, st.st_uid, st.st_nlink) == (device, inode, 0, 1))
    require(stat.S_ISREG(st.st_mode) and stat.S_IMODE(st.st_mode) == 0o600)
    require(re.search(r'^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+\S+:' + str(inode)
                      + r'\s+0 EOF$', Path('/proc/self/fdinfo/'+str(fd)).read_text(), re.M))


def duplicate(handle, number):
    fn = ctypes.CDLL(None, use_errno=True).pidfd_getfd
    fn.argtypes = (ctypes.c_int, ctypes.c_int, ctypes.c_uint)
    fn.restype = ctypes.c_int
    fd = fn(handle, number, 0)
    require(fd >= 3)
    return fd


def wait_exit(handle, seconds):
    require(select.select([handle], [], [], seconds)[0])


def command(*args, timeout=60):
    return subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=timeout).stdout


def docker(*args, timeout=60):
    return command('/usr/bin/docker', '--host', 'unix:///run/docker.sock', *args, timeout=timeout)


def postgres():
    require(docker('info', '--format', '{{.ID}}').decode().strip() == ENGINE)
    require(docker('ps', '-aq', '--no-trunc').decode().split() == [PG])
    row, = json.loads(docker('inspect', PG))
    require(row['Id'] == PG and row['Name'] == '/sabalanerp-postgres-1'
            and row['Image'] == 'sha256:5fe8ca7fc662071188c30271cb870d1ce9a6ec4578c934b064697ae77a9241e1'
            and row['Config']['StopSignal'] == 'SIGINT' and row['HostConfig']['AutoRemove'] is False
            and row['HostConfig']['RestartPolicy']['Name'] == 'unless-stopped' and row['RestartCount'] == 0
            and row['State']['StartedAt'] == '2026-12-24T12:48:36.681226718Z'
            and row['State']['Pid'] == 62014 and row['State']['Health']['Status'] == 'healthy'
            and row['State']['Running'] and not row['State']['Paused'] and not row['State']['Restarting'])
    require([m['Name'] for m in row['Mounts'] if m['Type'] == 'volume'] == ['sabalanerp_postgres_data'])
    safety = json.loads((COORD/'pending-restore.json').read_bytes())['safetyDatabase']
    require(re.fullmatch('sabalan_safety_[a-f0-9]{12}', safety))
    query = f"""BEGIN READ ONLY;
    SELECT current_database()='sabalanerp_qa_road_legacy'
      AND EXISTS(SELECT FROM pg_database WHERE datname=current_database() AND oid=73877 AND datconnlimit=-1)
      AND EXISTS(SELECT FROM pg_database WHERE datname='{safety}' AND oid=16384 AND datconnlimit=0)
      AND NOT EXISTS(SELECT FROM pg_stat_activity WHERE datname IS NOT NULL AND pid<>pg_backend_pid())
      AND NOT EXISTS(SELECT FROM pg_locks WHERE locktype='advisory')
      AND NOT EXISTS(SELECT FROM pg_prepared_xacts) AND NOT EXISTS(SELECT FROM pg_replication_slots)
      AND (SELECT count(*)=439 AND bool_and(finished_at IS NOT NULL AND rolled_back_at IS NULL)
        AND encode(sha256(convert_to(string_agg(migration_name||':'||checksum,chr(10)
        ORDER BY migration_name COLLATE "C"),'UTF8')),'hex')='6af61eefc035a0e625ddffb53a005ea581082bcf47650582539d55fe974bdd60'
        FROM public._prisma_migrations)
      AND (SELECT count(*)=1 AND bool_and(id='{OP}' AND phase='ROLLED_BACK' AND "activeKey" IS NULL
        AND "completedAt" IS NOT NULL AND "checkpointJson"->>'checksum'='{PACKAGE}') FROM public.deployment_operations);
    ROLLBACK;"""
    require(docker('exec', PG, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-U', 'sabalan_qa_control',
                   '-d', 'sabalanerp_qa_road_legacy', '-c', query).strip() == b't')

# SHA-256 of exact mountinfo lines, excluding LF. No wildcard unmount.
MOUNTS = {
    830: '4ced417f2939f11f73b70812120167da2b10b2383e0cf2f695b3260fd8840a54',
    832: 'de8e2a7c1e099207d54503bd785e531dfd8e9d13b2ee7ed768d2033e74f77f53',
    833: 'a14c548da6a72c5d3b0acfd1e527e5c928d15ac2b3c934ff0ee61a3d3a3112f7',
    1180: 'a34fb0b2a3dd6ffcb324b09e819d531c6815dddffa89bcfaf68e3fc55a27368b',
    1185: 'e601268cc77524cc884b9e913988520682032190258b9892df9c5f219eac7895',
    1186: 'f635ad7f0ad356209aeef34f31a503dfa662cd61138fd22f57e17426a375437e',
    1187: '7c9c9824023064039f3eb1df7e096475aef095f07aa347ed07d71909a483e49f',
    1188: 'feed50a71e148353e2d245c021508847a7171b7e25cf9426854de5216b0e6ffd',
    1189: '10a64eaacbb412195c5ba6e5f9fae052c2e621fa8ee228ecde2c4af1d6a9fee4',
    1190: '71af3646ee051755f78c1fc115a11ecdef93acf5a656dd2a65a4a19298d45be1',
    1223: '9ad833eaf11e88501ffd5a928822455d9bc56aa8684f7192d0dd1c1bd44d3665',
    1224: '40624affd0cb2af76a9986a70ae3fcf3b725be5e7cd4561c1b5a108a03dbf840',
    1225: 'bbbdedd2a9b407bedb83c4f2a029a81f2bf7fb43cea45594962b8e9939670971',
    1226: '1d27c9707562d504caffcfa77ea900f8073db8ec96d3399de5121d73c24b46fb',
    1228: '167bc50d5fc1dbac264d459e09bd5005b2636e1d08758e76524be47c93c2ca6f',
    1229: 'be352d8bd86e78382a7958f4e9df6fa31f221efb6312760c003e183664067476',
    1275: '27557d3495e9c4930f42f2db707d09fc26b3b8cb1dfc82014ab4eec03f884657',
    1335: '2916931b9f39900a0706aefa1b85f9598842eb1d23b7cb3faeaff8676058193f',
    1336: '81acde2259d36be3484b7f407900ccb2ad6b7996053cb40ae5009a8a85bb100a',
    1351: 'dca44a55b0160a8368ce33366ff7db9e931840f137bc8034a79048a11e83fed9',
    1353: 'a9eefef8f0b05420da858b23a9c4984d93dee5ba5990ef382e02bc8aa428fa94',
    1355: '7ff748f232789b236a3bbcee36be61d4a84ec47275b91cfbe7bfe4da637c75c9',
    1356: '629a0fd1e77311e18aaaeb5fb83d6f09fabe9264205ea0e19fda272db965e3a7',
    1357: '858002a06efe1f712a0a8ff5cbe1edfb4683d7af81faf0519c558cbcc3c0e5e1',
    1376: 'b22547461fc0b2ddd25a38965454a505c113c947583f14787887eabe3d782c1e',
}
KEEP = {1188, 1189, 1190, 1223, 1224, 1225, 1353, 1376}
ORDER = [1336, 1180, 1229, 1228, 1226, 1357, 1356, 1355, 1351, 1335, 1275,
         1187, 1186, 1185, 833, 832, 830]


ROOTS = (1335, 1185)
OVERLAYS = {1180, 1336}
PRIVATE = {
    1335: 'b6279f9aedf796202b3b94b7180ccf525fd63d55f633b1617bfcbef390280484',
    1185: '942aa50f6044a366c0488ac4eb82f802b4808fae288a2495207267bc456e2c00',
}
PARENTS = {
    1298: '09bd9383d2f810b2597fc0798486fbcb28f4cd962bf74cd7c6c5e6ce5527cfdd',
    1375: 'e374c5f3d52d56a0917852336f6189ab30dbfd07bdb220b3460621afb568708c',
    1182: 'bbbbea8600c01e332871dcdeaf448d63fca93376a012a73e90c0be2bcad218f9',
}
PG_VIEWS = {
    1359: 'cff8ccc414fa31ee7d57561efc9e37057e6d67c2a91f7fc65b7653ccdab70702',
    1368: 'e4555e5f0a5c16e15d218330b101b01e63ef249fad82c6d6a19c45882d603b3e',
    1369: '192f235f7d148de6e5ce815e5ceac1347283dccf468bd64a0001c3086fc66390',
    1370: 'eb947c2867493f986a1b75a4a36a47e50ce3110f4ace4b94d8f03f1204d83896',
    1371: '0af3e510876a55267f00267051f8beb09863f5a1c2a9286fbe005d706604a0bd',
}


def topology(remaining, shared=frozenset()):
    require(shared <= remaining and shared <= set(ROOTS) | OVERLAYS)
    lines = Path('/proc/self/mountinfo').read_text().splitlines()
    rows = {int(line.split()[0]): line for line in lines}
    require(len(rows) == len(lines))
    for key, pin in PARENTS.items():
        require(sha(rows[key].encode()) == pin)
    for key in KEEP | remaining:
        pin = PRIVATE[key] if key in ROOTS and key not in shared else MOUNTS[key]
        require(key in rows and sha(rows[key].encode()) == pin)
    for key, line in rows.items():
        fields = line.split()
        if fields[2] in ('7:2', '0:187') or int(fields[1]) in ORDER:
            require(key in remaining)
        if key in ORDER:
            tags = ['shared:240' if key in ROOTS else 'shared:274'] if key in shared else []
            require(key in remaining and fields[6:fields.index('-')] == tags)
    return rows


def peer_graph(shared, running):
    remaining = set(ORDER) if running else set(ORDER) - OVERLAYS
    require(shared == set(ROOTS) | OVERLAYS if running else shared <= set(ROOTS))
    rows = topology(remaining, shared)
    if running:
        process(61991, 1512283, '/usr/bin/containerd-shim-runc-v2', 4026532942, 4026532866)
        p = Path('/proc/62014')
        require(p.stat().st_uid == 70 and os.readlink(p/'exe') == '/usr/local/bin/postgres')
        require((p/'stat').read_text().rsplit(')', 1)[1].split()[19] == '1512286')
        require([(p/'ns'/k).stat().st_ino for k in ('mnt', 'net', 'pid')] ==
                [4026532951, 4026532956, 4026532954])
    # Read each visible mount namespace from its own root. Never enter a peer.
    engine, pg = 4026532942, 4026532951
    views = {engine: rows.values()}
    if running:
        views[pg] = Path('/proc/62014/mountinfo').read_text().splitlines()
    referenced = set()
    for proc in Path('/proc').glob('[0-9]*'):
        try:
            ns = (proc/'ns/mnt').stat().st_ino
            require(ns != pg or running)
            if ns not in views:
                views[ns] = (proc/'mountinfo').read_text().splitlines()
            for task in (proc/'task').iterdir():
                try:
                    require((task/'ns/mnt').stat().st_ino == ns)
                except (FileNotFoundError, ProcessLookupError):
                    require(not task.exists())
            for fd in (proc/'fd').iterdir():
                try:
                    link = os.readlink(fd)
                except (FileNotFoundError, ProcessLookupError):
                    continue
                if match := re.fullmatch(r'mnt:\[(\d+)\]', link):
                    referenced.add(int(match[1]))
        except (FileNotFoundError, ProcessLookupError):
            require(not proc.exists())
    actual = {}
    for ns, lines in views.items():
        for line in lines:
            f = line.split()
            if ' - nsfs ' in line and (match := re.fullmatch(r'/?mnt:\[(\d+)\]', f[3])):
                referenced.add(int(match[1]))
            tags = f[6:f.index('-')]
            if (ns == engine and int(f[0]) in remaining) or f[2] in ('7:2', '0:187') or any(
                    re.fullmatch(r'(shared|master|propagate_from):(240|274)', t) for t in tags):
                key = ns, int(f[0])
                require(key not in actual)
                actual[key] = sha(line.encode())
    require(referenced <= views.keys())
    expected = {(engine, key): PRIVATE[key] if key in ROOTS and key not in shared else MOUNTS[key]
                for key in remaining}
    if running:
        expected.update({(pg, key): pin for key, pin in PG_VIEWS.items()})
    require(actual == expected)
    return rows


def isolation_grant(approval):
    ref = approval['isolation']
    require(set(ref) == {'file', 'sha256'} and Path(ref['file']).parent == S/'custody-observations')
    grant = json.loads(private(Path(ref['file']), ref['sha256']))
    require(canonical(grant) == canonical(dict(format='sabalan-held-ui-propagation/v1', operation=OP,
                          action='PRIVATE_GUEST_THEN_ENGINE_AFTER_CLEAN_STOP_ONCE',
                          operatorSha256=approval['operatorSha256'], generation=BASE.name,
                          verdictSha256=approval['verdict']['sha256'], nonce=approval['nonce'],
                          issuedAt=approval['issuedAt'], deadline=approval['deadline'],
                          roots=list(ROOTS), before=[MOUNTS[i] for i in ROOTS],
                          after=[PRIVATE[i] for i in ROOTS], recursive=False,
                          releaseAdmission=False, releaseGeneration=False, replay=False)))
    require(now() < grant['deadline'])
    return ref['sha256']


def isolate(approval, verify):
    # Linux mount_setattr(2), AT_EMPTY_PATH on the exact O_PATH mount FD.
    # No AT_RECURSIVE, no remount, no fallback to pathname-based mount.
    fn = ctypes.CDLL(None, use_errno=True).mount_setattr
    fn.argtypes = (ctypes.c_int, ctypes.c_char_p, ctypes.c_uint, ctypes.c_void_p, ctypes.c_size_t)
    fn.restype = ctypes.c_int
    attr = (ctypes.c_uint64 * 4)(0, 0, 1 << 18, 0)  # MS_PRIVATE
    shared = set(ROOTS)
    for key in ROOTS:
        verify()
        original()
        closed()
        disk()
        rows = peer_graph(shared, False)
        target = Path(rows[key].split()[4])
        require(target == (GUEST/'var/lib/docker' if key == 1335 else Path('/var/lib/docker')))
        require(target.resolve() == target)
        expected = rows[key].replace(' shared:240 - ', ' - ')
        require(sha(expected.encode()) == PRIVATE[key])
        fd = os.open(target, os.O_PATH | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            def bound():
                require(os.fstat(fd).st_dev == DEVICE and os.path.samestat(os.fstat(fd), target.stat()))
                require(re.search(r'^mnt_id:\s+' + str(key) + '$',
                                  Path('/proc/self/fdinfo/'+str(fd)).read_text(), re.M))
            bound()
            pin = isolation_grant(approval)
            seal('isolation-intent-'+str(key)+'.json', dict(mountId=key, isolation=pin,
                                                         before=MOUNTS[key], after=PRIVATE[key]))
            require(peer_graph(shared, False) == rows)
            verify()
            bound()
            require(now() < approval['deadline'])
            require(fn(fd, b'', 0x1000, ctypes.byref(attr), ctypes.sizeof(attr)) == 0)
            shared.remove(key)
            bound()
            require(peer_graph(shared, False) == {**rows, key: expected})
            verify()
            seal('isolated-'+str(key)+'.json', dict(mountId=key, isolation=pin,
                                                   before=MOUNTS[key], after=PRIVATE[key]))
        finally:
            os.close(fd)


def disk():
    info = DISK.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_ino == 4503599627403882 and DISK.resolve() == DISK
            and info.st_nlink == 1 and info.st_size == 11*1024**3)
    require((SYS/'loop/backing_file').read_text().strip() == str(DISK))
    for name, value in [('size', 23068672), ('loop/offset', 0), ('loop/sizelimit', 0), ('loop/autoclear', 0)]:
        require(int((SYS/name).read_text()) == value)
    require([p for p in SYS.parent.glob('loop*/loop/backing_file')
             if p.read_text().strip() == str(DISK)] == [SYS/'loop/backing_file'])


def other_views(allowed):
    seen = set()
    for process_dir in Path('/proc').glob('[0-9]*'):
        try:
            ns = (process_dir/'ns/mnt').stat().st_ino
            if ns in seen:
                continue
            lines = (process_dir/'mountinfo').read_text().splitlines()
            if any(line.split()[2] == '7:2' for line in lines):
                require(ns in allowed)
            seen.add(ns)
        except (FileNotFoundError, ProcessLookupError):
            require(not process_dir.exists())


def original():
    p = process(70336, 1551932, '/usr/bin/python3.12', 4026532848, 4026531833)
    require(sha((p/'cmdline').read_bytes()) == 'b8de1ee53fde20a5d42542b8d3f4c4f99eb4a3eae070cb187bca173dcfad2d8e')
    require(sha((p/'exe').read_bytes()) == '665275d9e92ca17f6d04903b20c235ff1071d121c0a920ce1e08b6f234c7091a')
    for num in ('3', '9'):
        require('FLOCK  ADVISORY  WRITE 70336 07:02:156487 0 EOF' in (p/'fdinfo'/num).read_text())
    require(not (p/'task/70336/children').read_text().strip())


def daemon():
    p = process(58705, 1464667, '/usr/bin/dockerd', 4026532942, 4026532866)
    require(sha((p/'cmdline').read_bytes()) == 'fba88a8a4702270ffeb3fee74dc20c0f566f6f258180c380e53c23b457af6367')
    require(sha((p/'exe').read_bytes()) == '237b0603cc24496c74433aeb32d70a16931ae7e015f183b8f3c7c7db83c72a5f')
    process(58675, 1464611, '/usr/bin/python3.12', 4026532942, 4026532866)
    process(58718, 1464669, '/usr/bin/containerd', 4026532942, 4026532866)
    require(stat.S_ISSOCK(Path('/run/docker.sock').lstat().st_mode))


def closed():
    evidence()
    require(not os.path.lexists(PGDATA/'postmaster.pid'))
    require(not Path('/proc/62014').exists() and not Path('/proc/61991').exists())
    require(not Path('/proc/58705').exists() and not Path('/proc/58718').exists())
    require(not Path('/proc/58675').exists())
    other_views({4026532942})


def stop_engine(handles):
    started = int(time.time())
    require(docker('stop', '--timeout=-1', PG, timeout=300).decode().strip() == PG)
    row, = json.loads(docker('inspect', PG))
    state = row['State']
    require(row['Id'] == PG and row['RestartCount'] == 0 and state['Status'] == 'exited'
            and state['ExitCode'] == 0 and not state['OOMKilled'] and not state['Error'] and not state['Running'])
    result = subprocess.run(['/usr/bin/docker', '--host', 'unix:///run/docker.sock', 'logs', '--since',
                             str(started), PG], stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=30)
    require(b'database system is shut down' in result.stdout + result.stderr)
    require(not os.path.lexists(PGDATA/'postmaster.pid') and not docker('ps', '-q').strip())
    wait_exit(handles[62014], 60)
    wait_exit(handles[61991], 60)
    evidence()
    seal('postgres.json', dict(container=PG, exitCode=0, finishedAt=state['FinishedAt'],
                               restoredOid='73877', safetyOid='16384'))
    daemon()
    signal.pidfd_send_signal(handles[58705], signal.SIGTERM)
    for pid in (58705, 58718, 58675):
        wait_exit(handles[pid], 120)
    closed()


def detach(generation):
    locked(generation, os.makedev(8, 112), 1254280)
    disk()
    other_views({4026532942})
    ids = {int(row.split()[0]) for row in Path('/proc/self/mountinfo').read_text().splitlines()}
    require(not ids & OVERLAYS)
    remaining = set(ORDER) - OVERLAYS
    peer_graph(set(), False)
    filesystem = os.open(MOUNT, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        require(os.fstat(filesystem).st_dev == DEVICE)
        require(ctypes.CDLL(None, use_errno=True).syncfs(filesystem) == 0)
    finally:
        os.close(filesystem)
    for key in ORDER:
        if key not in remaining:
            continue
        locked(generation, os.makedev(8, 112), 1254280)
        disk()
        fields = topology(remaining)[key].split()
        target = fields[4]
        require('\\' not in target and Path(target).resolve() == Path(target))
        fd = os.open(target, os.O_PATH | os.O_NOFOLLOW)
        try:
            require(re.search(r'^mnt_id:\s+' + str(key) + '$', Path('/proc/self/fdinfo/'+str(fd)).read_text(), re.M))
        finally:
            os.close(fd)
        command('/usr/bin/umount', '--internal-only', '--no-mtab', '--no-canonicalize', '--', target)
        remaining.remove(key)
        topology(remaining)
        seal('unmounted-'+str(key)+'.json', dict(mountId=key, line=PRIVATE.get(key, MOUNTS[key])))
    other_views(set())
    disk()
    for proc in Path('/proc').glob('[0-9]*'):
        try:
            for entry in (proc/'fd').iterdir():
                try:
                    st = entry.stat()
                except (FileNotFoundError, ProcessLookupError):
                    continue
                require(st.st_dev != DEVICE and not (stat.S_ISBLK(st.st_mode) and st.st_rdev == DEVICE))
        except (FileNotFoundError, ProcessLookupError):
            require(not proc.exists())
    # Open only the pinned block device. Recheck identity on the same descriptor.
    fd = os.open('/dev/loop2', os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        require(stat.S_ISBLK(info.st_mode) and info.st_rdev == DEVICE)
        disk()
        require(not list((SYS/'holders').iterdir()))
        fcntl.ioctl(fd, 0x4C01, 0)  # LOOP_CLR_FD
    finally:
        os.close(fd)
    for _ in range(50):
        if not (SYS/'loop/backing_file').exists():
            break
        time.sleep(0.1)
    require(not (SYS/'loop/backing_file').exists() and (not SYS.exists() or int((SYS/'size').read_text()) == 0))
    require(not any(p.read_text().strip() == str(DISK) for p in SYS.parent.glob('loop*/loop/backing_file')))
    other_views(set())
    topology(set())
    digest = hashlib.sha256()
    with DISK.open('rb') as stream:
        require(os.fstat(stream.fileno()).st_ino == 4503599627403882)
        while chunk := stream.read(4*1024**2):
            digest.update(chunk)
        require(stream.tell() == 11*1024**3)
    return digest.hexdigest()


def namespace(mount, network):
    require(sys.flags.isolated and sys.dont_write_bytecode and os.getuid() == os.geteuid() == 0
            and os.getgid() == os.getegid() == 0 and os.environ.get('WSL_DISTRO_NAME') == 'sabalanerp-qa')
    require(sha(Path('/proc/sys/kernel/random/boot_id').read_bytes()) ==
            'c89c6f577a9106f0c8eb6abb752de6f5d901c2fa47ddcb9cbefbeb09552feb40')
    for key, ino in [('mnt', mount), ('net', network), ('pid', 4026532850)]:
        require(Path('/proc/self/ns', key).stat().st_ino == ino)
    require(S.resolve() == S and S.stat().st_dev == os.makedev(8, 112) and S.stat().st_uid == 0
            and stat.S_IMODE(S.stat().st_mode) == 0o700 and Path.cwd() == S)
    require(Path(__file__).resolve() == S/'held_ui_quiescence_v2.py' and Path(__file__).stat().st_dev == S.stat().st_dev
            and Path(__file__).stat().st_uid == 0 and not Path(__file__).stat().st_mode & 0o022)
    os.umask(0o077)
    os.environ.clear()
    os.environ.update(PATH='/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL='C', HOME='/root')


def park():
    # Keep kernel custody on all exits after claiming, including failed shutdown.
    while True:
        signal.pause()


def retire_holder(path, pin):
    # This separate entry runs in the owner's own namespace after the coordinator
    # verifies both inherited descriptions and specifically approves the idle PID.
    namespace(4026532848, 4026531833)
    grant = json.loads(private(path, pin))
    ready = json.loads(private(OUT/'transfer-ready.json', grant['readySha256']))
    require(grant['format'] == 'sabalan-held-ui-lock-handoff/v1' and grant['operation'] == OP
            and grant['action'] == 'RETIRE_IDLE_OWNER_70336_ONCE' and grant['releaseAdmission'] is False
            and grant['releaseGeneration'] is False and grant['replay'] is False)
    require(ready['operation'] == OP and ready['operatorSha256'] == sha(Path(__file__).read_bytes())
            and ready['authorization'] == grant['authorization'] and ready['at'] < grant['issuedAt']
            <= now() < grant['deadline'] <= min(ready['deadline'], grant['issuedAt'] + 300000))
    require(not (OUT/'hold.json').exists())
    require(sha((OUT/'postgres.json').read_bytes()) == ready['stoppedSha256'])
    require(ready['isolatedSha256'] == [sha((OUT/('isolated-'+str(k)+'.json')).read_bytes()) for k in ROOTS])
    handle = os.pidfd_open(70336)
    original()
    child = process(ready['pid'], ready['birth'], '/usr/bin/python3.12', 4026532942, 4026532866)
    require(sha((child/'cmdline').read_bytes()) == ready['commandSha256'])
    for num, ino in [(9, 156487), (ready['generationFd'], 1254280)]:
        require((child/'fd'/str(num)).stat().st_ino == ino)
        require(re.search(r'^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+\S+\s+\S+:'
                          + str(ino) + ' 0 EOF$', (child/'fdinfo'/str(num)).read_text(), re.M))
    status = Path('/proc/70336/status').read_text()
    for field in ('SigIgn', 'SigCgt', 'SigBlk'):
        require(not int(re.search('^'+field+r':\s+([0-9a-f]+)$', status, re.M)[1], 16) & (1 << 14))
    require(Path('/proc/70336/wchan').read_text().strip() == 'hrtimer_nanosleep')
    require(not any(Path('/proc', str(p)).exists() for p in (58705, 58718, 58675, 62014, 61991)))
    seal('handoff-intent.json', dict(approval=pin, ready=grant['readySha256']))
    original()
    require(now() < grant['deadline'] and not (OUT/'hold.json').exists())
    signal.pidfd_send_signal(handle, signal.SIGTERM)
    wait_exit(handle, 20)
    seal('holder-exited.json', dict(approval=pin, ready=grant['readySha256']))


def supervise(path, pin):
    global phase
    namespace(4026532942, 4026532866)
    require(not os.path.lexists('/proc/self/fd/9'))
    approval = review(path, pin)
    isolation = isolation_grant(approval)
    require(hasattr(ctypes.CDLL(None), 'mount_setattr'))
    require(now() + 600000 < approval['deadline'])
    handles = {}
    handles[70336] = os.pidfd_open(70336)
    original()
    lock = duplicate(handles[70336], 9)
    if lock != 9:
        os.dup2(lock, 9, inheritable=False)
        os.close(lock)
    for pid in (58675, 58705, 58718, 61991, 62014):
        handles[pid] = os.pidfd_open(pid)
    daemon()
    generation = duplicate(handles[58675], 3)

    def verify():
        locked(generation, os.makedev(8, 112), 1254280)
        locked(9, DEVICE, 156487)
        require(os.path.samestat((STATE/'deployment.lock').stat(), os.fstat(9)))
        require(os.path.samestat((BASE.parent/'edge-generation.lock').stat(), os.fstat(generation)))

    verify()
    disk()
    evidence()
    peer_graph(set(ROOTS) | OVERLAYS, True)
    other_views({4026532942, 4026532951})
    postgres()
    require(review(path, pin) == approval)
    require(isolation_grant(approval) == isolation)
    original()
    daemon()
    signal.signal(signal.SIGHUP, signal.SIG_IGN)
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    OUT.mkdir(mode=0o700)
    try:
        phase = 'stop'
        seal('intent.json', dict(authorization=pin, isolation=isolation, verdict=approval['verdict']['sha256'],
                                 operatorSha256=sha(Path(__file__).read_bytes())))
        verify()
        peer_graph(set(ROOTS) | OVERLAYS, True)
        require(review(path, pin) == approval)
        stop_engine(handles)
        phase = 'isolation'
        isolate(approval, verify)
        peer_graph(set(), False)
        phase = 'transfer'
        verify()
        original()
        me = Path('/proc/self')
        ready = seal('transfer-ready.json', dict(pid=os.getpid(), birth=(me/'stat').read_text().rsplit(')', 1)[1].split()[19],
                     commandSha256=sha((me/'cmdline').read_bytes()), operatorSha256=sha(Path(__file__).read_bytes()),
                     stoppedSha256=sha((OUT/'postgres.json').read_bytes()),
                     isolation=isolation,
                     isolatedSha256=[sha((OUT/('isolated-'+str(k)+'.json')).read_bytes()) for k in ROOTS],
                     authorization=pin, generationFd=generation, deadline=approval['deadline']))
        print('HELD_UI_TRANSFER_READY', ready, flush=True)
        while not (OUT/'holder-exited.json').exists():
            require(now() < approval['deadline'])
            verify()
            time.sleep(1)
        wait_exit(handles[70336], 10)
        require(not Path('/proc/70336').exists() and now() < approval['deadline'])
        require(json.loads((OUT/'holder-exited.json').read_bytes())['ready'] == ready)
        verify()
        closed()
        peer_graph(set(), False)
        phase = 'detach'
        seal('offline-fence.json', dict(authorization=pin, holder=ready, detached=False))
        # Last deployment descriptor must close before a normal ext4 unmount.
        # The outside generation lock spans this boundary without interruption.
        os.close(9)
        raw = detach(generation)
        locked(generation, os.makedev(8, 112), 1254280)
        receipt = seal('detached.json', dict(authorization=pin, rawSha256=raw, rawBytes=11*1024**3,
                       cleanShutdown=True, engineStopped=True, detached=True, unmounted=True,
                       generation=BASE.name, outcome='rolled-back', generationHeld=True,
                       custodyReleased=False, holdsPreserved=True))
        print('HELD_UI_DETACHED', receipt, flush=True)
    except BaseException as exc:
        seal('hold.json', dict(phase=phase, error=type(exc).__name__, lines=locations(exc)))
        print('HELD_UI_HOLD', phase, file=sys.stderr, flush=True)
    finally:
        park()


def locations(exc):
    tb, lines = exc.__traceback__, []
    while tb:
        if tb.tb_frame.f_code.co_filename == __file__:
            lines.append(tb.tb_lineno)
        tb = tb.tb_next
    return lines


if __name__ == '__main__':
    phase = 'review'
    try:
        require(len(sys.argv) == 4 and sys.argv[1] in ('supervise', 'retire-holder')
                and re.fullmatch('[a-f0-9]{64}', sys.argv[3]))
        (supervise if sys.argv[1] == 'supervise' else retire_holder)(Path(sys.argv[2]), sys.argv[3])
    except Exception as exc:
        sys.exit('HELD_UI_REFUSED:' + phase + ':' + type(exc).__name__ + ':' + str(locations(exc)))
