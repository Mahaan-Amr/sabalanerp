"""Private post-maintenance observation for the native ERP-only release."""

import os
from pathlib import Path
import subprocess

from erp_native_release import observer
from erp_release_operator import ROOT, require
from erp_sms_checkpoint_marker import _DIRECTORY
from native_advisory import InheritedHost


def _open_ingress(lock, held):
    """Call only after the owner has observed maintenance-off under FD9.

    The caller retains the TRAFFIC_OPENED lease, journal and Nginx mount pins.
    Absence of the marker alone cannot establish that traffic was released.
    """
    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and lock.check() == held
                and os.geteuid() == os.getegid() == 0 and Path.cwd() == ROOT)
        owner = os.getpid()
        host = observer()
        host.trusted(_DIRECTORY, True)
        original = _DIRECTORY.lstat()
        directory = os.open(_DIRECTORY, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
        try:
            def absent():
                require(os.getpid() == owner and lock.check() == held)
                host.trusted(_DIRECTORY, True)
                require(os.path.samestat(original, os.fstat(directory))
                        and os.path.samestat(original, _DIRECTORY.lstat()))
                # A dangling symlink, inaccessible entry or missing parent
                # must never count as a successful marker removal.
                try:
                    os.stat('deployment-maintenance.json', dir_fd=directory, follow_symlinks=False)
                except FileNotFoundError:
                    require(os.path.samestat(original, _DIRECTORY.lstat()) and lock.check() == held)
                else:
                    raise ValueError()

            absent()
            host.probe_ingress(False)
            absent()
            # Use the same two hosts as the native loopback/socket probe.
            # No DNS overrides, inherited proxies, redirects or custom trust.
            for domain, expected in (('sabalanerp.com', b'200'), ('inquiry.sabalanerp.com', b'410')):
                for route in ('/', '/api/ready', '/healthz'):
                    absent()
                    result = subprocess.run(
                        ['/usr/bin/curl', '--disable', '--noproxy', '*', '--proto', '=https',
                         '--connect-timeout', '5', '--max-time', '12', '-sS', '-o', '/dev/null',
                         '-w', '%{http_code}', '--', 'https://' + domain + route],
                        cwd=ROOT, env={'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'},
                        stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=15)
                    absent()
                    require(result.stdout == expected and not result.stderr)
        finally:
            os.close(directory)
        require(os.getpid() == owner and lock.check() == held)
    except Exception:
        raise RuntimeError('ERP_SMS_OPEN_INGRESS_HOLD') from None
