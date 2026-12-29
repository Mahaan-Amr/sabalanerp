"""Only runs inside the operator's transient, socket-denied process."""
import base64
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import sqlite3
from contextlib import closing
import stat
import subprocess


def require(ok):
    if not ok:
        raise RuntimeError('ERP_FIRST_CONFINEMENT_REQUIRED')


def confined():
    require(61184 <= os.getuid() <= 65519 and os.geteuid() == os.getuid())
    status = dict(line.split(':', 1) for line in Path('/proc/self/status').read_text().splitlines() if ':' in line)
    require(int(status['NoNewPrivs']) == 1 and int(status['Seccomp']) == 2)
    require(all(int(status[field], 16) == 0 for field in ('CapEff', 'CapBnd', 'CapPrm', 'CapAmb')))
    for family in (socket.AF_INET, socket.AF_INET6, socket.AF_UNIX):
        try:
            with socket.socket(family, socket.SOCK_STREAM):
                raise RuntimeError('ERP_SOCKET_NOT_BLOCKED')
        except PermissionError:
            pass
    for private in ('/opt', '/var', '/srv', '/home', '/root', '/mnt', '/media'):
        require(not os.access(private, os.R_OK | os.X_OK))
    require(not list(Path('/etc').iterdir()))
    mounts = [line.split() for line in Path('/proc/self/mountinfo').read_text().splitlines()]
    run, = [line for line in mounts if line[4] == '/run']
    require(run[run.index('-') + 1] == 'tmpfs' and run[3] == '/')
    require({'rw', 'nodev', 'nosuid', 'noexec'} <= set(run[5].split(',')))
    require(os.statvfs('/run').f_blocks * os.statvfs('/run').f_frsize <= 12 * 1024**2)
    require(all('ro' in line[5].split(',') for line in mounts if line[4] in ('/', '/usr', '/etc')))
    require(not any(os.path.lexists('/run/' + p) for p in ('docker.sock', 'postgresql', 'dbus', 'systemd/private')))
    require(not any(stat.S_ISSOCK(os.fstat(i).st_mode) for i in range(3)))


def restrict_writes(phase):
    # Linux x86_64 Landlock ABI >= 3, including truncate and cross-directory refer.
    # Installed before exec in each child. No policy fallback on unsupported hosts.
    require(os.uname().machine == 'x86_64')
    syscall = ctypes.CDLL(None, use_errno=True).syscall
    syscall.restype = ctypes.c_long
    create, add, restrict = 444, 445, 446
    require(syscall(create, 0, 0, 1) >= 3)
    write, create_file = 1 << 1, 1 << 8
    handled = ctypes.c_uint64(write | sum(1 << bit for bit in range(4, 15)))
    fd = syscall(create, ctypes.byref(handled), ctypes.sizeof(handled), 0)
    require(fd >= 0)

    class PathRule(ctypes.Structure):
        _pack_ = 1
        _fields_ = [('allowed_access', ctypes.c_uint64), ('parent_fd', ctypes.c_int32)]

    routing = phase in ('bootstrap', 'promote', 'return')
    if routing or phase == 'record':
        folder = '/run/first/history' if routing else '/run/first/effects'
        parent = os.open(folder, os.O_DIRECTORY | os.O_PATH | os.O_NOFOLLOW)
        allowed = handled.value if routing else write | create_file
        rule = PathRule(allowed, parent)
        require(syscall(add, fd, 1, ctypes.byref(rule), 0) == 0)
        os.close(parent)
    require(syscall(restrict, fd, 0) == 0)
    os.close(fd)
    # Negative controls target only this diagnostic's private paths.
    checks = ['/run/first/private.lock', '/run/first/commits/unexpected']
    if not routing:
        checks.append('/run/first/history/unexpected')
    if phase != 'record':
        checks.append('/run/first/effects/unexpected')
    for path in checks:
        try:
            os.close(os.open(path, os.O_WRONLY | os.O_CREAT, 0o600))
        except PermissionError:
            continue
        raise RuntimeError('ERP_FIRST_WRITE_NOT_BLOCKED')


def lost_response(code, stdout, stderr):
    return code == -9 and not stdout and not stderr


def commit_private(folder, head, digest):
    # Separate from both the app database and the worker's file adapter.
    path = folder / 'receipt.sqlite'
    with path.open('xb'):
        pass
    with closing(sqlite3.connect(path, isolation_level=None)) as db:
        db.execute('PRAGMA synchronous=FULL')
        db.execute('BEGIN IMMEDIATE')
        db.execute('CREATE TABLE receipt (publication TEXT PRIMARY KEY, files TEXT NOT NULL)')
        db.execute('INSERT INTO receipt VALUES (?,?)', (head, digest))
        db.execute('COMMIT')
    return verify_private(folder, head, digest)


