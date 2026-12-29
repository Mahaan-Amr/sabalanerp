"""One-shot heartbeat barrier for the original, single-threaded checkpoint owner."""

import os
import re
import select
import subprocess
import time

from erp_native_release import RELEASE
from native_host_packages import _lock


def _checkpoint_sync(*, session, deadline):
    """Call under FD9 after the final heartbeat, immediately before fork.

    Parent calls wait_started(child_pid). The direct child calls child_side()
    before quiet checks, then calls the returned notifier only inside the
    existing watcher after matching the running container. The deadline is
    absolute monotonic time, bounded by the owner's remaining lease budget.

    This pipe only orders renewal. Failure is sticky: retain ownership and
    wait for original work even on timeout. Neither end reaps or signals it.
    """
    def require(ok):
        if not ok:
            raise RuntimeError('ERP_SMS_CHECKPOINT_SYNC_HOLD')

    parent = os.getpid()
    held = _lock()
    operation = session['deploymentId']
    require(re.fullmatch(RELEASE, operation) and session['phase'] == 'SERVICES_DRAINED'
            and type(deadline) in (int, float) and 0 < deadline - time.monotonic() <= 180)
    reader, writer = os.pipe2(os.O_CLOEXEC | os.O_NONBLOCK)
    used = False

    def check():
        require(_lock() == held and session['deploymentId'] == operation
                and session['phase'] == 'SERVICES_DRAINED' and time.monotonic() < deadline)

    def message(pid):
        return f'{operation} {pid} running\n'.encode('ascii')

    def wait_started(child_pid):
        nonlocal used
        require(not used and os.getpid() == parent)
        used = True
        try:
            os.close(writer)
            check()
            require(type(child_pid) is int and child_pid > 1)
            expected = message(child_pid)
            flags = os.WEXITED | os.WNOHANG | os.WNOWAIT
            require(os.waitid(os.P_PID, child_pid, flags) is None)
            ready, _, _ = select.select([reader], [], [], max(0, deadline - time.monotonic()))
            require(ready == [reader] and os.read(reader, len(expected) + 1) == expected)
            require(os.waitid(os.P_PID, child_pid, flags) is None)
            check()
        except Exception:
            raise RuntimeError('ERP_SMS_CHECKPOINT_SYNC_HOLD') from None
        finally:
            os.close(reader)

    def child_side():
        nonlocal used
        require(not used and os.getppid() == parent)
        used = True
        os.close(reader)
        pid = os.getpid()
        sent = False

        def notify_running(*, child):
            nonlocal sent
            require(not sent and os.getpid() == pid)
            sent = True
            try:
                check()
                require(os.getppid() == parent and type(child) is subprocess.Popen
                        and child.returncode is None and child.pid > 1
                        and os.waitid(os.P_PID, child.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT) is None)
                raw = message(pid)
                require(os.write(writer, raw) == len(raw))
            except Exception:
                raise RuntimeError('ERP_SMS_CHECKPOINT_SYNC_HOLD') from None
            finally:
                os.close(writer)

        return notify_running

    def cancel():
        nonlocal used
        require(not used and os.getpid() == parent)
        used = True
        os.close(writer)
        os.close(reader)

    return wait_started, child_side, cancel
