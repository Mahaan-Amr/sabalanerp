"""One-time lossless archival of two identified, stopped transfer copies."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from docker_engine_controller import require


def encode(value):
    return json.dumps(value, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def verify_report(rows, operation, completed):
    require(len(rows) >= 3 and rows[0]['event'] == 'deployment-prepared')
    previous = None
    for i, row in enumerate(rows, 1):
        unsigned = dict(row)
        claimed = unsigned.pop('hash')
        require(row['deploymentId'] == operation and row['sequence'] == i
                and row['previousHash'] == previous and claimed == sha(encode(unsigned)))
        previous = claimed
    require(rows[-2]['event'] == 'maintenance-deactivation-requested'
            and rows[-2]['phase'] == ('TRAFFIC_OPENED' if completed else 'REMOTE_CHECKPOINT_VERIFIED')
            and rows[-1]['event'] == 'deployment-finished'
            and rows[-1]['phase'] == ('COMPLETED' if completed else 'ABORTED'))
    if not completed:
        require(all(r['phase'] in {'PREFLIGHT', 'LEASE_ACQUIRED', 'MAINTENANCE_REQUESTED',
                                   'TRAFFIC_BLOCKED', 'SERVICES_DRAINED', 'LOCAL_CHECKPOINT_VERIFIED',
                                   'REMOTE_CHECKPOINT_VERIFIED'} for r in rows[:-1]))


def verify_engine(rows, operation, shutdown):
    phases = [r['phase'] for r in rows]
    require(phases[0] == 'BEGIN' and all(r['operation'] == operation for r in rows)
            and all(a['ns'] < b['ns'] for a, b in zip(rows, rows[1:])))
    if shutdown is None:
        require(phases[-3:] == ['SOURCE_STOP_VERIFIED', 'OPEN_INTENT', 'TRANSFER_COMPLETED'])
    else:
        require(phases[-5:] == ['CONTROLLED_RECOVERY', 'PRIVATE_STOP_VERIFIED', 'SOURCE_RESET_STARTED',
                                'SOURCE_RESET_VERIFIED', 'PRIVATE_TRANSFER_ABORTED']
                and rows[-1]['unresolved'] is False and rows[-4]['ns']//10**9 == shutdown+2
                and not {'OPEN_INTENT', 'TRANSFER_COMPLETED'}.intersection(phases))


def digest(stream):
    h = hashlib.sha256()
    while chunk := stream.read(1024**2):
        h.update(chunk)
    return h.hexdigest()


def metadata(path):
    s = path.lstat()
    require(stat.S_ISDIR(s.st_mode) or stat.S_ISREG(s.st_mode) and s.st_nlink == 1)
    if os.name == 'posix':
        require(not os.listxattr(path, follow_symlinks=False))
    return dict(dev=s.st_dev, ino=s.st_ino, mode=s.st_mode, uid=s.st_uid, gid=s.st_gid,
                size=s.st_size, mtime=s.st_mtime_ns, ctime=s.st_ctime_ns)


def inventory(root):
    device = root.lstat().st_dev
    result = {}

    def visit(path):
        before = metadata(path)
        require(before['dev'] == device and not re.search('hold|incident', path.name, re.I))
        row = dict(before)
        result[path.relative_to(root.parent).as_posix()] = row
        if stat.S_ISDIR(before['mode']):
            for item in sorted(path.iterdir()):
                visit(item)
        else:
            flags = os.O_RDONLY | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NOFOLLOW', 0)
            with os.fdopen(os.open(path, flags | getattr(os, 'O_NOATIME', 0)), 'rb') as stream:
                row['sha256'] = digest(stream)
        require(metadata(path) == before)

    visit(root)
    return result


ZSTD = '/usr/bin/zstd'
ENV = {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}


def compress(data, output):
    with output.open('xb') as f:
        subprocess.run(['/usr/bin/tar', '--create', '--format=pax', '--numeric-owner',
                        '--atime-preserve=system', '--use-compress-program='+ZSTD,
                        '-f', '-', '-C', data.parent, data.name], stdout=f, check=True, env=ENV)
        os.fsync(f.fileno())


def compare(data, output, index):
    import tarfile
    from decimal import Decimal
    subprocess.run(['/usr/bin/tar', '--compare', '--numeric-owner', '--atime-preserve=system',
                    '--use-compress-program='+ZSTD, '-f', output, '-C', data.parent],
                   stdout=subprocess.DEVNULL, check=True, env=ENV)
    remaining = dict(index)
    with subprocess.Popen([ZSTD, '-dc', output], stdout=subprocess.PIPE, env=ENV) as reader:
        with tarfile.open(fileobj=reader.stdout, mode='r|') as tar:
            for item in tar:
                row = remaining.pop(item.name)
                require(item.uid == row['uid'] and item.gid == row['gid']
                        and item.mode == stat.S_IMODE(row['mode'])
                        and Decimal(item.pax_headers.get('mtime', item.mtime))*10**9 == row['mtime'])
                if 'sha256' in row:
                    require(item.isfile() and item.size == row['size']
                            and digest(tar.extractfile(item)) == row['sha256'])
                else:
                    require(item.isdir())
        require(not reader.stdout.read().strip(b'\0') and reader.wait() == 0 and not remaining)


def control_file(raw, system):
    require(len(raw) == 8192 and int.from_bytes(raw[:8], 'little') == system
            and int.from_bytes(raw[8:12], 'little') == 1300
            and int.from_bytes(raw[16:20], 'little') == 1)


REPO = Path('/opt/sabalanerp')
STATE = REPO/'.deploy-state'
REPORTS = REPO/'reports/deploy'
FIRST = 'deploy-20261218T193732Z-80fa04e3c167cfb0-release'
SECOND = 'deploy-20261218T204723Z-27d37076760531f9-release'
LATEST = 'deploy-20261218T215610Z-778f5434099411a6-release'
COPIES = {
    FIRST: (Path('/root/aborted-private-pg-6wk2nqo5'), 1797624923, 1797624984, 1797625302),
    SECOND: (Path('/root/aborted-private-pg-kbjwu2zp'), 1797629108, 1797629160, 1797629379),
}
JOURNALS = {
    FIRST: ('14644131a9d710e51aa8b8893edf217d84c9b87e37538f2127b993d81be155d2',
            'fed97e79862312e6d7f47e157bf7d5c19a971fe26e81abd91b28f0cc535b53a1'),
    SECOND: ('46d0ed5ff3098adf4c06910a4e0947c9fc5fe7698ade5b75df43ddb9ecba5ce6',
             '03c9b8848351db457de9206de84cdad7eb0c213194778c343849292f0075048a'),
    LATEST: ('0d833002a9415524c77642a031e8b71a76e730a179c57219f72908fe36b1c029',
             'efdc80015779a7457767bff4863ada511010a9b120f14a9b366e29f69815c7d8'),
}


def pinned(path, expected):
    require(path.resolve(strict=True) == path and stat.S_ISREG(metadata(path)['mode']))
    raw = path.read_bytes()
    require(sha(raw) == expected)
    return raw


def provenance(operation, index):
    import pwd
    root, version, opts, shutdown = COPIES[operation]
    state = root/'state'
    marker = state/('.physical-'+operation)
    for path, mode in [(root, 0o700), (state, 0o755), (marker, 0o700)]:
        row = metadata(path)
        require(path.resolve(strict=True) == path and row['mode'] == stat.S_IFDIR | mode
                and row['uid'] == row['gid'] == 0)
    require(not list(marker.iterdir()) and set(state.iterdir()) == {marker, state/'data'})
    expected = {'state', 'docker-compose.native-postgres.yml', 'nginx.conf', 'sabalan-ingress.conf',
                'ingress', 'sabalan-postgres-check.service', 'docker-compose.host-ingress.yml',
                'sabalan-postgres.service', 'config', 'install'}
    if operation == FIRST:
        expected.add('empty-pid')
    require(set(os.listdir(root)) - {'cold-data.verified.json', 'cold-data.tar.zst'} == expected)
    import grp
    from collections import Counter
    user = pwd.getpwnam('sabalan-postgres')
    client = grp.getgrnam('sabalan-pg-client').gr_gid
    require(all(row['uid'] == user.pw_uid for row in index.values()))
    files = Counter(row['gid'] for row in index.values() if 'sha256' in row)
    require(len(index) == 27 + 5453 + 8 and files == {user.pw_gid: 5453, client: 8})
    for row in index.values():
        if 'sha256' in row:
            require(row['mode'] == stat.S_IFREG | 0o600)
        else:
            require(row['mode'] == stat.S_IFDIR | 0o700 and row['gid'] == user.pw_gid)
    require((root/'config/pin.json').lstat().st_uid == 0
            and (root/'config/pin.json').lstat().st_mode == stat.S_IFREG | 0o600)
    pin = json.loads(pinned(root/'config/pin.json',
                            'e0e20d649c04886b51eddf15340b856b5aa870affdc3210dbe0e87e9672a7e46'))
    require('data/postmaster.pid' not in index and index['data/PG_VERSION']['sha256'] == sha(b'15\n')
            and index['data/postmaster.opts']['sha256'] ==
            '49cb668e44fa33c81bd6c4d956b719abba732b5ebae57dec3ff3702df39a3479')
    for name, seconds in [('PG_VERSION', version), ('postmaster.opts', opts), ('global/pg_control', shutdown)]:
        require(index['data/'+name]['mtime']//10**9 == seconds)
    control_file((state/'data/global/pg_control').read_bytes(), int(pin['systemIdentifier']))


def unreferenced(raw):
    for root, *_ in COPIES.values():
        require(os.fsencode(root.name) not in raw)


def idle(proc=Path('/proc')):
    for pid in proc.iterdir():
        if not pid.name.isdigit():
            continue
        try:
            for name in ('mountinfo', 'maps', 'cmdline'):
                unreferenced((pid/name).read_bytes())
            for path in [pid/'cwd', pid/'root', pid/'exe', *(pid/'fd').iterdir()]:
                try:
                    unreferenced(os.readlink(bytes(path)))
                except FileNotFoundError:
                    continue  # closed descriptor or kernel thread
        except (FileNotFoundError, ProcessLookupError):
            require(not pid.exists())


def check_references(directory):
    for item in directory.iterdir():
        marker = re.search(r'(^|[-_.])(incident|holds?)([-_.]|$)', item.name, re.I)
        if marker:
            require(not any(op in item.name or root.name in item.name
                            for op, (root, *_) in COPIES.items()))
            require(item.name.lower().strip('.').split('.')[0] not in
                    ('hold', 'holds', 'incident', 'incident-hold', 'incident-open'))
            require(not item.is_symlink())
            if item.is_file():
                require(item.stat().st_size <= 64*1024**2)
                raw = item.read_bytes()
                unreferenced(raw)
                require(not any(op.encode() in raw for op in COPIES))
        if directory in (STATE, REPORTS) and item.suffix in ('.json', '.jsonl'):
            require(item.is_file() and not item.is_symlink())
            unreferenced(item.read_bytes())


def authority():
    from native_host_packages import _lock
    lock = _lock()
    require(not os.path.lexists(STATE/'engine.active')
            and not os.path.lexists(REPORTS/'active-deployment-session.json'))
    for op, (engine, report) in JOURNALS.items():
        def rows(path, expected):
            return [json.loads(line) for line in pinned(path, expected).splitlines()]
        verify_engine(rows(STATE/f'engine-{op}.jsonl', engine), op,
                      None if op == LATEST else COPIES[op][-1])
        verify_report(rows(REPORTS/f'{op}.journal.jsonl', report), op, op == LATEST)
    armed = subprocess.check_output(['/usr/bin/python3', '-IB', HERE/'storage-native.py', '--retirement'],
                                    env=ENV, pass_fds=(9,), timeout=180).decode().split()
    require(len(armed) >= 4 and armed[0] == '876706a90f30403c33072f4694e86a2cfd9ff6769cbd56eb92f72dafafa88542')
    ids = subprocess.check_output(['/usr/bin/docker', 'ps', '-aq', '--no-trunc'], env=ENV, timeout=30).split()
    require(ids and all(re.fullmatch(rb'[a-f0-9]{64}', i) for i in ids))
    unreferenced(subprocess.check_output(['/usr/bin/docker', 'inspect', '--type=container', *ids],
                                         env=ENV, timeout=60))
    for directory in [STATE, REPORTS, Path('/root'), REPO, *(c[0] for c in COPIES.values())]:
        check_references(directory)
    idle()
    require(_lock() == lock)
    return dict(lock=lock, armed=armed, journals=JOURNALS)


def sync(directory):
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def seal(path):
    path.chmod(0o400)
    with path.open('rb') as f:
        os.fsync(f.fileno())
        result = digest(f)
    sync(path.parent)
    return result


def publish(path, record):
    body = encode(record) + b'\n'
    with path.open('xb') as f:
        require(f.write(body) == len(body))
    require(seal(path) == sha(body))
    return sha(body)


def run(args):
    import shutil
    proof = authority()
    indexes = {}
    summary = {}
    for op, (root, *_) in COPIES.items():
        require((root/'state/data').resolve(strict=True) == root/'state/data')
        require(not any(p.name.startswith('cold-data.') for p in root.iterdir()))
        index = inventory(root/'state/data')
        provenance(op, index)
        indexes[op] = index
        summary[op] = dict(root=str(root), entries=len(index), inventorySha256=sha(encode(index)),
                           bytes=sum(row['size'] for row in index.values()))
    review = dict(copies=summary, proof=proof, scriptSha256=sha(Path(__file__).read_bytes()))
    token = sha(encode(review))
    if not args:
        return dict(review, previewSha256=token)
    require(args == ['--apply', token])
    required = 6*1024**3 + 2*sum(item['bytes'] for item in summary.values())
    archives = {}
    for op, (root, *_) in COPIES.items():
        require(shutil.disk_usage(root).free >= required)
        data = root/'state/data'
        output = root/'cold-data.tar.zst'
        compress(data, output)
        require(output.stat().st_size < summary[op]['bytes'])
        checksum = seal(output)
        compare(data, output, indexes[op])
        archives[op] = checksum
    sealed = {}
    for op, (root, *_) in COPIES.items():
        sealed[op] = publish(root/'cold-data.verified.json',
                             dict(review=review, previewSha256=token, verifiedNs=time.time_ns(),
                                  archives=archives, operation=op, inventory=indexes[op]))
    for op, (root, *_) in COPIES.items():
        require(inventory(root/'state/data') == indexes[op])
        provenance(op, indexes[op])
        pinned(root/'cold-data.verified.json', sealed[op])
        with (root/'cold-data.tar.zst').open('rb') as stream:
            require(digest(stream) == archives[op])
    return retire(indexes, archives, sealed, token, proof)


def retire(indexes, archives, sealed, token, proof):
    receipts = {}
    for op, (root, *_) in COPIES.items():
        state = root/'state'
        data = state/'data'
        index = indexes[op]
        require(authority() == proof)
        require(inventory(data) == index)
        provenance(op, index)
        with (root/'cold-data.tar.zst').open('rb') as f:
            require(digest(f) == archives[op])
        pinned(root/'cold-data.verified.json', sealed[op])
        idle()
        for directory, directories, files, fd in os.fwalk(data, topdown=False):
            path = Path(directory)
            def same(key, current):
                row = index[key]
                require((current.st_dev, current.st_ino, current.st_mode)
                        == (row['dev'], row['ino'], row['mode']))
            same(path.relative_to(state).as_posix(), os.fstat(fd))
            for name in files:
                row = index[(path/name).relative_to(state).as_posix()]
                require(dict(metadata(path/name), sha256=row['sha256']) == row)
                os.unlink(name, dir_fd=fd)
            for name in directories:
                same((path/name).relative_to(state).as_posix(),
                     os.stat(name, dir_fd=fd, follow_symlinks=False))
                os.rmdir(name, dir_fd=fd)
            os.fsync(fd)
        require((data.lstat().st_dev, data.lstat().st_ino) == (index['data']['dev'], index['data']['ino']))
        data.rmdir()
        sync(state)
        receipts[op] = publish(root/'cold-data.receipt.json',
                               dict(operation=op, previewSha256=token, retiredNs=time.time_ns(),
                                    manifestSha256=sealed[op], archiveSha256=archives[op]))
    return dict(previewSha256=token, receipts=receipts, archives=archives)


if __name__ == '__main__':
    os.umask(0o077)
    print(json.dumps(run(sys.argv[1:])))
