"""Stage the verified reader tree only. No approval, enrollment or service change."""
import base64
import hashlib
import json
import os
from pathlib import Path
import secrets
import stat
import sys

PRIOR = '583e7b1bfdd3a25fd602536bcdb19d2024a47ee7'
NEXT = 'dd426357b1aa774889f69f6872339c5e19aa7998'
BEFORE = '18a3c54abd51e40cf7e6c0d82ece853a4710ad44e5a60ceff777f52714f4062f'
AFTER = 'e7c6e614841b78f718e243f30da82548d54ae23afdce1c433cae87eaf5383212'
FILES = {'deploy/scripts/' + name for name in
         ('erp_native_release.py', 'same-release-host.py', 'native_postgres.py')}


def require(condition):
    if not condition:
        raise ValueError('READER_STAGE_HOLD')


def checked(path, directory=False):
    info = path.lstat()
    require(info.st_uid == 0 and not info.st_mode & 0o022 and
            (stat.S_ISDIR(info.st_mode) if directory else
             stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= 8 * 1024**2))


def snapshot(root):
    checked(root, True)
    result = {}
    for file in root.rglob('*'):
        checked(file, file.is_dir())
        if file.is_file():
            result[file.relative_to(root).as_posix()] = file.read_bytes()
    return result


def digest(rows):
    hashes = {k: hashlib.sha256(v).hexdigest() for k, v in rows.items()}
    wire = json.dumps(hashes, sort_keys=True, separators=(',', ':')) + '\n'
    return hashlib.sha256(wire.encode()).hexdigest()


def sync(directory):
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def stage(root, delta, guard):
    guard()
    require(root.resolve(strict=True) == root and set(delta) == FILES)
    for ancestor in [root, *root.parents]:
        checked(ancestor, True)
    original = snapshot(root / PRIOR)
    require(digest(original) == BEFORE and all(original[key] != delta[key] for key in FILES))
    result = original | delta
    require(digest(result) == AFTER)
    final = root / NEXT
    if not os.path.lexists(final):
        tmp = root / ('.reader-' + secrets.token_hex(16))
        tmp.mkdir(mode=0o700)
        for name, raw in result.items():
            file = tmp / name
            file.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            with file.open('xb') as f:
                f.write(raw)
                f.flush()
                os.fchmod(f.fileno(), 0o400)
                os.fsync(f.fileno())
        for directory in sorted((f for f in tmp.rglob('*') if f.is_dir()), reverse=True):
            sync(directory)
        sync(tmp)
        require(snapshot(tmp) == result and snapshot(root / PRIOR) == original)
        guard()
        require(not os.path.lexists(final))
        tmp.rename(final)
        sync(root)
    guard()
    require(snapshot(final) == result and snapshot(root / PRIOR) == original)
    return AFTER


def main():
    os.umask(0o077)
    require(os.geteuid() == 0 and len(sys.argv) == 1)
    root = Path('/var/lib/sabalan-blue-green')
    repository = Path('/opt/sabalanerp')
    lock = repository / '.deploy-state/deployment.lock'
    policy = Path('/etc/sabalan-runtime/erp-edge.json')

    def guard():
        import re
        checked(lock)
        checked(policy)
        require(lock.resolve(strict=True) == lock and os.path.samestat(os.fstat(9), lock.lstat()))
        require(re.search(rf'^lock:\s+\d+: FLOCK\s+ADVISORY\s+WRITE \d+\s+\S+:{lock.stat().st_ino}\s+0 EOF$',
                          Path('/proc/self/fdinfo/9').read_text(), re.MULTILINE))
        require(hashlib.sha256(policy.read_bytes()).hexdigest() ==
                '9ab763d058d92c5767dbae563ffc9e20cc2bb87c81e34ade42dcccffd7e9f2c5')
        require(not {'engine.active','system-recovery-backup-active.json'}.intersection(os.listdir(lock.parent)))
        require(not {'active-deployment-session.json','active-deployment.jsonl'}.intersection(
            os.listdir(repository / 'reports/deploy')))

    data = sys.stdin.buffer.read(512 * 1024)
    require(len(data) < 512 * 1024)
    delta = {k: base64.b64decode(v, validate=True) for k,v in json.loads(data).items()}
    print(stage(root, delta, guard))


if __name__ == '__main__':
    main()
