"""Host PostgreSQL identity gate. No service lifecycle or release authority."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import time

IMAGE_SHA = "98c40bbcb9cceb65ebd9f6cb00e117f05e4ada0858ba3e78a8e98fdccb25ba4d"
BASE = Path("/etc/sabalan-postgres")
IMAGE = BASE / "runtime.raw"
CONFIG = BASE / "config"
DATA = Path("/var/lib/sabalan-postgres/data")
GUEST = "/var/lib/postgresql/data"
SOCKET = "/run/sabalan-postgres"
ACCOUNT = "sabalan-postgres"
CLIENTS = "sabalan-pg-client"
UNIT = ACCOUNT + ".service"
PSQL = "/usr/lib/postgresql/16/bin/psql"
ENV = {"PATH": "/usr/bin:/bin", "LC_ALL": "C", "PGCONNECT_TIMEOUT": "4",
       "PGCLIENTENCODING": "UTF8", "PGOPTIONS": "-c default_transaction_read_only=on -c statement_timeout=10000 -c search_path=pg_catalog"}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def check_identity(pin, observed):
    names = ("database", "operator")
    require(set(pin) - {"peerRole"} == {*names, "auth", "systemIdentifier", "databaseOid", "imageSha256"}
            and all(type(v) is str for v in pin.values())
            and all(re.fullmatch("[a-zA-Z_][a-zA-Z_0-9]{0,62}", pin[k]) for k in names)
            and pin["auth"] in ("peer", "scram")
            and (pin["auth"] != "scram" or pin.get("peerRole", pin["operator"]) == pin["operator"])
            and pin.get("peerRole", pin["operator"]) in (pin["operator"], "sabalan_host_admin")
            and re.fullmatch("[1-9][0-9]{0,19}", pin["systemIdentifier"])
            and re.fullmatch("[1-9][0-9]{0,9}", pin["databaseOid"])
            and pin["imageSha256"] == IMAGE_SHA, "invalid PostgreSQL pin")
    require(all(observed.get(k) == v for k, v in pin.items()), "PostgreSQL identity drift")


def query_command(pin, sql=None):
    check_identity(pin, pin)
    if sql is not None:
        require(len(sql) <= 65536 and hashlib.sha256(sql.encode()).hexdigest() ==
                "b6f3c3df1a11773d167809fc59dd6a78904d7f62eba4f2862d9113f6f55ab078",
                "unapproved observation")
    database = pin["database"]
    if pin["auth"] == "scram":
        database = f"dbname={database} require_auth=scram-sha-256 passfile={BASE}/pgpass"
    statement = f"""BEGIN READ ONLY;
SET LOCAL search_path=pg_catalog;
SET LOCAL statement_timeout='10s';
SELECT json_build_object('systemIdentifier', (pg_control_system()).system_identifier::text,
    'database', current_database(), 'databaseOid', d.oid::text, 'peerRole', current_user,
    'operator', (SELECT rolname FROM pg_roles WHERE rolname='{pin["operator"]}' AND rolcanlogin),
    'observation', ({sql or 'NULL'}))
