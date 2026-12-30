"""Read-only dispatch attestation for the drained native ERP checkpoint."""

import os
from pathlib import Path
import re
import subprocess

from erp_native_release import observer, release_lock
from erp_release_operator import ENV_FILE, ROOT, require
from erp_sms_checkpoint_marker import _checkpoint_marker
from erp_sms_lease import _private
from erp_sms_owner_sources import _SOURCES
from erp_sms_saved_plan import _sms_saved_plan
from native_advisory import InheritedHost


def _attest_dispatch(*, lock, session, pin, advisory_pid):
    """Call between the owner's heartbeats, before BEFORE_CHECKPOINT retention."""
    try:
        require(type(lock) is InheritedHost and type(advisory_pid) is int and advisory_pid > 1
                and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0
                and session['phase'] == 'SERVICES_DRAINED' and session['bootstrap'] is False
                and session['previousApplicationTopology'] == session['targetApplicationTopology'] == 'erp-only'
                and session['maintenanceImages']['content']['uploadPolicy'] == 'no-malware-scan')
        held = lock.check()
        host = observer()
        scripts = Path(__file__).parent
        operator = scripts.parents[1].name.removeprefix('operator-')
        require({'erp_sms_dispatch_guard.py', 'legacy-backend-signal.py',
                 'dispatch-volume-transition.py'} <= set(_SOURCES))
        raw = _sms_saved_plan(lock=lock, session=session, operator_commit=operator, phase='SERVICES_DRAINED')
        operation = session['deploymentId']
        release = session['releaseId']
        backend = pin['fleet']['backend']['container']
        image = session['rollbackReleaseSet']['backend']
        require(re.fullmatch('[a-f0-9]{64}', backend) and re.fullmatch('sha256:[a-f0-9]{64}', image)
                and pin['fleet']['backend']['image'] == image)
        compose = ROOT / 'docker-compose.prod.yml'
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        drain = ROOT / '.deploy-state' / ('legacy-backend-drain-' + operation + '.json')
        native = Path('/etc/sabalan-postgres/pin.json')
        env = dict(PATH='/usr/bin:/bin', LC_ALL='C', DEPLOYMENT_ID=operation,
                   DEPLOYMENT_RELEASE_ID=release, DEPLOYMENT_PHASE='SERVICES_DRAINED',
                   DEPLOYMENT_APPLICATION_TOPOLOGY='erp-only', SABALAN_EDGE_ADVISORY_PID=str(advisory_pid))

        def inputs():
            require(lock.check() == held)
            host.trusted(native)
            plan, drain_pin = _private(host, drain, 0o400, 4 * 1024**2)
            previous = plan['snapshot']['container']
            require(plan['deploymentId'] == operation and plan['releaseId'] == release
                    and previous['kind'] == 'NATIVE_WRAPPER_NOT_REQUIRED'
                    and previous['containerId'] == backend and previous['image'] == image
                    and not os.path.lexists(drain.with_suffix('.signal-intent.json')))
            current, active_pin = _private(host, active, 0o600, 1024**2)
            require(current == session)
            return drain_pin, active_pin, host.file_digest(compose), host.file_digest(ENV_FILE), host.file_digest(native)

        original = inputs()
        marker = _checkpoint_marker(lock=lock, session=session, pin=pin)

        def stopped():
            require(inputs() == original)
            release_lock('check-edge-drain', operation, advisory_pid, session_file=active)
            marker()
            result = subprocess.run(['/usr/bin/python3', '-ISB', '-X', 'pycache_prefix=/dev/null', scripts / 'legacy-backend-signal.py',
                                     '--assert-current-stopped', compose, ENV_FILE, image, drain, active],
                                    cwd=ROOT, env=env, pass_fds=(9,), stdin=subprocess.DEVNULL,
                                    capture_output=True, check=True)
            require(not result.stdout and not result.stderr and lock.check() == held)

        _public_maintenance(lock, held)

        stopped()
        result = subprocess.run(['/usr/bin/python3', '-ISB', '-X', 'pycache_prefix=/dev/null', scripts / 'dispatch-volume-transition.py',
                                 'attest', compose, ENV_FILE, backend, image],
                                cwd=ROOT, env=env, pass_fds=(9,), stdin=subprocess.DEVNULL,
                                capture_output=True, check=True)
        require(result.stdout == b'mounted\n' and not result.stderr and lock.check() == held)
        stopped()
        require(inputs() == original and _sms_saved_plan(
            lock=lock, session=session, operator_commit=operator, phase='SERVICES_DRAINED') == raw)
        require(lock.check() == held)
    except Exception:
        raise RuntimeError('ERP_SMS_DISPATCH_UNPROVEN') from None


def _public_maintenance(lock, held):
    # The marker probes local ingress. Also verify both public hostnames
    # through public DNS, without inheriting proxy or curl configuration.
    settings = [line for line in ENV_FILE.read_text().splitlines()
                if line.startswith(('DOMAIN=', 'INQUIRY_DOMAIN='))]
    for key in ('DOMAIN', 'INQUIRY_DOMAIN'):
        domain, = [line.partition('=')[2] for line in settings if line.startswith(key + '=')]
        require(re.fullmatch(r'[A-Za-z0-9.-]+(?::[0-9]{1,5})?', domain) and lock.check() == held)
        result = subprocess.run(['/usr/bin/curl', '--disable', '--noproxy', '*', '--proto', '=https',
                                 '--connect-timeout', '5', '--max-time', '12', '-sS', '-o', '/dev/null',
                                 '-w', '%{http_code}', '--', 'https://' + domain + '/'],
                                cwd=ROOT, env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'},
                                stdin=subprocess.DEVNULL, capture_output=True, check=True)
        require(result.stdout == b'503' and not result.stderr and lock.check() == held)
