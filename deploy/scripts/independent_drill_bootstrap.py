"""Root-only, scoped PostgreSQL bootstrap on the independent backup host."""
from contextlib import contextmanager, ExitStack
from contextvars import ContextVar
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat
import subprocess
import sys

BACKUP = "70becec97c288df695e8c48ab0bda8ee0b36e974debf0858de019e770cadb90a"
IMAGE = "98c40bbcb9cceb65ebd9f6cb00e117f05e4ada0858ba3e78a8e98fdccb25ba4d"
_storage_owner = ContextVar("independent_storage_owner", default=None)
LOCKS = (Path("/root/sabalan-recovery-private/drill-ownership.lock"),
         Path("/run/lock/sabalan-backup-storage.lock"))
ROLES = ("sabalan_allocation_controller", "sabalan_application_runtime", "sabalan_sepidar_opening_controller")
NUMBER = r"[1-9][0-9]{0,19}"
IDENT = r"[A-Za-z_][A-Za-z_0-9]{0,62}"
EXPIRY = r"(?:-?infinity|[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?[+-][0-9]{2}(?::[0-9]{2})?)"


def require(ok):
    if not ok:
        raise ValueError("bootstrap rejected")


def parse_inventory(raw, pin):
    require(hashlib.sha256(raw).hexdigest() == pin)
    def unique_fields(pairs):
        fields = dict(pairs)
        require(len(fields) == len(pairs))
        return fields

    plan = json.loads(raw, object_pairs_hook=unique_fields)
    fields = {"checkpointId", "ciphertextSha256", "ciphertextSize", "snapshotSha256",
              "sourceDatabase", "owner", "roles"}
    require(type(plan) is dict and set(plan) in (fields, fields | {"smsInstallationSha256"}))
    source, owner, roles = plan["sourceDatabase"], plan["owner"], plan["roles"]
    require(re.fullmatch("deploy-[A-Za-z0-9_-]{1,153}", plan["checkpointId"])
            and all(re.fullmatch("[a-f0-9]{64}", plan[k]) for k in ("ciphertextSha256", "snapshotSha256"))
            and type(plan["ciphertextSize"]) is int and plan["ciphertextSize"] > 0
            and set(source) == {"name", "systemIdentifier", "oid"} and re.fullmatch(IDENT, source["name"])
            and all(re.fullmatch(NUMBER, source[k]) for k in ("oid", "systemIdentifier"))
            and re.fullmatch(IDENT, owner) and owner not in ROLES
            and not re.match("pg_|(?:public|current_user|session_user|current_role)$", owner, re.I)
            and isinstance(roles, list) and len(roles) in (2, 3))
    for role, name in zip(roles, ROLES):
        require(set(role) == {"name", "login", "connectionLimit", "validUntil"} and role["name"] == name
                and type(role["login"]) is bool
                and type(role["connectionLimit"]) is int
                and -1 <= role["connectionLimit"] < 2**31
                and (role["validUntil"] is None or re.fullmatch(EXPIRY, role["validUntil"], re.ASCII)))
    if "smsInstallationSha256" in plan:
        claimed = plan["smsInstallationSha256"]
        require(type(claimed) is str and re.fullmatch("[a-f0-9]{64}", claimed))
        import erp_sms_custody
        require(Path(erp_sms_custody.__file__).resolve(strict=True)
                == Path(__file__).resolve(strict=True).with_name("erp_sms_custody.py"))
        authenticated = erp_sms_custody.inventory_installation_sha256(plan=plan, storage_owner=storage_owner())
        require(type(authenticated) is str and authenticated == claimed)
        plan["smsInstallationSha256"] = authenticated
    return plan


def validate_target(target, plan):
    require(set(target) == {"name", "oid", "owner", "systemIdentifier"}
            and target["owner"] == plan["owner"] and target["name"] == "sabalan_drill"
            and re.fullmatch(NUMBER, target["oid"]) and re.fullmatch(NUMBER, target["systemIdentifier"])
            and target["systemIdentifier"] != plan["sourceDatabase"]["systemIdentifier"])


