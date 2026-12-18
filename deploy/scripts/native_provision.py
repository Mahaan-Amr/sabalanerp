"""Private host bootstrap step. The protected caller retains ownership and recovery."""
import hashlib
import json
import os
from pathlib import Path
import stat

from native_engine_masks import _absent, _sync

from docker_engine_controller import require
from native_engine_packages import _validate
import native_host_install as install
import native_postgres as pg

PREFIX = install.PREFIX + ["HOST_PACKAGE_STARTED", "HOST_PACKAGE_PID", "HOST_PACKAGE_EXIT",
                           "HOST_PACKAGES_VERIFIED", "POSTGRES_PROVISION_INTENT"]


def reused(rows):
    return len(rows) > 5 and rows[5]['phase'] == 'HOST_REUSE_STARTED'


def validate_packages(rows, operation):
    if reused(rows):
        _validate(rows, install.PREFIX + ['HOST_REUSE_STARTED', 'HOST_ARCHIVES_VERIFIED',
                  'HOST_INVENTORY_VERIFIED', 'HOST_PACKAGES_VERIFIED', 'POSTGRES_PROVISION_INTENT'], operation)
        require(all(row['sha256'] == rows[3]['sha256'] for row in rows[5:9]))
    else:
        _validate(rows, PREFIX, operation)
        require(rows[5]['sha256'] == rows[8]['sha256'] == rows[3]['sha256']
                and type(rows[6]['pid']) is int and rows[6]['pid'] > 0
                and type(rows[7]['status']) is int and rows[7]['status'] == 0)


def provision(host, journal, supervisor, pin, image, password):
    """Require POSTGRES_PROVISION_INTENT immediately after HOST_PACKAGES_VERIFIED.

    Its sha256 binds json.dumps(pin, sort_keys=True).encode(). Pass the trusted
    runtime Path and operator password bytes directly from credential custody.
    This creates only fresh resources. Preserve partial state on any failure.
    """
    rows = install._guard(host, journal, supervisor)
    validate_packages(rows, journal.operation)
    try:
        pg.check_identity(pin, pin)
        require(pin["systemIdentifier"] == supervisor.owner[1][3])
        require(pin["auth"] == "scram" and pin["database"] != "postgres")
        payload = json.dumps(pin, sort_keys=True).encode()
        digest = hashlib.sha256(payload).hexdigest()
        require(rows[-1]["sha256"] == digest)
        require(type(password) is bytes and password and not any(c in password for c in b"\0\r\n"))
        escaped = password.replace(b"\\", b"\\\\").replace(b":", b"\\:")
        credentials = b"".join(
            f"{pg.SOCKET}:5432:{database}:{pin['operator']}:".encode() + escaped + b"\n"
            for database in ("postgres", pin["database"]))
        require(all(len(line) < 1023 for line in credentials.split(b"\n")))

        def guard():
            current = install._guard(host, journal, supervisor)
            require(current == rows)

        _install(guard, journal, rows, payload, digest, image, credentials)
    except BaseException:
        journal.record("CONTROLLED_RECOVERY", unresolved=True)
        raise

UNITS = Path("/etc/systemd/system")
SCRIPT_SHA = "98bfd74257990b6820866546fc17a55824e5ac795e169168556b987b5dd450eb"


def _parents():
    for path in (pg.BASE, pg.DATA.parent, UNITS / pg.UNIT, Path(pg.SOCKET)):
        for parent in path.parents:
            info = parent.lstat()
            require(info.st_uid == 0 and stat.S_ISDIR(info.st_mode) and not info.st_mode & 0o022)
            require(not set(os.listxattr(parent)) & {"system.posix_acl_default", "system.posix_acl_access"})


def _inactive(installed):
    for name in pg.UNIT_DIGESTS:
        output = install.review._read("/usr/bin/systemctl", "show", name, "--all",
                                      "--property=ActiveState,SubState,LoadState,MainPID,UnitFileState")
        state = dict(line.split("=", 1) for line in output.decode().splitlines())
        require(state["ActiveState"] == "inactive" and state["SubState"] == "dead")
        if installed:
            require(state["LoadState"] == "loaded" and state["MainPID"] == "0"
                    and state["UnitFileState"] == ("disabled" if name == pg.UNIT else "static"))
        else:
            require(state["LoadState"] == "not-found" and not state.get("UnitFileState"))


