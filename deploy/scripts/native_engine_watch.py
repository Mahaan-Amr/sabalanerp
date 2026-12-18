"""Linux business-file mutation alarm. Silence cannot certify exclusion."""
import ctypes
import hashlib
import os
import select
import stat
import time

from docker_engine_controller import require
import native_postgres_transport as transport


class BusinessWatch:
    """One queue until drain.close(). Never consume or reset an alarm."""
    def __init__(self, docker, guard):
        names = {'sabalanerp_' + name for name, _ in transport.FLEET['backend'].values()
                 if name.startswith('backend_storage_') or name == 'backend_uploads'}
        require(len(names) == 7)
        paths = transport.verify_backing(names, docker)
        require(paths.keys() == names)
        self.roots = {path: self._root(path) for path in paths.values()}
        require(len(set(self.roots.values())) == len(names))
        kernel = ctypes.CDLL(None)
        self.fd = kernel.inotify_init1(os.O_CLOEXEC | os.O_NONBLOCK)
        require(self.fd >= 0)
        try:
            self.queue = select.poll()
            self.queue.register(self.fd, select.POLLIN)
            watches = set()
            pending = list(self.roots)
            deadline = time.monotonic() + 120
            entries = 0
            guard()
            while pending:
                path = pending.pop()
                require(time.monotonic() < deadline)
                # ONLYDIR, DONT_FOLLOW, MODIFY, ATTRIB, CLOSE_WRITE, moves,
                # create/delete, DELETE_SELF and MOVE_SELF. Overflow and
                # ignored/unmounted watches also make the queue readable.
                wd = kernel.inotify_add_watch(self.fd, os.fsencode(path), 0x03000fce)
                require(wd > 0 and wd not in watches)
                watches.add(wd)
                with os.scandir(path) as children:
                    for child in children:
                        entries += 1
                        if entries % 4096 == 0:
                            guard()
                            require(time.monotonic() < deadline)
                        info = child.stat(follow_symlinks=False)
                        if stat.S_ISDIR(info.st_mode):
                            pending.append(child.path)
                        else:
                            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
            guard()
            self.identity = hashlib.sha256(repr(sorted(self.roots.items())).encode()).hexdigest()
            self.check()
        except BaseException:
            self.close()
            raise

    @staticmethod
    def _root(path):
        info = path.lstat()
        require(stat.S_ISDIR(info.st_mode) and path.resolve(strict=True) == path)
        return info.st_dev, info.st_ino

    def check(self):
        require(self.fd is not None and all(self._root(p) == i for p, i in self.roots.items())
                and not self.queue.poll(0))
        return self.identity

    def close(self):
        if self.fd is not None:
            fd, self.fd = self.fd, None
            os.close(fd)
