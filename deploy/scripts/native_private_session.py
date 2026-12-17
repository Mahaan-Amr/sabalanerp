"""Single protected deploy.sh conversation. No CLI, promotion or recovery authority."""
import os
import hashlib
import json
import stat
import sys
from pathlib import Path
import re
import select

import native_advisory
import native_owner_bridge
import native_private_operator
from docker_engine_controller import require


_SCRIPT = Path(__file__).resolve().with_name('deploy.sh')


def _flock(process):
    info = (process / 'fdinfo' / '9').read_text()
    records = re.findall(r'^lock:\s+\d+:\s+FLOCK\s+ADVISORY\s+WRITE\s+(\d+\s+\S+\s+0\s+EOF)$',
                         info, re.M)
    require(len(records) == 1)
    return records[0]


class _Parent:
    def __init__(self):
        self.pid = os.getppid()
        self.host = native_advisory.InheritedHost()
        self.pipes = tuple(os.fstat(fd).st_ino for fd in (0, 1))
        require(self.pipes[0] != self.pipes[1])
        self.check()

    def check(self):
        self.host.check()
        parent = Path(f'/proc/{self.pid}')
        fds = parent / 'fd'
        require(self.pid > 1 and os.getppid() == self.pid and parent.stat().st_uid == 0
                and (parent / 'exe').samefile('/bin/sh')
                and (fds / '9').samefile('/proc/self/fd/9'))
        # Reopening the same inode does not inherit the open description's flock.
        require(_flock(parent) == _flock(Path('/proc/self')))
        argv = (parent / 'cmdline').read_bytes().split(b'\0')
        require((parent / 'cwd' / os.fsdecode(argv[1])).samefile(_SCRIPT)
                and any(fd.samefile(_SCRIPT) for fd in fds.iterdir()))
        for fd, inode in enumerate(self.pipes):
            pipe = f'pipe:[{inode}]'
            peer = str(7 + fd)
            flags = re.search(r'^flags:\s+([0-7]+)$', (parent / 'fdinfo' / peer).read_text(), re.M)
            require(os.readlink(Path(f'/proc/self/fd/{fd}')) == pipe
                    and os.readlink(fds / peer) == pipe
                    and flags and int(flags[1], 8) & os.O_ACCMODE == 1 - fd)
        require(os.getppid() == self.pid)

    def send(self, status):
        self.check()
        require(select.select([], [1], [], 5)[1])
        require(not select.select([0], [], [], 0)[0])
        require(os.write(1, status) == len(status))

    def receive(self, maximum, timeout):
        # The shell must send one atomic line (well below PIPE_BUF) per reply.
        require(select.select([0], [], [], timeout)[0])
        frame = os.read(0, maximum + 1)
        self.check()
        return frame


def run(*, images, serving_release, serving_commit, directory, indexes, image,
        backup_host, maximum_bytes, inspect_only=False):
    """Trusted inputs only. Parent writes fd7 and reads fd8. Both retain fd9."""
    try:
        parent = _Parent()
        serving = dict(images=images.copy(), serving_release=serving_release, serving_commit=serving_commit)
        plan = native_private_operator.prepare(**serving, directory=directory, indexes=indexes,
                                               image=image, backup_host=backup_host, maximum_bytes=maximum_bytes)
        parent.send(b'READY\n')
        if inspect_only:
            require(parent.receive(6, 10) == b'CLOSE\n')
            parent.send(b'CLOSED\n')
            return
        frame = parent.receive(261, 600)
        capture = re.fullmatch(rb'CAPTURE ([a-zA-Z0-9_-]{1,50}) ([a-zA-Z0-9_-]{1,160}) ([a-f0-9]{40})\n', frame)
        require(capture)
        bridge = native_owner_bridge.capture(*(part.decode('ascii') for part in capture.groups()), **serving)
        # Parent checks use a separate, unguarded host to avoid recursion.
        bridge.host.guard_parent(parent.check)
        plan.bind(bridge)
        parent.send(b'BOUND\n')
        validate = re.fullmatch(rb'VALIDATE ([a-f0-9]{64})\n', parent.receive(74, 7200))
        require(validate)
        plan.validate_private(bridge, validate[1].decode('ascii'))
        parent.send(b'PRIVATE_RESET_MAINTENANCE_HELD\n')
    except Exception:
        raise RuntimeError('private session blocked') from None


def _launch(args):
    import fcntl
    # Copy away from all destination slots before mapping either pipe.
    require(os.geteuid() == 0 and args[0] == '--native-preflight' and len(args) == 7)
    request, reply = os.pipe(), os.pipe()
    copies = [fcntl.fcntl(fd, fcntl.F_DUPFD_CLOEXEC, 10)
              for fd in (request[0], reply[1], request[1], reply[0])]
    for fd, source in enumerate(copies, 5):
        os.dup2(source, fd, inheritable=True)
    os.execv('/bin/sh', ['/bin/sh', str(_SCRIPT), '--native-piped', *args])


def _inputs(receipt, sha, packages, indexes, image, limit):
    import native_host_chain
    from native_postgres_transport import pinned_overlays
    pinned_overlays(_SCRIPT.parents[2])
    import native_postgres as pg

    state = Path('/opt/sabalanerp/.deploy-state')
    path = Path(receipt)
    require(path.parent == state and re.fullmatch(r'runtime-[a-f0-9]{64}\.json', path.name))
    pg.owned(path, stat.S_ISREG, 0o600)
    raw = path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == sha)
    arm = json.loads(raw)
    images = {k: arm['fleet'][k]['image'] for k in ('backend', 'frontend', 'nginx', 'postgres')}
    host, = (line.split('=', 1)[1] for line in (state.parent / 'deploy/.env.prod').read_text().splitlines()
             if line.startswith('DEPLOYMENT_BACKUP_HOST='))
    native_host_chain.verify(Path(packages), Path(indexes))
    with Path(image).open('rb') as stream:
        require(hashlib.file_digest(stream, 'sha256').hexdigest() == pg.IMAGE_SHA)
    return dict(images=images, serving_release=arm['release']['release'],
                serving_commit=arm['release']['commit'], directory=packages, indexes=indexes,
                image=image, backup_host=host, maximum_bytes=int(limit))


if __name__ == '__main__':
    if sys.argv[1] == 'launch':
        _launch(sys.argv[2:])
    require(sys.argv[1] == '--native-preflight')
    _Parent().check()
    run(**_inputs(*sys.argv[2:]), inspect_only=True)