FROM pg_database d WHERE d.datname=current_database()
    AND current_setting('server_version_num')='150016'
    AND current_setting('transaction_read_only')='on'
    AND current_setting('is_superuser')='on'
    AND current_setting('data_directory')='{GUEST}'
    AND current_setting('listen_addresses')=''
    AND current_setting('unix_socket_directories')='{SOCKET}'
    AND current_setting('hba_file')='/mnt/pg_hba.conf'
    AND current_setting('ident_file')='/mnt/pg_ident.conf'
    AND NOT pg_is_in_recovery() AND inet_server_addr() IS NULL"""
    return [PSQL, "-XwqAt", "-v", "ON_ERROR_STOP=1", "-h", SOCKET, "-p", "5432",
            "-U", pin.get("peerRole", pin["operator"]), "-d", database, "-c", statement]


EXPECTED = dict(ActiveState="active", SubState="running", RootImage=IMAGE.as_posix(), DropInPaths="",
                FragmentPath="/etc/systemd/system/" + UNIT, User=ACCOUNT, Group=CLIENTS,
                NeedDaemonReload="no", PrivateNetwork="yes")


def unit_pid(properties):
    require(all(properties.get(k) == v for k, v in EXPECTED.items()), "unit drift")
    pid = int(properties["MainPID"])
    require(pid > 1, "inactive PostgreSQL")
    return pid


def config_files(pin, uid, gid):
    check_identity(pin, pin)
    peer = pin.get("peerRole", pin["operator"])
    shared = pin["auth"] == "scram"
    return {
        "passwd": ("root:!:0:0:root:/root:/bin/false\n"
                   f"postgres:!:{uid}:{gid}:postgres:/var/lib/postgresql:/bin/false\n"),
        "group": f"root:!:0:\npostgres:!:{gid}:\n",
        "pg_ident.conf": "" if shared else f"hostroot root {peer}\n",
        "pg_hba.conf": "local all all scram-sha-256\n" if shared else
                       f'local all "{peer}" peer map=hostroot\nlocal all all scram-sha-256\n',
    }


def owned(path, kind, mode, uid=0, gid=0):
    info = path.lstat()
    require(kind(info.st_mode) and info.st_uid == uid and info.st_gid == gid
            and stat.S_IMODE(info.st_mode) == mode
            and (kind != stat.S_ISREG or info.st_nlink == 1), f"unsafe {path}")


UNIT_DIGESTS = {
    UNIT: "23cdb20d5d58d43ca67821cb141b2eafecb329003aa411bb224b839d3aa99b63",
    "sabalan-postgres-check.service": "9d1d2d8d1c54e8c168c8546575e1392a52556bdaa1233552d857679a50351451",
}


def check_fragment(name, properties, data):
    require(properties.get("FragmentPath") == "/etc/systemd/system/" + name
            and properties.get("LoadState") == "loaded"
            and properties.get("DropInPaths") == ""
            and properties.get("NeedDaemonReload") == "no"
            and hashlib.sha256(data).hexdigest() == UNIT_DIGESTS[name], "unit fragment drift")


def verify_units():
    for name in UNIT_DIGESTS:
        path = Path("/etc/systemd/system") / name
        owned(path, stat.S_ISREG, 0o644)
        output = subprocess.check_output(
            ["/usr/bin/systemctl", "show", name, "--all",
             "--property=FragmentPath,LoadState,DropInPaths,NeedDaemonReload"],
            timeout=3, text=True, env=ENV)
        check_fragment(name, dict(line.split("=", 1) for line in output.splitlines()), path.read_bytes())


def check_socket_directory(directory, uid, gid):
    try:
        owned(directory, stat.S_ISDIR, 0o750, uid, gid)
    except FileNotFoundError:
        # First start after boot. Only systemd creates this directory.
        pass


def preflight(configure=False, *, before_capture=False):
    import grp
    import pwd
    require(os.geteuid() == 0, "root only")
    if not configure:
        verify_units()
    for directory in (BASE, DATA.parent):
        owned(directory, stat.S_ISDIR, 0o755)
    for file in (IMAGE, BASE / "pin.json"):
        owned(file, stat.S_ISREG, 0o600)
    pin = json.loads((BASE / "pin.json").read_text())
    check_identity(pin, pin)
    pin.setdefault("peerRole", pin["operator"])
    if pin["auth"] == "scram":
        owned(BASE / "pgpass", stat.S_ISREG, 0o600)
    with IMAGE.open("rb") as stream:
        require(hashlib.file_digest(stream, "sha256").hexdigest() == IMAGE_SHA, "wrong image")

    account = pwd.getpwnam(ACCOUNT)
    uid = account.pw_uid
    gid = grp.getgrnam(CLIENTS).gr_gid
    private = grp.getgrnam(ACCOUNT)
    require(0 < uid < 65534 and 0 < gid < 65534 and gid != account.pw_gid
            and 0 < account.pw_gid == private.gr_gid < 65534
            and account.pw_shell in ("/usr/sbin/nologin", "/sbin/nologin")
            and set(os.getgrouplist(ACCOUNT, private.gr_gid)) == {private.gr_gid}
            and set(private.gr_mem) <= {ACCOUNT}
            and all(u.pw_name == ACCOUNT or (u.pw_uid != uid and u.pw_gid != private.gr_gid)
                    for u in pwd.getpwall())
            and all(g.gr_name == ACCOUNT or g.gr_gid != private.gr_gid for g in grp.getgrall())
            and any(s.startswith((ACCOUNT + ":!", ACCOUNT + ":*"))
                    for s in Path("/etc/shadow").read_text().splitlines()), "unsafe service account")
    check_socket_directory(Path(SOCKET), uid, gid)
    if before_capture:
        require(not os.path.lexists(DATA), 'existing PostgreSQL data')
    else:
        owned(DATA, stat.S_ISDIR, 0o700, uid, private.gr_gid)
    if configure:
        CONFIG.mkdir()
        CONFIG.chmod(0o755)
    owned(CONFIG, stat.S_ISDIR, 0o755)
    files = config_files(pin, uid, gid)
    for name, content in files.items():
        path = CONFIG / name
        if configure:
            with path.open("x", encoding="ascii") as out:
                out.write(content)
            path.chmod(0o644)
        owned(path, stat.S_ISREG, 0o644)
        require(path.read_bytes() == content.encode(), "configuration drift")
    require(set(p.name for p in CONFIG.iterdir()) == set(files), "unexpected config")
    return pin, uid, gid


class Starting(RuntimeError):
    """Socket or SQL connection not yet available. Only wait-ready retries."""


def process(uid, gid):
    import socket
    import struct
    properties = subprocess.check_output(
        ["/usr/bin/systemctl", "show", UNIT, "--all", "--property=" + ",".join([*EXPECTED, "MainPID"])],
        timeout=5, text=True, env=ENV)
    pid = unit_pid(dict(line.split("=", 1) for line in properties.splitlines()))
    proc = Path("/proc") / str(pid)
    root = proc / "root"
    require(proc.stat().st_uid == uid and proc.stat().st_gid == gid
            and (proc / "exe").samefile(root / "usr/local/bin/postgres")
            and (proc / "cwd").samefile(DATA)
            and (root / GUEST[1:]).samefile(DATA)
            and (root / "mnt").samefile(CONFIG)
            and (root / SOCKET[1:]).samefile(SOCKET)
            and not (proc / "ns/net").samefile("/proc/self/ns/net"), "process drift")
    device = root.stat().st_dev
    loop = Path(f"/sys/dev/block/{os.major(device)}:{os.minor(device)}/loop/backing_file")
    require(loop.read_text().strip() == str(IMAGE)
            and os.statvfs(root).f_flag & os.ST_RDONLY, "unexpected mounted image")
    owned(Path(SOCKET), stat.S_ISDIR, 0o750, uid, gid)
    endpoint = Path(SOCKET) / ".s.PGSQL.5432"
    try:
        owned(endpoint, stat.S_ISSOCK, 0o770, uid, gid)
    except FileNotFoundError as error:
        raise Starting("socket unavailable") from error
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(3)
        try:
            client.connect(str(endpoint))
        except (FileNotFoundError, ConnectionRefusedError) as error:
            raise Starting("socket unavailable") from error
        credentials = client.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
        require(struct.unpack("iII", credentials) == (pid, uid, gid), "wrong postmaster")
    return pid, (proc / "stat").read_text().rsplit(")", 1)[1].split()[19]


def bounded_query(command):
    import selectors
    deadline = time.monotonic() + 16
    data = bytearray()
    with subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, env=ENV) as child:
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(child.stdout, selectors.EVENT_READ)
                while True:
                    remaining = deadline - time.monotonic()
                    require(remaining > 0 and selector.select(remaining), "query timeout")
                    part = os.read(child.stdout.fileno(), 65536)
                    if not part:
                        break
                    data.extend(part)
                    require(len(data) <= 1024 * 1024, "oversize response")
            status = child.wait(timeout=deadline - time.monotonic())
            if status == 2 and not data:
                raise Starting("SQL connection unavailable")
            require(status == 0, "query failed")
        finally:
            if child.poll() is None:
                child.kill()
    return json.loads(data)


def observe(sql=None):
    pin, uid, gid = preflight()
    first = process(uid, gid)
    result = bounded_query(query_command(pin, sql))
    require(process(uid, gid) == first, "postmaster changed")
    result["imageSha256"] = IMAGE_SHA
    result["auth"] = pin["auth"]
    check_identity(pin, result)
    if sql is not None:
        require(type(result["observation"]) is dict, "missing observation")
    identity = dict(pin, unit=UNIT, pid=first[0], dataDirectory=str(DATA), socketGid=gid,
                    socketDirectory=SOCKET, psqlPath=PSQL)
    return dict(identity=identity, observation=result["observation"])


def verify():
    return observe()["identity"]


def wait_ready(probe=verify, *, clock=time.monotonic, sleep=time.sleep):
    deadline = clock() + 90
    while clock() < deadline:
        try:
            identity = probe()
        except Starting:
            sleep(1)
            continue
        if clock() < deadline:
            return identity
        break
    raise TimeoutError("PostgreSQL readiness unproven")


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("configure", "preflight", "verify", "observe", "wait-ready"))
    action = parser.parse_args().action
    if action in ("configure", "preflight"):
        preflight(action == "configure")
    elif action == "wait-ready":
        import signal

        def expired(*_):
            raise TimeoutError("PostgreSQL readiness unproven")

        signal.signal(signal.SIGALRM, expired)
        signal.alarm(90)
        print(json.dumps(wait_ready()))
    elif action == "verify":
        print(json.dumps(verify()))
    else:
        print(json.dumps(observe(sys.stdin.buffer.read(65537).decode("utf8"))))
