"""Observe first-installation receipt space under the independent owner's lock.

No lock acquisition, inventory selection, reservation or retention authority.
"""
import os
from pathlib import Path


def _require(ok):
    if not ok:
        raise ValueError('ERP_SMS_CUSTODY_PREFLIGHT_UNPROVEN')


def _identity(directory):
    info = os.fstat(directory)
    return info.st_dev, info.st_ino, info.st_ctime_ns, info.st_mtime_ns


def _empty_with_space(directory):
    # installation.json, an orphan checkpoint, a partial record or any
    # unrecognized entry precludes treating this dedicated store as new.
    with os.scandir(directory) as entries:
        _require(next(entries, None) is None)
    fs = os.fstatvfs(directory)
    # _compare_record bounds one receipt at 16384 bytes. Check availability
    # on the custody filesystem itself, not the SFTP archive filesystem.
    _require(not (fs.f_flag & os.ST_RDONLY) and fs.f_frsize > 0 and fs.f_bavail > 0
             and fs.f_bavail * fs.f_frsize >= 16384 and fs.f_favail >= 1)


def check_initial_sms_custody():
    """Run only inside the backup owner's existing hold_locks scope.

    An empty store cannot establish missing history elsewhere. This check is
    specific to the first receipt and must never be used for retry or return.
    """
    try:
        import independent_drill_bootstrap as bootstrap
        import erp_sms_custody as custody

        here = Path(__file__).resolve(strict=True)
        # The bootstrap can be the process's __main__ module. Resolve its
        # fixed filename without importing a second lock ContextVar.
        for module, name in ((bootstrap, 'independent_drill_bootstrap.py'), (custody, 'erp_sms_custody.py')):
            _require(Path(module.__file__).resolve(strict=True) == here.with_name(name))
        owner = bootstrap.storage_owner()

        def held():
            _require(bootstrap.storage_owner() == owner == custody._storage_lock(owner[1]))

        held()
        directory = os.open(custody._ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            custody._check_root(directory)
            original = _identity(directory)
            for _ in range(2):
                held()
                custody._check_root(directory)
                _require(_identity(directory) == original)
                _empty_with_space(directory)
                _require(_identity(directory) == original)
                custody._check_root(directory)
            held()
            custody._check_root(directory)
            _require(_identity(directory) == original)
        finally:
            os.close(directory)
    except Exception:
        raise ValueError('ERP_SMS_CUSTODY_PREFLIGHT_UNPROVEN') from None
