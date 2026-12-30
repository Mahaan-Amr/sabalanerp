"""Bind after admit-customer-cheques. Read the recorded decision only at GATES_PASSED."""
from copy import deepcopy
import json
import os
from pathlib import Path
import re
import subprocess

from erp_native_release import RELEASE, ROOT, observer, release_lock
from erp_sms_checkpoint import _same_json
from erp_sms_lease import _private, _unique
from native_advisory import InheritedHost
import native_postgres as pg


def _admission_readback(*, lock, identity, session, acquired, advisory_pid, operator_commit):
    """Call after successful original admission under MIGRATIONS_APPLIED.
    Borrow the original LEASE_ACQUIRED session from _acquire_sms_release.
    The returned one-shot check runs before opening traffic, after the owner
    verifies the started backend and completes the original release gates.
    """
    def require(ok):
        if not ok:
            raise ValueError('ERP_SMS_ADMISSION_READBACK_HOLD')

    def guard():
        require(os.getpid() == pid and lock.check() == held and _same_json(identity, database))

    def snapshot(expected):
        guard()
        current, file_pin = _private(host, active, 0o600, 1024**2)
        require(_same_json(current, expected))
        guard()
        return file_pin

    try:
        require(type(lock) is InheritedHost and lock.fd == 9 and type(identity) is dict and type(session) is dict
                and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0)
        pid, held = os.getpid(), lock.check()
        database, original = deepcopy((identity, session))
        operation, release, commit = original['deploymentId'], original['releaseId'], original['targetCommit']
        require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + release
                and re.fullmatch('[a-f0-9]{40}', commit) and original['phase'] == 'MIGRATIONS_APPLIED'
                and original['bootstrap'] is False and 'firstRoleCutover' not in original
                and original['previousApplicationTopology'] == original['targetApplicationTopology'] == 'erp-only'
                and database['database'] == 'sabalanerp' and database['auth'] == 'scram'
                and database['peerRole'] == database['operator'] != 'sabalan_application_runtime')
        # _prepare_sms_release retains the qualification as JSON in the
        # verified session. Compare against the owner's earlier snapshot
        # before projecting just the three public fields into the reader.
        require(type(acquired) is dict and acquired['phase'] == 'LEASE_ACQUIRED'
                and _same_json(original, dict(acquired, phase='MIGRATIONS_APPLIED')))
        value = acquired['customerChequeQualification']
        qualification = json.dumps(value, separators=(',', ':'), allow_nan=False)
        require(0 < len(qualification) < 1024)
        require(type(value) is dict and set(value) == {'receipt', 'lifecycle', 'manifestSha256'}
                and value['receipt'] is True and value['lifecycle'] is True
                and re.fullmatch('[a-f0-9]{64}', value['manifestSha256'])
                and _same_json(original['customerChequeQualification'],
                               json.loads(qualification, object_pairs_hook=_unique)))
        host = observer()
        active = ROOT / 'reports/deploy/active-deployment-session.json'
        snapshot(original)
        expected = dict(original, phase='GATES_PASSED')
        used = False
    except Exception:
        raise RuntimeError('ERP_SMS_ADMISSION_READBACK_HOLD') from None

    def readback():
        nonlocal used
        try:
            require(not used)
            used = True
            from erp_sms_saved_plan import _sms_saved_plan
            def verified():
                release_lock('check-edge-gates', operation, advisory_pid, session_file=active)
                _sms_saved_plan(lock=lock, session=expected, operator_commit=operator_commit, phase='GATES_PASSED')
                return snapshot(expected)

            file_pin = verified()
            here = Path(__file__).resolve().parent
            shell = (here / 'deploy.sh').read_bytes()
            marker = b'read_promotion_state admission '
            require(shell.count(marker) == 1)
            _, body = shell.split(marker)
            header, body = body.split(b"<<'SQL'\n", 1)
            require(b'\n' not in header)
            payload, _ = body.split(b'\nSQL\n', 1)
            require(payload and pg.verify() == database)
            require(verified() == file_pin)
            result = subprocess.run(
                ['/usr/bin/python3', '-ISB', '-X', 'pycache_prefix=/dev/null', here / 'erp_native_release.py', 'read', 'admission',
                 operation, release, commit, qualification],
                input=payload + b'\n', cwd=ROOT, pass_fds=(9,), capture_output=True, timeout=30,
                env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C', 'HOME': '/root'})
            guard()
            require(result.returncode == 0 and not result.stderr and result.stdout == b'READY\n')
            require(pg.verify() == database and verified() == file_pin)
        except Exception:
            raise RuntimeError('ERP_SMS_ADMISSION_READBACK_HOLD') from None

    return readback
