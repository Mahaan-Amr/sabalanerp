"""Observe only the original checkpoint Compose child. No command entry point."""

import json
import os
from pathlib import Path
import re
import subprocess
import time

from erp_sms_checkpoint_control import _sms_checkpoint_control
from native_advisory import InheritedHost
from native_source import _docker


def _watch_sms_checkpoint(*, child, lock, notify_running, session, identity, graph, image_inspect, retention_sha256):
    """Call immediately in the original heartbeat-owned process, with FD9 held.

    The owner launches once with DEVNULL streams, keeps its attempt fence and
    must honor the outer heartbeat result even on normal return. A hold never
    authorizes a retry, an unlock, cleanup or a phase transition.
    """
    def require(ok):
        if not ok:
            raise RuntimeError('ERP_SMS_CHECKPOINT_WATCH_HOLD')

    require(type(child) is subprocess.Popen and type(child.pid) is int and child.pid > 1)
    pid = child.pid
    failed = False
    container = None
    selector = None

    def listed(key):
        return _docker('ps', '--all', '--quiet', '--no-trunc', '--filter', key)

    def guard():
        require(os.getppid() == parent and parent > 1 and lock.check() == held)
        require(os.path.samestat(os.fstat(9), os.stat(f'/proc/{parent}/fd/9')))
        require(session['phase'] == 'SERVICES_DRAINED' and session['deploymentId'] == operation
                and session['controlImage'] == image and child.pid == pid)

    def status():
        return os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)

    try:
        require(type(lock) is InheritedHost and child.returncode is None and status() is None)
        parent = os.getppid()
        held = lock.check()
        expected, _ = _sms_checkpoint_control(session=session, identity=identity, graph=graph,
                                              image_inspect=image_inspect, retention_sha256=retention_sha256)
        operation = session['deploymentId']
        image = session['controlImage']
        name = 'sabalan-checkpoint-' + operation
        selector = 'name=^/' + name + '$'
        guard()
        require(type(child.args) in (list, tuple) and list(child.args) == expected
                and child.stdin is None and child.stdout is None and child.stderr is None)
        proc = Path('/proc') / str(pid)
        require(os.path.samefile(proc / 'exe', '/usr/bin/docker')
                and (proc / 'cmdline').read_bytes() == b''.join(os.fsencode(arg) + b'\0' for arg in expected))
        while True:
            guard()
            require(status() is None)
            found = listed(selector)
            if found:
                break
            time.sleep(0.25)
        require(re.fullmatch(rb'[a-f0-9]{64}\n', found))
        container = found[:-1].decode('ascii')
        fields = ('{{json .Id}} {{json .Name}} {{json .Image}} {{json .Path}} {{json .Args}} '
                  '{{json (index .Config.Labels "com.docker.compose.project")}} '
                  '{{json (index .Config.Labels "com.docker.compose.service")}} '
                  '{{json (index .Config.Labels "io.sabalan.deployment.id")}} {{json .State.Status}}')
        line = _docker('inspect', '--type=container', '--format', fields, container)
        values = (container, '/' + name, image, 'sh', expected[-3:], 'sabalanerp', 'deployment', operation)
        prefix = ' '.join(json.dumps(value, separators=(',', ':')) for value in values)
        while line == (prefix + ' "created"\n').encode():
            guard()
            require(listed(selector) == found and status() is None)
            time.sleep(0.25)
            line = _docker('inspect', '--type=container', '--format', fields, container)
        require(line == (prefix + ' "running"\n').encode())
        require(listed(selector) == found and status() is None)
        guard()
        notify_running(child=child)
    except BaseException:
        # Even a failed observation must not unwind past a living backup owner.
        failed = True

    # No deadline, poll(), context-manager cleanup or signals. Observe the
    # kernel status without consuming it before the sole Popen waiter.
    while True:
        try:
            exit_info = status()
            if exit_info is not None:
                break
            if not failed:
                guard()
            time.sleep(1)
        except ChildProcessError:
            raise RuntimeError('ERP_SMS_CHECKPOINT_WATCH_HOLD') from None
        except BaseException:
            failed = True

    try:
        code = child.wait()
        require(container is not None)
        guard()
        # A client failure may leave the original backup running. Keep the
        # heartbeat owner waiting. Once seen after exit it can never pass.
        while listed('id=' + container) or listed(selector):
            failed = True
            time.sleep(2)
        guard()
        require(not failed and exit_info.si_pid == pid and exit_info.si_code == os.CLD_EXITED
                and exit_info.si_status == 0 and code == child.returncode == 0)
    except BaseException:
        raise RuntimeError('ERP_SMS_CHECKPOINT_WATCH_HOLD') from None
