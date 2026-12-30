"""Private control channel between the Maintenance owner and its FD9 child."""

import json
import os
from pathlib import Path
import re
import select
import socket
import struct
import sys
import time

if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from native_advisory import InheritedHost, NativeAdvisory, require
from erp_native_release import RELEASE, ROOT, STATE, observer
from erp_sms_checkpoint_marker import _DIRECTORY
from erp_sms_lease import _private
from native_provision import _write


_CRED = struct.Struct('3i')


def _packet(channel, pid):
    frame, ancillary, flags, _ = channel.recvmsg(65, socket.CMSG_SPACE(_CRED.size))
    require(flags & ~socket.MSG_EOR == 0 and len(frame) == 33)
    (level, kind, value), = ancillary
    require(level == socket.SOL_SOCKET and kind == socket.SCM_CREDENTIALS
            and _CRED.unpack(value) == (pid, 0, 0))
    return frame


def _pair_channel():
    local, remote = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
    try:
        for endpoint in (local, remote):
            endpoint.setsockopt(socket.SOL_SOCKET, socket.SO_PASSCRED, 1)
        return local, remote
    except BaseException:
        local.close()
        remote.close()
        raise


def _exchange_observer(channel, holder, check_stage, deadline):
    owner = os.getpid()

    def compare(stage, digest):
        check_stage()
        require(os.getpid() == owner and holder.poll() is None and type(digest) is bytes and len(digest) == 32)
        frame = stage + digest
        remaining = deadline - time.monotonic()
        require(remaining > 0)
        channel.settimeout(min(10, remaining))
        require(channel.send(frame) == len(frame) and _packet(channel, holder.pid) == frame)
        check_stage()
        require(holder.poll() is None and time.monotonic() < deadline)
    return compare


class _ExchangeLock(NativeAdvisory):
    """Only this owner can bind the original session to a witnessed pair."""

    def observe(self, step, digest):
        from erp_sms_exchange_pair import _exchange_pair_sql
        host = observer()
        session = ROOT / 'reports/deploy/active-deployment-session.json'
        pending = _DIRECTORY / 'pending-restore.json'

        def read():
            state, stamp = _private(host, session, 0o600, 1024**2)
            require(state['phase'] == 'ROLLBACK_STARTED' and state['deploymentId'] == self._operation
                    and state['releaseId'] == self._operation.removeprefix('deploy-')
                    and state['bootstrap'] is False and re.fullmatch('[a-f0-9]{64}', state['leaseToken']))
            record, pin = _private(host, pending, 0o600, 1024**2)
            require(pin[1] == digest and record['operationId'] == 'rollback-' + self._operation
                    and record['phase'] == ('FILES_PROMOTED' if step == 0 else 'DATABASE_PROMOTED'))
            return stamp, record, pin

        self.check()
        stamp, record, pin = read()
        if step == 0:
            require(self._exchange is None)
            self._original = stamp, record
            self._exchange = _exchange_pair_sql(pin=self._pin, operation=self._operation, session=self.session,
                journal=(record['stagedDatabase'], record['safetyDatabase'], record['protectedCatalogRestore'], pin))
        else:
            require(step == 1 and self._exchange is not None and
                    (stamp, record) == (self._original[0], dict(self._original[1], phase='DATABASE_PROMOTED')))
        self.check()
        require(self._direction == ('before' if step == 0 else 'after') and read() == (stamp, record, pin))


def _hold(operation, parent):
    require(Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0
            and re.fullmatch(RELEASE, operation) and parent == os.getppid() and parent > 1)
    lock = InheritedHost()
    parent_fd = os.pidfd_open(parent)
    try:
        with socket.socket(fileno=0) as channel:
            require(channel.family == socket.AF_UNIX and channel.type == socket.SOCK_SEQPACKET
                    and channel.getsockopt(socket.SOL_SOCKET, socket.SO_PASSCRED) == 1
                    and _CRED.unpack(channel.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED,
                                                       _CRED.size)) == (parent, 0, 0))
            channel.settimeout(5)
            def alive():
                require(os.getppid() == parent and not select.select([parent_fd], [], [], 0)[0])
            lock.guard_parent(alive)
            receipt = STATE / ('edge-advisory-' + operation + '.json')
            with _ExchangeLock(lock, operation) as guard:
                session = guard.check()
                alive()
                _write(receipt, json.dumps(dict(holder=os.getpid(), session=session)).encode(), 0o400)
                step = 0
                while True:
                    events = select.select([parent_fd, channel], [], [], 5)[0]
                    alive()
                    if channel not in events:
                        require(guard.check() == session)
                        continue
                    frame = _packet(channel, parent)
                    require(step < 2 and frame[:1] == (b'F' if not step else b'D'))
                    guard.observe(step, frame[1:])
                    require(guard.check() == session)
                    alive()
                    require(channel.send(frame) == len(frame))
                    step += 1
    finally:
        os.close(parent_fd)


if __name__ == '__main__':
    try:
        require(len(sys.argv) == 4 and sys.argv[1] == 'hold-edge')
        _hold(sys.argv[2], int(sys.argv[3]))
    except Exception:
        raise SystemExit(75) from None