def _write(path, content, mode):
    with os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600), "wb") as stream:
        stream.write(content)
        stream.flush()
        os.fchmod(stream.fileno(), mode)
        os.fsync(stream.fileno())
    pg.owned(path, stat.S_ISREG, mode)
    require(path.read_bytes() == content)
    _sync(path.parent)


def _install(guard, journal, rows, payload, digest, image, credentials):
    import grp
    import pwd
    require(os.geteuid() == os.getegid() == 0)
    _parents()
    for path in (pg.BASE, pg.DATA.parent, Path(pg.SOCKET)):
        _absent(path)
    if not reused(rows):
        for name in (pg.ACCOUNT, pg.CLIENTS):
            for lookup in (grp.getgrnam, pwd.getpwnam):
                try:
                    lookup(name)
                except KeyError:
                    continue
                require(False)
    source = Path(pg.__file__)
    script = source.read_bytes()
    require(hashlib.sha256(script).hexdigest() == SCRIPT_SHA)
    units = {}
    for name, expected in pg.UNIT_DIGESTS.items():
        _absent(UNITS / name)
        _absent(UNITS / (name + ".d"))
        content = (source.parent.parent / "systemd" / name).read_bytes()
        require(hashlib.sha256(content).hexdigest() == expected)
        units[name] = content
    info = install._trusted(image)
    require(stat.S_IMODE(info.st_mode) == 0o600 and 0 < info.st_size <= 512 * 1024**2)
    runtime = image.read_bytes()
    require(hashlib.sha256(runtime).hexdigest() == pg.IMAGE_SHA)
    _inactive(False)
    guard()
    journal.record("POSTGRES_PROVISION_STARTED", sha256=digest)
    current = json.loads(journal.path.read_bytes().splitlines()[-1])
    require(current["phase"] == "POSTGRES_PROVISION_STARTED" and current["sha256"] == digest
            and current["operation"] == journal.operation)
    rows.append(current)
    if not reused(rows):
        for name in (pg.ACCOUNT, pg.CLIENTS):
            guard()
            install.review._read("/usr/sbin/groupadd", "--system", name)
        guard()
        install.review._read("/usr/sbin/useradd", "--system", "--no-create-home", "--no-user-group",
                             "--home-dir", "/nonexistent", "--gid", pg.ACCOUNT, "--shell", "/usr/sbin/nologin",
                             "--no-log-init", pg.ACCOUNT)
    for directory in (pg.BASE, pg.DATA.parent):
        guard()
        directory.mkdir(mode=0o700)
        directory.chmod(0o755)
        pg.owned(directory, stat.S_ISDIR, 0o755)
        _sync(directory.parent)
    for name, content, mode in (("native_postgres.py", script, 0o644), ("runtime.raw", runtime, 0o600),
                                ("pin.json", payload, 0o600), ("pgpass", credentials, 0o600)):
        guard()
        _write(pg.BASE / name, content, mode)
    guard()
    pg.preflight(configure=True, before_capture=True)
    for path in pg.CONFIG.iterdir():
        with path.open("rb") as stream:
            os.fsync(stream.fileno())
    _sync(pg.CONFIG)
    _sync(pg.BASE)
    for name, content in units.items():
        guard()
        _write(UNITS / name, content, 0o644)
    guard()
    install.review._read("/usr/bin/systemctl", "daemon-reload")
    pg.preflight(before_capture=True)
    for name, content, mode in (("native_postgres.py", script, 0o644), ("pin.json", payload, 0o600),
                                ("pgpass", credentials, 0o600)):
        pg.owned(pg.BASE / name, stat.S_ISREG, mode)
        require((pg.BASE / name).read_bytes() == content)
    clients = grp.getgrnam(pg.CLIENTS)
    require(not clients.gr_mem and all(u.pw_gid != clients.gr_gid for u in pwd.getpwall())
            and all(g.gr_gid != clients.gr_gid or g.gr_name == pg.CLIENTS for g in grp.getgrall()))
    _absent(Path(pg.SOCKET))
    _inactive(True)
    guard()
    journal.record("POSTGRES_PROVISION_VERIFIED", sha256=digest)