# No service-name stop operation. Only the process which initialized PGDATA
# runs pg_ctl. EOF on the controller pipe also ends the instance on caller loss.
WORKER = r"""
export PATH=/usr/local/bin:/usr/bin:/bin LC_ALL=C
export PGDATA=/var/lib/postgresql/data PGHOST=/mnt PGPORT=5432
test "$(id -u)" = 70
test "$(id -g)" = 70
grep -Eq '^CapEff:[[:space:]]+0+$' /proc/$$/status
test "$(postgres --version)" = 'postgres (PostgreSQL) 15.16'
IFS= read -r PGUSER
export PGUSER
IFS= read -r password
mkdir -m 700 /tmp/bootstrap
printf '%s\n' "$password" > /tmp/bootstrap/pw
initdb --username="$PGUSER" --auth=scram-sha-256 --encoding=UTF8 --locale=C \
    --pwfile=/tmp/bootstrap/pw </dev/null >/dev/null
printf 'local all all scram-sha-256\n' > "$PGDATA/pg_hba.conf"
export PGPASSFILE=/tmp/bootstrap/pass
printf '*:5432:*:%s:%s\n' "$PGUSER" "$password" > "$PGPASSFILE"
chmod 600 "$PGPASSFILE"
unset password
rm /tmp/bootstrap/pw
pg_ctl -w -t 90 -l /dev/null -o "-c listen_addresses= -k /mnt -p 5432 -c unix_socket_permissions=0700 -c password_encryption=scram-sha-256 -c max_wal_size=128MB -c min_wal_size=32MB -c checkpoint_timeout=60s" start </dev/null >/dev/null
trap 'pg_ctl -w -t 90 -m fast stop </dev/null >/dev/null' EXIT
IFS= read -r sql
printf '%s\n' "$sql" | psql -XwqAt -v ON_ERROR_STOP=1 -d postgres
unset sql
IFS= read -r unused || :
"""


def secret(root, name):
    value = secrets.token_hex(32)
    with os.fdopen(os.open(root / name, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o400), "wb") as stream:
        stream.write(value.encode())
    return value


def payload(root, plan):
    owner = plan["owner"]
    password = secret(root, "owner.password")
    marker = secret(root, "marker")
    # Abort psql on mismatch before setup. A filtered-out identity row would
    # leave the controller waiting on the worker's open output pipe.
    sql = ["""DO $$ BEGIN
           IF current_setting('max_wal_size') <> '128MB'
              OR current_setting('min_wal_size') <> '32MB'
              OR current_setting('checkpoint_timeout') <> '1min'
              OR current_setting('fsync') <> 'on'
              OR current_setting('full_page_writes') <> 'on'
              OR current_setting('synchronous_commit') <> 'on'
           THEN RAISE EXCEPTION 'Unexpected drill WAL or durability settings';
           END IF; END $$;""",
           "CREATE TABLE deployment_drill_environment_marker "
           "(singleton boolean primary key default true check (singleton), marker text not null);",
           f"INSERT INTO deployment_drill_environment_marker(marker) VALUES ('{marker}');"]
    for role in plan["roles"]:
        name = role["name"]
        require(name in ROLES)
        # The migration seed requires passwordless NOLOGIN roles until it completes.
        if role["login"]:
            secret(root, name + ".password")
        expiry = f" VALID UNTIL '{role['validUntil']}'" if role["validUntil"] else ""
        sql.append(f'CREATE ROLE "{name}" NOINHERIT NOLOGIN CONNECTION LIMIT {role["connectionLimit"]}{expiry};')
    sql.append(f'CREATE DATABASE sabalan_drill OWNER "{owner}";')
    principals = ", ".join(f"'{role['name']}'" for role in plan["roles"])
    sql.append(f"""SELECT json_build_object('name',datname,'oid',oid::text,'owner',pg_get_userbyid(datdba),
        'systemIdentifier',(pg_control_system()).system_identifier::text)
        FROM pg_database WHERE datname='sabalan_drill' AND pg_get_userbyid(datdba)=session_user
        AND session_user=current_user AND current_user='{owner}' AND current_setting('is_superuser')='on'
        AND current_setting('server_version_num')='150016' AND current_setting('listen_addresses')=''
        AND current_setting('unix_socket_directories')='/mnt' AND inet_server_addr() IS NULL
        AND (SELECT count(*) FROM pg_catalog.pg_authid
             WHERE rolname IN ({principals}) AND NOT rolinherit
             AND NOT rolcanlogin AND rolpassword IS NULL) = {len(plan["roles"])}
        AND (SELECT marker FROM deployment_drill_environment_marker WHERE singleton)='{marker}';""")
    return (owner+"\n"+password+"\n"+" ".join(sql).replace("\n", " ")+"\n").encode()


