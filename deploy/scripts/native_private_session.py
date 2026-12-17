"""Single protected deploy.sh conversation. No CLI, promotion or recovery authority."""
import os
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
        backup_host, maximum_bytes):
    """Trusted inputs only. Parent writes fd7 and reads fd8. Both retain fd9."""
    try:
        parent = _Parent()
        serving = dict(images=images.copy(), serving_release=serving_release, serving_commit=serving_commit)
        plan = native_private_operator.prepare(**serving, directory=directory, indexes=indexes,
                                               image=image, backup_host=backup_host, maximum_bytes=maximum_bytes)
        parent.send(b'READY\n')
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
