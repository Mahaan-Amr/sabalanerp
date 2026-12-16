"""Offline inventory and cold-copy rehearsal only. Never publish or connect to a source."""
import re
from pathlib import Path


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def preflight(source):
    for field, expected in {
        "version": "150016", "encoding": "UTF8", "checksums": "off",
        "locale": ["en_US.utf8", "en_US.utf8", "c", None, None],
        "preload": "", "wal": "replica", "unsupported": 0,
    }.items():
        require(source.get(field) == expected and type(source[field]) is type(expected),
                "unsupported " + field)
    for field in ("database", "operator"):
        require(re.fullmatch("[a-zA-Z_][a-zA-Z_0-9]{0,62}", source.get(field) or ""), field)
    defaults = ["postgres", "template0", "template1"]
    require(source["database"] not in defaults and
            source.get("databases") == sorted(defaults + [source["database"]]), "database set")
    require(re.fullmatch("[1-9][0-9]{0,19}", source.get("system") or ""), "system ID")
    for field in ("roles", "ownership"):
        require(re.fullmatch("[0-9a-f]{64}", source.get(field) or ""), field)
    extensions = source.get("extensions")
    expected = [["btree_gist", "1.7", "public"], ["pgcrypto", "1.3", "public"],
                ["plpgsql", "1.0", "pg_catalog"]]
    require(isinstance(extensions, list) and len(extensions) == len(expected)
            and all(row in extensions for row in expected), "extensions")


def verify_restore(source, restored):
    preflight(source)
    preflight(restored)
    require(source == restored, "restored inventory differs")


def unpack(archive, data):
    import shutil
    import tarfile
    from pathlib import PurePosixPath
    data.mkdir(mode=0o700)
    forbidden = {"postmaster.pid", "standby.signal", "recovery.signal",
                 "backup_label", "tablespace_map", "recovery.conf"}
    with tarfile.open(archive, "r:") as tar:
        for entry in tar:
            path = PurePosixPath(entry.name)
            require(re.fullmatch(r"[a-zA-Z0-9_./-]+", entry.name) and not path.is_absolute()
                    and ".." not in path.parts and str(path) not in forbidden
                    and not str(path).startswith("pg_tblspc/"), "unsafe archive")
            target = data.joinpath(*path.parts)
            if entry.isdir():
                target.mkdir(exist_ok=True, parents=True)
            else:
                require(entry.isreg(), "unsupported archive member")
                target.parent.mkdir(exist_ok=True, parents=True)
                with tar.extractfile(entry) as src, target.open("xb") as dst:
                    shutil.copyfileobj(src, dst)
    require((data / "PG_VERSION").read_bytes() == b"15\n"
            and (data / "global/pg_control").is_file(), "not PG15")


def guest_identity(root, uid, gid):
    files = {
        "passwd": ("root:!:0:0:root:/root:/bin/false\n"
                   f"postgres:!:{uid}:{gid}:postgres:/var/lib/postgresql:/bin/false\n"),
        "group": f"root:!:0:\npostgres:!:{gid}:\n",
    }
    for name, content in files.items():
        path = root / name
        with path.open("x", encoding="ascii", newline="\n") as stream:
            stream.write(content)
        path.chmod(0o644)


def unit_command(source, image, data, uid, gid):

    preflight(source)
    for path in (str(image), str(data)):
        require(re.fullmatch(r"/[a-zA-Z0-9_./-]+", path) and ".." not in path, "unsafe path")
    target = "/var/lib/postgresql/data"
    properties = [
        f"RootImage={image}", f"BindPaths={data}:{target}", f"ReadWritePaths={target}",
        f"BindReadOnlyPaths={Path(data).parent.as_posix()}/passwd:/etc/passwd",
        f"BindReadOnlyPaths={Path(data).parent.as_posix()}/group:/etc/group",
        f"User={uid}", f"Group={gid}", "PrivateNetwork=yes", "RestrictAddressFamilies=AF_UNIX",
        "ProtectSystem=strict", "PrivateTmp=yes", "PrivateDevices=yes", "ProtectHome=yes",
        "NoNewPrivileges=yes", "CapabilityBoundingSet=", "KillMode=control-group",
        "RuntimeMaxSec=300", "UMask=0077", "MountAPIVFS=yes",
    ]
    script = f"""
export LC_ALL=C PATH=/usr/local/bin:/usr/bin:/bin PGDATA={target}
test -f /etc/alpine-release
test "$(id -un)" = postgres
test "$(id -gn)" = postgres
test "$(postgres --version)" = 'postgres (PostgreSQL) 15.16'
check_control() {{
    pg_controldata | awk -F ': *' '
      /^Database cluster state:/ && $2=="shut down" {{ clean=1 }}
      /^Database system identifier:/ && "id"$2=="id{source['system']}" {{ correct=1 }}
      END {{ exit !(clean && correct) }}'
}}
check_control
mkdir -m 700 /tmp/check
echo 'local all all trust' > /tmp/check/hba
pg_ctl -w -t 90 -l /tmp/check/server.log -o "-c listen_addresses= -k /tmp/check -c hba_file=/tmp/check/hba -c archive_mode=off -c autovacuum=off -c default_transaction_read_only=on -c shared_preload_libraries=" start >/dev/null
trap 'pg_ctl -w -m fast stop >/dev/null' EXIT
psql -X -w -qAt -h /tmp/check -U {source['operator']} -d {source['database']} -v ON_ERROR_STOP=1 <<'SQL'
{Path(__file__).with_suffix('.sql').read_text(encoding='utf-8')}
SQL
trap - EXIT
pg_ctl -w -m fast stop >/dev/null
check_control
"""
    return ["/usr/bin/systemd-run", "--wait", "--collect", "--quiet", "--pipe",
            "--expand-environment=no", *["--property=" + p for p in properties],
            "/bin/sh", "-eu", "-c", script]