@contextmanager
def service(image, root, plan):
    import base64
    data = "/var/lib/postgresql/data"
    properties = [
        f"RootImage={image}", f"BindPaths={root}/data:{data}", f"ReadWritePaths={data}",
        f"BindPaths={root}/socket:/mnt", "ReadWritePaths=/mnt",
        "PrivateNetwork=yes", "RestrictAddressFamilies=AF_UNIX",
        "ProtectSystem=strict", "PrivateTmp=yes", "PrivateDevices=yes", "ProtectHome=yes",
        "NoNewPrivileges=yes", "CapabilityBoundingSet=CAP_SETUID CAP_SETGID", "KillMode=control-group",
        "UMask=0077", "MountAPIVFS=yes", "LimitCORE=0", "RuntimeMaxSec=14400",
    ]
    # systemd 249 expands dollar references in command lines. Encode only
    # the fixed script, keeping all credentials on the anonymous input pipe.
    script = base64.b64encode(WORKER.encode()).decode()
    command = ["/usr/bin/systemd-run", "--wait", "--collect", "--quiet", "--pipe",
               "--unit=sabalan-drill-"+secrets.token_hex(16),
               *["--property="+prop for prop in properties], "/usr/local/bin/gosu", "70:70", "/bin/sh", "-eu", "-c",
               f"echo {script} | /bin/busybox base64 -d > /tmp/start && exec /bin/sh -eu /tmp/start"]
    prepare_empty(root)
    request = payload(root, plan)
    process = subprocess.Popen(command, env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    try:
        process.stdin.write(request)
        process.stdin.flush()
        target = json.loads(process.stdout.readline(1024))
        validate_target(target, plan)
        yield target
    finally:
        try:
            process.stdin.close()
        finally:
            process.stdout.close()
            require(process.wait() == 0)


def prepare_empty(root):
    require(not any(root.iterdir()))
    for path in (root/"data", root/"socket"):
        path.mkdir(mode=0o700)
        os.chown(path, 70, 70)


def private_directory(path):
    require(re.fullmatch(r"/[A-Za-z0-9_./-]+", str(path)) and path.resolve(strict=True) == path)
    base = next((p for p in (Path("/root"), Path("/dev/shm")) if p in path.parents), None)
    require(base is not None)
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == 0 and stat.S_IMODE(info.st_mode) == 0o700)
    for parent in path.parents:
        if parent == base:
            break
        info = parent.lstat()
        require(info.st_uid == 0 and not info.st_mode & 0o022)


def private_file(path, modes):
    private_directory(path.parent)
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
            and stat.S_IMODE(info.st_mode) in modes)
    return info.st_size


def storage_owner():
    # Keep the descriptor out of serialized plans, child processes and targets.
    owner = _storage_owner.get()
    require(owner is not None and owner[0] == os.getpid())
    return owner


def hold_locks(stack):
    import fcntl
    for path in LOCKS:
        require(path.parent.resolve(strict=True) == path.parent)
        fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
        stack.callback(os.close, fd)
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
                and not info.st_mode & 0o022 and os.path.samestat(info, path.lstat()))
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if path == Path("/run/lock/sabalan-backup-storage.lock"):
            # All inventory re-reads in this ExitStack use the original open file.
            token = _storage_owner.set((os.getpid(), fd, info.st_dev, info.st_ino))
            stack.callback(_storage_owner.reset, token)


@contextmanager
def bootstrap(image, inventory, pin, scratch):
    require(sys.platform == "linux" and os.geteuid() == 0)
    machine = Path("/sys/class/dmi/id/product_uuid").read_text().strip().lower()
    require(hashlib.sha256(machine.encode()).hexdigest() == BACKUP)
    with ExitStack() as stack:
        hold_locks(stack)
        private_directory(scratch)
        require(len(str(scratch / "socket/.s.PGSQL.5432")) < 108)
        require(inventory.name == "role-inventory.json" and private_file(inventory, {0o400}) <= 16384)
        plan = parse_inventory(inventory.read_bytes(), pin)
        require(image.name == "runtime.raw" and image.parent.parent == Path("/dev/shm")
                and private_file(image, {0o400, 0o600}) <= 128*1024*1024)
        digest = hashlib.sha256()
        with image.open("rb") as stream:
            while chunk := stream.read(1024*1024):
                digest.update(chunk)
        require(digest.hexdigest() == IMAGE)
        with service(image, scratch, plan) as target:
            yield target


if __name__ == "__main__":
    # Sibling readers must resolve the exact ContextVar that owns both locks.
    sys.modules["independent_drill_bootstrap"] = sys.modules[__name__]
    try:
        _, image, inventory, pin, scratch = sys.argv
        with bootstrap(Path(image), Path(inventory), pin, Path(scratch)) as target:
            evidence = hashlib.sha256(json.dumps(target, sort_keys=True).encode()).hexdigest()
        print(json.dumps({"prepared": True, "stopped": True, "targetSha256": evidence}))
    except Exception:
        sys.exit("INDEPENDENT_DRILL_BOOTSTRAP_REJECTED")
