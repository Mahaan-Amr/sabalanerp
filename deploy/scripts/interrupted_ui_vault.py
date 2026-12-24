"""Root-only ciphertext transport. Use an independently pinned copy via admin SSH."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import stat
import sys
import time


ROOT = Path('/srv/sabalan-interrupted-evidence')
LOCKS = [Path('/run/lock') / ('sabalan-' + prefix + 'backup-storage.lock') for prefix in ('', 'qa-')]
CHUNK = 4 * 1024**2
LIMIT = 12 * 1024**3
MARGIN = 16 * 1024**2


def require(ok):
    if not ok:
        raise ValueError('custody')


def directory(path, private=False):
    st = path.lstat()
    require(path.resolve() == path and stat.S_ISDIR(st.st_mode) and st.st_uid == 0)
    require(stat.S_IMODE(st.st_mode) == 0o700 if private else not st.st_mode & 0o022)
    if private:
        require(st.st_dev == ROOT.parent.stat().st_dev and not path.is_mount())
        require(all(line.split()[4] != str(path)
                    for line in Path('/proc/self/mountinfo').read_text().splitlines()))


def locks():
    held = []
    for path in LOCKS:
        fd = os.open(path, os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
        st = os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_nlink == 1 and not st.st_mode & 0o022)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        held.append((path, fd))
    return held


def reserve(request, held, pending):
    for path, fd in held:
        require(os.path.samestat(path.lstat(), os.fstat(fd)))
    fs = os.statvfs(ROOT.parent)
    available = fs.f_bavail * fs.f_frsize
    floor = max(request['production'], 5_000_000_000) + max(request['qa'], 1_100_000_000) + 2**30
    require(available > floor + MARGIN + pending)
    return available


def request_line():
    line = sys.stdin.buffer.readline(2049)
    require(len(line) <= 2048 and line.endswith(b'\n'))
    request = json.loads(line)
    require(set(request) == {'id', 'bytes', 'measurement', 'incident', 'admission',
                             'production', 'qa', 'observedAt'})
    require(re.fullmatch('[a-f0-9]{32}', request['id']))
    for key in ('measurement', 'incident', 'admission'):
        require(re.fullmatch('[a-f0-9]{64}', request[key]))
    for key in ('bytes', 'production', 'qa', 'observedAt'):
        require(type(request[key]) is int and 0 < request[key] < 2**53)
    require(request['bytes'] <= LIMIT)
    return request


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def commit(request, dest):
    parent = Path('/run/lock')
    require(parent.resolve() == parent and parent.is_dir() and parent.stat().st_uid == 0)
    require(not parent.stat().st_mode & 0o022 or parent.stat().st_mode & stat.S_ISVTX)
    held = locks()  # Production first, then QA. Keep both until process exit.
    require(0 <= int(time.time()*1000) - request['observedAt'] < 900000)
    for name in ('sabalanerp-recovery', 'sabalanerp-qa-recovery'):
        path = ROOT.parent / name / 'checkpoints'
        require(path.resolve() == path and path.is_dir() and path.stat().st_dev == ROOT.parent.stat().st_dev)
    remaining = request['bytes']
    before = reserve(request, held, remaining)
    if not ROOT.exists():
        ROOT.mkdir(mode=0o700)
        sync_dir(ROOT.parent)
    directory(ROOT, True)
    dest.mkdir(mode=0o700)
    directory(dest, True)
    sync_dir(ROOT)
    digest = hashlib.sha256()
    with (dest/'image.gcm').open('xb') as out:
        reserve(request, held, remaining)
        os.posix_fallocate(out.fileno(), 0, remaining)
        reserve(request, held, 0)
        print('READY', flush=True)
        while remaining:
            signal.alarm(120)
            data = sys.stdin.buffer.read(min(remaining, CHUNK))
            require(data)
            reserve(request, held, 0)
            require(out.write(data) == len(data))
            digest.update(data)
            remaining -= len(data)
        signal.alarm(120)
        require(sys.stdin.buffer.read(64) == digest.hexdigest().encode())
        require(not sys.stdin.buffer.read(1))
        out.flush()
        os.fsync(out.fileno())
        require(os.fstat(out.fileno()).st_size == request['bytes'])
    receipt = dict(request=request, sha256=digest.hexdigest(), before=before,
                   after=reserve(request, held, 0), releaseAdmission=False, custodyReleased=False, interrupted=True)
    payload = (json.dumps(receipt, separators=(',', ':'))+'\n').encode()
    with (dest/'commit.json').open('xb') as out:
        out.write(payload)
        out.flush()
        os.fsync(out.fileno())
    signal.alarm(0)
    sync_dir(dest)
    reserve(request, held, 0)
    sys.stdout.buffer.write(payload)


def readback(request, dest):
    require(not sys.stdin.buffer.read(1))
    directory(ROOT, True)
    directory(dest, True)
    for name in ('commit.json', 'image.gcm'):
        st = (dest/name).lstat()
        require(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and st.st_uid == 0
                and stat.S_IMODE(st.st_mode) == 0o600 and st.st_dev == dest.stat().st_dev)
    require((dest/'commit.json').stat().st_size <= 4096)
    receipt = json.loads((dest/'commit.json').read_bytes())
    require(receipt['request'] == request and receipt['releaseAdmission'] is False and receipt['custodyReleased'] is False and receipt['interrupted'] is True)
    digest = hashlib.sha256()
    with (dest/'image.gcm').open('rb') as stream:
        require(os.fstat(stream.fileno()).st_size == request['bytes'])
        while data := stream.read(CHUNK):
            digest.update(data)
            sys.stdout.buffer.write(data)
    require(digest.hexdigest() == receipt['sha256'])


if __name__ == '__main__':
    try:
        require(os.geteuid() == os.getuid() == 0 and sys.flags.isolated and sys.dont_write_bytecode)
        os.umask(0o077)
        require(len(sys.argv) == 2 and sys.argv[1] in ('commit', 'readback'))
        directory(ROOT.parent)
        req = request_line()
        target = ROOT / req['id']
        (commit if sys.argv[1] == 'commit' else readback)(req, target)
    except Exception as error:
        sys.exit('ISOLATED_PRESERVATION_STOP:' + type(error).__name__)