def check_digest(path, expected):
    import hashlib
    with path.open("rb") as stream:
        require(hashlib.file_digest(stream, "sha256").hexdigest() == expected, "digest mismatch")


def rehearse(args):
    import json
    import os
    import shutil
    import subprocess
    import sys
    import tempfile
    import uuid

    require(sys.platform == "linux" and os.getuid() == 0, "Ubuntu root required")
    os.umask(0o077)
    root = args.source.parent
    require(root.is_absolute() and root.resolve(strict=True) == root
            and root.stat().st_mode & 0o077 == 0, "private directory required")
    for directory in (root, *root.parents):
        require(directory.stat().st_uid == 0 and not directory.stat().st_mode & 0o022,
                "untrusted directory")
    image, archive = root / "runtime.raw", root / "cold.tar"
    for path in (args.source, image, archive):
        require(path.is_file() and not path.is_symlink() and path.stat().st_uid == 0
                and path.stat().st_nlink == 1 and not path.stat().st_mode & 0o077,
                "untrusted artifact")
    check_digest(image, args.image_sha256)
    check_digest(archive, args.archive_sha256)
    source = json.loads(args.source.read_text(encoding="utf-8"))
    preflight(source)

    tmp = Path(tempfile.mkdtemp(dir=root, prefix=f"pg-check-{uuid.uuid4().hex}-"))
    unit = tmp.name + ".service"
    try:
        data = tmp / "data"
        uid, gid = drill_account()
        guest_identity(data.parent, uid, gid)
        command = unit_command(source, image, data, uid, gid)
        command.insert(1, "--unit=" + unit)
        unpack(archive, data)
        for path in data.rglob("*"):
            os.chown(path, uid, gid)
        os.chown(data, uid, gid)
        result = subprocess.run(command, input=b"", capture_output=True)
        require(result.returncode == 0, "private restore failed")
        verify_restore(source, json.loads(result.stdout))
        status = subprocess.run(["/usr/bin/systemctl", "show", "--property=ActiveState", "--value", unit],
                                capture_output=True, timeout=15)
        require(status.returncode == 0 and status.stdout == b"inactive\n"
                and "postmaster.pid" not in os.listdir(data), "shutdown unconfirmed")
    except BaseException:
        print(f"Preserved {tmp} for operator review", file=sys.stderr)
        raise
    shutil.rmtree(tmp)
    print("Private cold copy matched inventory and shut down. No cutover authorized.")


ACCOUNT = "sabalan-pg-drill"


def verify_account(user, group, memberships, password):
    require(user.pw_name == group.gr_name == ACCOUNT and
            user.pw_shell in ("/usr/sbin/nologin", "/sbin/nologin") and
            0 < user.pw_uid < 65534 and 0 < user.pw_gid == group.gr_gid < 65534 and
            set(memberships) == {group.gr_gid} and set(group.gr_mem) <= {ACCOUNT} and
            password.startswith(("!", "*")), "locked dedicated drill account required")
    return user.pw_uid, user.pw_gid


def drill_account():
    import grp
    import os
    import pwd
    user = pwd.getpwnam(ACCOUNT)
    group = grp.getgrnam(ACCOUNT)
    require(pwd.getpwuid(user.pw_uid) == user and grp.getgrgid(group.gr_gid) == group and
            all(p.pw_name == ACCOUNT or (p.pw_uid != user.pw_uid and p.pw_gid != group.gr_gid)
                for p in pwd.getpwall()) and
            all(g.gr_name == ACCOUNT or g.gr_gid != group.gr_gid for g in grp.getgrall()),
            "account must have private IDs")
    with Path("/etc/shadow").open() as stream:
        locks = [line.split(":")[1] for line in stream if line.startswith(ACCOUNT + ":")]
    require(len(locks) == 1, "local shadow entry required")
    return verify_account(user, group, os.getgrouplist(ACCOUNT, user.pw_gid), locks[0])


def main():
    import argparse
    import json

    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("preflight").add_argument("source", type=Path)
    drill = commands.add_parser("rehearse")
    drill.add_argument("source", type=Path)
    drill.add_argument("image_sha256")
    drill.add_argument("archive_sha256")
    args = parser.parse_args()
    if args.command == "rehearse":
        return rehearse(args)
    source = json.loads(args.source.read_text(encoding="utf-8"))
    preflight(source)
    print("Source inventory supported for private rehearsal only")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, TypeError, AttributeError, KeyError):
        raise SystemExit("PostgreSQL inventory or rehearsal rejected") from None
