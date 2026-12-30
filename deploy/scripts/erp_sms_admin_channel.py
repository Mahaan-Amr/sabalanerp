"""Pin the direct administrative sshd session and both pipe identities."""
import os
from pathlib import Path
import re
import stat
import sys


def _admin_session(peer_pid=None, *, observer_check=False):
    """Only the dedicated root SSH command, with the original sshd pipes."""
    def require(ok):
        if not ok:
            raise RuntimeError('SMS_ADMIN_CHANNEL_UNPROVEN')

    local = peer_pid is None
    child = Path('/proc') / str(os.getpid() if local else peer_pid)
    def process():
        fields = (child / 'stat').read_bytes().rsplit(b') ', 1)[1].split()
        require(fields[0] not in (b'Z', b'X')
                and os.path.samefile(child / 'exe', '/usr/bin/python3'))
        return int(fields[1]), fields[19]
    pid, child_start = process()
    parent = Path('/proc') / str(pid)
    binary = Path('/usr/sbin/sshd')
    require(pid > 1 and (not local or (sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode
            and sys.argv == (['-c','check'] if observer_check else ['-c']))) and os.getresuid() == os.getresgid() == (0, 0, 0))
    executable = binary.lstat()
    require(stat.S_ISREG(executable.st_mode) and executable.st_uid == 0 and not executable.st_mode & 0o022)
    birth = (parent / 'stat').read_bytes().rsplit(b') ', 1)[1].split()[19]
    def peer(fd, mode):
        info = (child / 'fd' / str(fd)).stat()
        require(stat.S_ISFIFO(info.st_mode))
        matches = []
        for name in (parent / 'fd').iterdir():
            try:
                if os.path.samestat(name.stat(), info):
                    matches.append(name.name)
            except FileNotFoundError:
                continue
        number, = matches
        flags = (parent / 'fdinfo' / number).read_text('ascii')
        require(int(re.search(r'^flags:\s+([0-7]+)$', flags, re.M)[1], 8) & os.O_ACCMODE == mode)
        return info.st_dev, info.st_ino, number

    def snapshot():
        require(process() == (pid, child_start) and os.path.samestat(executable, (parent / 'exe').stat())
                and (parent / 'stat').read_bytes().rsplit(b') ', 1)[1].split()[19] == birth
                and re.search(rb'^Uid:\s+0[ \t]+0[ \t]+0[ \t]+0$', (parent / 'status').read_bytes(), re.M))
        return peer(0, os.O_WRONLY), peer(1, os.O_RDONLY)

    original = snapshot()
    def check():
        require(snapshot() == original)
    return check
