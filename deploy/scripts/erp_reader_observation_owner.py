"""Single local observation under the original mutation owner. No recovery authority."""
import math
import os
import select
import socket
import stat
import struct
import threading
import time

from erp_release_operator import BASE, require
from native_advisory import InheritedHost


def _serve_observation(*, lock, deadline, verify):
    """The owner checks MUTATION_STARTED and the live lease on every verify call."""
    started = time.monotonic()
    path = BASE / 'reader-observation.sock'
    owner = os.getpid()
    created = None
    directory = node = None

    def guard():
        require(os.getpid() == owner and os.geteuid() == os.getegid() == 0
                and lock.fd == 9 and lock.check() == held)
        parent = os.fstat(directory)
        require(parent.st_uid == 0 and not parent.st_mode & 0o022
                and BASE.resolve(strict=True) == BASE and os.path.samestat(parent, BASE.lstat()))
        if created is not None:
            current = os.stat(path.name, dir_fd=directory, follow_symlinks=False)
            require(os.path.samestat(created, current) and stat.S_ISSOCK(current.st_mode)
                    and current.st_uid == current.st_gid == 0 and current.st_nlink == 1
                    and stat.S_IMODE(current.st_mode) == 0o600)
        remaining = expires - time.monotonic()
        require(0 < remaining <= 90)
        return min(remaining, 1.0)

    def refresh(*, force=False):
        nonlocal next_check
        guard()
        if force or time.monotonic() >= next_check:
            result = verify()
            require(result is None or result is True)
            guard()
            next_check = time.monotonic() + 3
        return guard()

    def serve(peer):
        credentials = struct.Struct('3i')
        pid, uid, gid = credentials.unpack(peer.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, credentials.size))
        require(pid > 0 and uid == gid == 0)

        def expect(frame):
            while frame:
                peer.settimeout(refresh())
                try:
                    piece = peer.recv(len(frame) + 1)
                except socket.timeout:
                    continue
                require(piece and frame.startswith(piece))
                frame = frame[len(piece):]
            guard()

        expect(b'OBSERVE\n')
        peer.settimeout(refresh(force=True))
        # Reject a pipelined DONE, trailing input or premature disconnect.
        require(not select.select([peer], [], [], 0)[0])
        peer.sendall(b'READY\n')
        expect(b'DONE\n')
        refresh(force=True)
        require(not select.select([peer], [], [], 0)[0])
        peer.shutdown(socket.SHUT_WR)
        while True:
            peer.settimeout(refresh())
            try:
                require(peer.recv(1) == b'')
                break
            except socket.timeout:
                continue
        refresh(force=True)

    try:
        try:
            require(threading.current_thread() is threading.main_thread()
                    and type(lock) is InheritedHost and lock.fd == 9
                    and type(deadline) in (float, int) and math.isfinite(deadline)
                    and deadline > started and callable(verify))
            expires = min(deadline, started + 90)
            next_check = started
            held = lock.check()
            directory = os.open(BASE, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY | os.O_CLOEXEC)
            refresh(force=True)
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
                # Bind exclusively. Never unlink an existing name, even on EADDRINUSE.
                mask = os.umask(0o177)
                try:
                    listener.bind(os.fspath(path))
                finally:
                    os.umask(mask)
                node = os.open(path.name, os.O_PATH | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=directory)
                info = os.fstat(node)
                require(stat.S_ISSOCK(info.st_mode) and info.st_uid == info.st_gid == 0
                        and stat.S_IMODE(info.st_mode) == 0o600 and info.st_nlink == 1)
                created = info
                guard()
                listener.listen(1)
                while True:
                    listener.settimeout(refresh())
                    try:
                        peer, _ = listener.accept()
                        break
                    except socket.timeout:
                        continue
                with peer:
                    listener.close()
                    serve(peer)
                    guard()
        finally:
            try:
                if created is not None and os.getpid() == owner:
                    named = os.stat(path.name, dir_fd=directory, follow_symlinks=False)
                    require(os.path.samestat(created, named))
                    os.unlink(path.name, dir_fd=directory)
            finally:
                try:
                    if node is not None:
                        os.close(node)
                finally:
                    if directory is not None:
                        os.close(directory)
    except Exception:
        raise RuntimeError('ERP_READER_OBSERVATION_HOLD') from None
