"""Primary-only terminal observation. No listener, acknowledgement or grant."""
from contextlib import contextmanager
from copy import deepcopy
import hashlib
import os
from pathlib import Path
import re
import stat
import threading
import time

from erp_native_release import RELEASE, ROOT, observer
from erp_sms_checkpoint import _same_json
from erp_sms_completed_readback import _completed_readback
from erp_sms_lease import _private, _require
from erp_sms_return import sms_installation_bytes
from native_advisory import InheritedHost
from native_checkpoint import _canonical, _paths


@contextmanager
def _terminal_source(*, lock, guard, advisory_pid, identity, passed, report_pins,
                     installation, reference, stored, checkpoint_hash, frozen,
                     file_pin, terminal, deadline):
    """Borrow inside _finish_journal after after_finish(), before holder teardown.

    terminal is the complete after_finish() tuple. file_pin is the original
    _finish_checkpoint coordination pin. Each read returns the three values
    consumed by the private custody_source protocol. The wire shape alone
    cannot distinguish this observation from the earlier installation.
    """
    live = failed = observed = False
    error = 'ERP_SMS_TERMINAL_SOURCE_HOLD'
    try:
        _require(type(lock) is InheritedHost and lock.fd == 9 and callable(guard)
                 and Path.cwd() == ROOT and os.geteuid() == os.getegid() == 0
                 and type(deadline) is float and 0 < deadline - time.monotonic() <= 900
                 and type(terminal) is tuple and len(terminal) == 3 and terminal[0] == 'COMPLETED'
                 and type(installation) is bytes and 0 < len(installation) <= 16384
                 and hashlib.sha256(installation).hexdigest() == stored)
        pid, held, host = os.getpid(), lock.check(), observer()
        database, session, catalog, facts, pins, checkpoint_pin, end = deepcopy(
            (identity, passed, reference, frozen, report_pins, file_pin, terminal))
        operation, release = session['deploymentId'], session['releaseId']
        _require(re.fullmatch(RELEASE, operation) and operation == 'deploy-' + release
                 and session['phase'] == 'GATES_PASSED'
                 and catalog['deploymentId'] == operation
                 and catalog['targetCommit'] == session['targetCommit']
                 and sms_installation_bytes(database, catalog) == installation)
        reports = ROOT / 'reports/deploy'
        final = reports / (operation + '.journal.jsonl')
        _, named, digest = end
        fields = ('database', 'databaseOid', 'systemIdentifier', 'operator', 'peerRole', 'auth')

        def check():
            _require(live and os.getpid() == pid and threading.current_thread() is threading.main_thread()
                     and time.monotonic() < deadline and lock.check() == held
                     and identity == database and _same_json(passed, session)
                     and _same_json(reference, catalog) and _same_json(frozen, facts)
                     and report_pins == pins and file_pin == checkpoint_pin and terminal == end
                     and guard() is None and lock.check() == held and time.monotonic() < deadline)

        def journal():
            check()
            for name in ('active-deployment.jsonl', 'active-deployment-session.json'):
                try:
                    (reports / name).lstat()
                except FileNotFoundError:
                    continue
                raise RuntimeError(error)
            host.trusted(final)

            def match(info):
                _require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
                         and stat.S_IMODE(info.st_mode) == 0o600 and 0 < info.st_size <= 8 * 1024**2
                         and (info.st_dev, info.st_ino, info.st_size, info.st_ctime_ns, info.st_mtime_ns) == named)

            match(final.lstat())
            with os.fdopen(os.open(final, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as stream:
                match(os.fstat(stream.fileno()))
                raw = stream.read(named[2] + 1)
                _require(len(raw) == named[2] and hashlib.sha256(raw).hexdigest() == digest)
                match(os.fstat(stream.fileno()))
                match(final.lstat())

        def metadata():
            path = _paths(operation, release)[2]
            document, stamp = _private(host, path, 0o600, 64 * 1024**2)
            _require(stamp == checkpoint_pin)
            original = document['canonicalMetadata']
            _require(original['deploymentId'] == original['id'] == operation
                     and original['releaseId'] == release and original['targetCommit'] == session['targetCommit']
                     and original['checksum'] == checkpoint_hash and 'smsInstallation' not in original
                     and original['directCatalogReceiptSha256'] == facts['paper']
                     and _same_json(original['rollbackReleaseSet'], session['rollbackReleaseSet'])
                     and _same_json(original['sourceDatabase'], dict(name=database['database'],
                                    oid=database['databaseOid'], systemIdentifier=database['systemIdentifier']))
                     and hashlib.sha256(_canonical(original)).hexdigest() == document['canonicalMetadataSha256'])
            _require(_same_json(document, dict(original, canonicalMetadata=original,
                     canonicalMetadataSha256=document['canonicalMetadataSha256'],
                     metadataPath=original['localPath'] + '.json')))
            return original

        def custody_source():
            nonlocal failed, observed
            _require(live and not failed)
            failed = True
            try:
                journal()
                checkpoint = metadata()
                _require(_completed_readback(lock=lock, guard=guard, advisory_pid=advisory_pid,
                         identity=database, passed=session, report_pins=pins, installation=installation,
                         stored=stored, checkpoint_hash=checkpoint_hash, frozen=facts) is None)
                _require(_same_json(metadata(), checkpoint))
                journal()
                check()
                observed = True
                failed = False
                return {key: database[key] for key in fields}, checkpoint, catalog.copy()
            except Exception:
                raise RuntimeError(error) from None

        live = True
        journal()
        check()
    except Exception:
        live = False
        raise RuntimeError(error) from None
    try:
        yield custody_source
        _require(observed and not failed)
        custody_source()
    finally:
        live = False