def verify_private(folder, head, digest):
    path = folder / 'receipt.sqlite'
    require(list(folder.iterdir()) == [path] and not path.is_symlink())
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)) as db:
        require(db.execute('PRAGMA integrity_check').fetchall() == [('ok',)])
        require(db.execute('SELECT publication,files FROM receipt').fetchall() == [(head, digest)])
    return hashlib.sha256(path.read_bytes()).hexdigest()


def execute(encoded):
    import fcntl
    confined()
    os.umask(0o077)
    payload = json.loads(base64.b64decode(encoded, validate=True))
    root = Path('/run/first')
    root.mkdir(mode=0o700)
    for name, source in payload['files'].items():
        require(re.fullmatch('[a-z0-9-]+[.]mjs', name))
        with (root / name).open('xb') as file:
            file.write(base64.b64decode(source, validate=True))
    effects = root / 'effects'
    effects.mkdir(mode=0o700)
    commits = root / 'commits'
    commits.mkdir(mode=0o700)
    (root / 'history').mkdir(mode=0o700)

    def invoke(phase, data, lock=None):
        args = ['/usr/bin/node', str(root / 'erp-first-confined.mjs'), phase]
        if lock is not None:
            args.append(str(lock.fileno()))
        try:
            result = subprocess.run(args, input=json.dumps(data).encode(), cwd=effects,
                env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}, timeout=15,
                preexec_fn=lambda: restrict_writes(phase), capture_output=True, pass_fds=() if lock is None else (lock.fileno(),))
        except subprocess.TimeoutExpired:
            raise RuntimeError('ERP_CONFINED_TIMEOUT_' + phase.upper() + '_15') from None
        if phase in ('promote', 'return'):
            require(lost_response(result.returncode, result.stdout, result.stderr))
            return
        if result.returncode or result.stderr:
            frame = re.search(rb'erp-first-(?:confined|effects)[.]mjs:([0-9]+)', result.stderr)
            number = frame[1].decode() if frame else '0'
            raise RuntimeError('ERP_CONFINED_' + phase.upper() + '_' + number)
        require(len(result.stdout) < 2048)
        return json.loads(result.stdout)

    def fingerprint(head):
        expected = ['claimed.json', 'pending.json', 'receipt.json', 'sent.json']
        require(sorted(x.name for x in effects.iterdir()) == expected)
        files = {}
        for name in expected:
            file = effects / name
            info = file.lstat()
            require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and info.st_nlink == 1
                    and stat.S_IMODE(info.st_mode) == 0o600 and 0 < info.st_size < 8192)
            raw = file.read_bytes()
            files[name] = hashlib.sha256(raw).hexdigest()
            row = json.loads(raw)
            if name == 'receipt.json':
                require(row['head'] == head and row['messageId'] == 404)
            else:
                require(row['contract']['id'] == head and row['notice']['contractId'] == head)
        return hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()

    with (root / 'private.lock').open('xb') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        pair = payload['pair']
        initial = invoke('bootstrap', pair, lock)
        invoke('promote', dict(**pair, **initial), lock)
        first = invoke('recover-green', dict(**pair, **initial))
        require(first['initial'] == initial['initial'])
        require(re.fullmatch('[0-9a-f]{64}', first['head']))
        require(invoke('record', dict(modules=payload['green'], head=first['head'])) == {'recorded': True})
        before = fingerprint(first['head'])
        stamp = commit_private(commits, first['head'], before)
        invoke('return', dict(**pair, **first), lock)
        back = invoke('recover-blue', dict(**pair, **first))
        require(verify_private(commits, first['head'], before) == stamp)
        require(fingerprint(first['head']) == before)
        result = invoke('read', dict(modules=payload['blue'], head=first['head']))
        require(verify_private(commits, first['head'], before) == stamp)
        require(fingerprint(first['head']) == before)
        require(result == dict(attempts=1, receipts=1, status='SENT', head=first['head'], productionAdmission=False))
        require(len(set([first['initial'], first['head'], back['returned']])) == 3)
    confined()
    print(json.dumps(dict(format='sabalan-private-file-effects/v2', productionAdmission=False,
        lostResponses=['promote', 'return'], privateCommitSha256=stamp, receiptStore='sqlite-tmpfs',
        network='socket-denied', storage='private-tmpfs', provider='file-only',
        writeBoundary='landlock-per-phase', database='file-adapter', preservedSha256=before, heads=[first['initial'], first['head'], back['returned']], result=result)))
