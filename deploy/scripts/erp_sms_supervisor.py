"""Private adapter for the native SMS boundary. No CLI or grant writer.

A hold must keep Maintenance, the receipts and the owner fence intact. A
failed attempt is never evidence of rollback, even if the client exited.
"""
import json
import re
import subprocess
import threading
import time

from erp_sms_postcommit import _verify_sms_postcommit
from erp_sms_attempt import _record_sms_attempt
from erp_sms_boundary import _transaction_boundary
from native_host_packages import _lock


_DOCKER = ('/usr/bin/docker', '--host=unix:///var/run/docker.sock')
_INSPECT = ('{{json .Id}} {{json .Name}} {{json .Image}} {{json .Path}} '
            '{{json .Args}} {{json .HostConfig.AutoRemove}} '
            '{{json .HostConfig.NetworkMode}} {{json .State.Status}}')
_COMMAND = ('scripts/with-backend-control-ownership.sh', 'node',
            'dist/scripts/deployment-owned-migrations.js', '--apply-native-sms-tracking')


def _require(ok):
    if not ok:
        raise RuntimeError('ERP_SMS_SUPERVISION_HOLD')


def _supervised_sms_boundary(*, lock, session, identity, pin, advisory_pid, deadline):
    """Same preparation as _transaction_boundary, with its callback kept local.

    Only the protected owner may call run after independent approval and
    publication. It owns persistent attempt fencing across process loss.
    """
    operation = session['deploymentId']
    image = session['controlImage']
    _require(re.fullmatch(r'deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release', operation)
             and re.fullmatch('sha256:[a-f0-9]{64}', image))
    name = 'sabalan-sms-' + operation
    held = lock.check()
    drain, grant, execute = _transaction_boundary(
        lock=lock, session=session, identity=identity, pin=pin,
        advisory_pid=advisory_pid, deadline=deadline)
    attempt = threading.Lock()

    def remaining():
        # No lease query, parent callback or heartbeat connection here.
        _require(_lock() == held and session['deploymentId'] == operation
                 and session['controlImage'] == image and session['phase'] == 'MUTATION_STARTED')
        seconds = deadline - time.monotonic()
        _require(0 < seconds <= 900)
        return seconds

    def observe(*, selector=None, container=None):
        if container is None:
            _require(selector == by_name or re.fullmatch('id=[a-f0-9]{64}', selector))
            args = ('ps', '--all', '--quiet', '--no-trunc', '--filter', selector)
        else:
            _require(selector is None and re.fullmatch('[a-f0-9]{64}', container))
            args = ('inspect', '--type=container', '--format', _INSPECT, container)
        result = subprocess.run((*_DOCKER, *args), stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'},
                                timeout=min(remaining(), 10), check=True)
        remaining()
        _require(len(result.stdout) <= 4096)
        return result.stdout

    by_name = 'name=^/' + name + '$'

    def supervise(argv, env, consume, pins):
        # The only caller is the verified-input scope in _transaction_boundary.
        # Its reader compares child.args against the complete original argv.
        _require(type(argv) is tuple and argv[:9] == (*_DOCKER, 'run', '--rm', '--name', name,
                 '--pull=never', '--network=none', '--read-only') and argv[-5:] == (image, *_COMMAND)
                 and argv.count('--name') == 1 and env['DEPLOYMENT_ID'] == operation
                 and env['DEPLOYMENT_CONTROL_IMAGE'] == image and not observe(selector=by_name))
        remaining()
        _record_sms_attempt(lock=lock, session=session, advisory_pid=advisory_pid,
                            deadline=deadline, **pins)
        remaining()
        child = subprocess.Popen(argv, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                 stderr=subprocess.DEVNULL, bufsize=0, close_fds=True)
        try:
            # The reader needs a live process and an untouched pipe. A child
            # that exits before we can bind its exact container stays on hold.
            while True:
                _require(child.poll() is None)
                raw = observe(selector=by_name)
                if raw:
                    break
                time.sleep(min(0.05, remaining()))
            _require(re.fullmatch(rb'[a-f0-9]{64}\n', raw))
            cid = raw[:-1].decode('ascii')
            line = observe(container=cid)
            expected = (cid, '/' + name, image, 'sh', list(_COMMAND), True, 'none')
            prefix = ' '.join(json.dumps(value, separators=(',', ':')) for value in expected)
            _require(line in ((prefix + ' "created"\n').encode(), (prefix + ' "running"\n').encode()))
            _require(observe(selector=by_name) == raw and child.poll() is None)
            remaining()
            # The existing reader enforces bounded EOF, kernel exit status
            # and wait() before its first catalog connection.
            _require(consume(child) is None and child.returncode == 0 and child.stdout.closed)
            # Never interpret a failing inspect as proof of absence. Require
            # successful Engine listings for both the original ID and name.
            _require(not observe(selector='id=' + cid) and not observe(selector=by_name))
            remaining()
        finally:
            # Only reap our local Docker client. Never signal, remove, retry
            # or claim to have stopped a possibly still-running container.
            if child.poll() is None:
                child.kill()
            child.stdout.close()
            child.wait(timeout=2)

    def run(*, grant_digest, drain_digest, hold_digest):
        try:
            # Never release, including on rejected inputs or failed launch.
            _require(attempt.acquire(blocking=False))
            remaining()
            pins = dict(grant_digest=grant_digest, drain_digest=drain_digest, hold_digest=hold_digest)

            def launch(argv, env, consume):
                return supervise(argv, env, consume, pins)

            result, reference = execute(**pins, supervise=launch)
            remaining()
            read_catalog = _verify_sms_postcommit(
                lock=lock, session=session, identity=identity, advisory_pid=advisory_pid,
                deadline=deadline, installation_bytes=result, reference=reference, **pins)
            remaining()
            # Preserve the child's original result independently of the
            # installation bytes. Neither is approval to open traffic.
            return result, reference, read_catalog
        except Exception:
            raise RuntimeError('ERP_SMS_SUPERVISION_HOLD') from None

    return drain, grant, run
