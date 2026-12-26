"""Liveness observer for a separately admitted cold start. No service authority."""
import hashlib
import json
import os
from pathlib import Path
import re
import select
import stat
import sys
import time
import uuid

BASE = Path('/srv/sabalanerp-qa')
ROOT = Path('/run/sabalan-post-reboot-guardian')
OLD = '0995811f-5f0e-41fd-aad9-a15497fe318a'
HELD = ('9a9bac9b5b2740488a7a0c3dcd03832f', '64cb7491bd874964ab705bfaed0c321c')


def check(ok):
    if not ok:
        raise RuntimeError('guardian hold')


def identity():
    init = Path('/proc/1')
    boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    check(str(uuid.UUID(boot)) == boot != OLD)
    return dict(boot=boot, initBirth=(init/'stat').read_text().rsplit(')', 1)[1].split()[19],
                pidNamespace=(init/'ns/pid').stat().st_ino, initMount=os.readlink(init/'ns/mnt'),
                initNet=os.readlink(init/'ns/net'), initExe=os.readlink(init/'exe'))


def clear(text):
    check(not any(item in text.casefold() for item in HELD))


def census():
    # Only the visible distro. The separate host-wide fence is still mandatory.
    lock = BASE/'edge-generation.lock'
    st = lock.lstat()
    check(lock.resolve() == lock and stat.S_ISREG(st.st_mode) and st.st_uid == 0
          and st.st_nlink == 1 and st.st_ino == 1254280)
    check(':1254280 ' not in Path('/proc/locks').read_text())
    for backing in Path('/sys/class/block').glob('loop*/loop/backing_file'):
        clear(backing.read_text())
    for p in Path('/proc').glob('[0-9]*'):
        try:
            clear((p/'mountinfo').read_text())
            clear((p/'maps').read_text())
            cmd = (p/'cmdline').read_bytes().split(b'\0')
            names = {(p/'comm').read_text().strip(), os.path.basename(os.fsdecode(cmd[0]))}
            check(not any(re.match(r'^(dockerd|docker-proxy|containerd|postgres|nginx|node$|next-server|sshfs)', x)
                          for x in names))
            for f in [p/'cwd', p/'root', *(p/'fd').iterdir()]:
                try:
                    clear(os.readlink(f))
                    check(os.readlink(f) != str(lock))
                except FileNotFoundError:
                    check(not os.path.lexists(f) or not any(cmd))
        except (FileNotFoundError, ProcessLookupError):
            check(not p.exists())


def publish(name, row):
    data = json.dumps(row, sort_keys=True, separators=(',', ':')).encode()+b'\n'
    path = ROOT/('pulse.pending' if name == 'pulse' else name)
    with path.open('xb') as f:
        os.fchmod(f.fileno(), 0o400)
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    if name == 'pulse':
        os.replace(path, ROOT/name)
    return hashlib.sha256(data).hexdigest()


def main():
    os.umask(0o077)
    check(sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode
          and os.getuid() == os.geteuid() == 0 and os.environ['WSL_DISTRO_NAME'] == 'sabalanerp-qa')
    token, claim, operator = sys.argv[1:]
    check(all(re.fullmatch('[a-f0-9]{64}', s) for s in (token, claim, operator)))
    init = identity()
    me = Path('/proc/self')
    check((me/'ns/pid').stat().st_ino == init['pidNamespace'])
    check(Path('/run').resolve() == Path('/run') and Path('/run').stat().st_uid == 0
          and not Path('/run').stat().st_mode & 0o022)
    ROOT.mkdir(mode=0o700)
    try:
        census()
        ready = publish('guardian.json', dict(init=init, token=token, claim=claim, operator=operator,
                        pid=os.getpid(), birth=(me/'stat').read_text().rsplit(')', 1)[1].split()[19],
                        command=hashlib.sha256((me/'cmdline').read_bytes()).hexdigest(),
                        releaseAdmission=False, priorCustodyInherited=False))
        seq = 0
        last = time.monotonic()
        while True:
            check(select.select([sys.stdin], [], [], 12)[0])
            line = sys.stdin.buffer.readline(256).decode('ascii').strip()
            seq += 1
            check(time.monotonic()-last < 12 and re.fullmatch(str(seq)+' [a-f0-9]{64}', line))
            last = time.monotonic()
            check(identity() == init and not os.path.lexists(ROOT/'hold.json'))
            if seq <= 3:
                census()
            check(hashlib.sha256((ROOT/'guardian.json').read_bytes()).hexdigest() == ready)
            pulse = publish('pulse', dict(ready=ready, seq=seq, at=time.time_ns()//1000000,
                                          challenge=line.split()[1]))
            print(line, ready, init['boot'], pulse, flush=True)
    finally:
        publish('interrupted', dict(claim=claim, at=time.time_ns()//1000000))


try:
    main()
except Exception:
    sys.exit('GUARDIAN_HOLD')
