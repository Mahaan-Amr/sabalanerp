"""One-time lossless archival of reviewed, inactive drill code transfers."""
from contextlib import ExitStack
import gzip
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import sys
import tarfile
import time

import independent_drill_bootstrap as bootstrap
import independent_drill_seed as seed
from independent_drill_bootstrap import require
from independent_drill_retire import require_clear, sync_directory
from independent_drill_restore import PRIVATE, ROOT, STORE, parse, read

PROC = Path("/proc")
PINS = {
    "sabalan-drill-code-20261014.tar": "07dbbf2185d8e75768d8266ed61671ca9ebc9b0fdc762de4381be8ef79f04789",
    "sabalan-drill-code-r5-20261014.tar": "203d54ff4fb00e610aaf7cb404fea826d0bbf443c455de993e8bae0f13f225fe",
    "sabalan-drill-code-r6-20261014.tar": "3f8c488ac694f60e75f1985948b68718d1f940a0b483d5ef7ab83ae641aeef26",
}


def digest(stream):
    result = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        result.update(chunk)
    return result.hexdigest()


def metadata(path, mode):
    bootstrap.private_file(path, {mode})
    info = path.lstat()
    return dict(device=info.st_dev, inode=info.st_ino, size=info.st_size,
                uid=info.st_uid, gid=info.st_gid, mode=stat.S_IMODE(info.st_mode),
                mtimeNs=info.st_mtime_ns, ctimeNs=info.st_ctime_ns)


def inspect_source(path, expected):
    original = metadata(path, 0o644)
    with read_source(path) as stream:
        require(digest(stream) == expected)
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode="r:") as archive:
            roots = set()
            for item in archive:
                parts = PurePosixPath(item.name).parts
                require(parts and parts[0] in ("dist", "prisma") and ".." not in parts
                        and (item.isdir() or item.isfile()))
                roots.add(parts[0])
            require(roots == {"dist", "prisma"})
    require(metadata(path, 0o644) == original)
    return dict(original, sha256=expected)


def main(args):
    with ExitStack() as stack:
        host = seed.observe_host()
        bootstrap.hold_locks(stack)
        bootstrap.private_directory(PRIVATE)
        check_idle()
        files = {name: inspect_source(PRIVATE/name, pin) for name, pin in PINS.items()}
        plan = dict(host=host, files=files)
        pin = hashlib.sha256(json.dumps(plan, sort_keys=True).encode()).hexdigest()

        before = shutil.disk_usage(PRIVATE).free
        review = dict(plan, previewSha256=pin, diskAvailableBytesBefore=before)
        manifest = PRIVATE/"drill-code-20261014.manifest.json"
        receipt = PRIVATE/"drill-code-20261014.receipt.json"
        outputs = {name: PRIVATE/(name+".gz") for name in files}
        require(not set(os.listdir(PRIVATE)).intersection(
            p.name for p in (manifest, receipt, *outputs.values())))
        if not args:
            return review
        require(args == ["--apply", pin])
        # Leave 6 GiB for ordinary operations while both copies coexist.
        require(before >= 6 * 1024**3 + 2 * sum(item["size"] for item in files.values()))
        times = {name: (PRIVATE/name).lstat().st_atime_ns for name in files}
        for name, output in outputs.items():
            with read_source(PRIVATE/name) as source, exclusive(output) as target:
                with gzip.GzipFile(filename="", fileobj=target, mode="wb", mtime=0) as writer:
                    shutil.copyfileobj(source, writer, 1024 * 1024)
                sync_file(target)
        sync_directory(PRIVATE)
        compressed = {}
        for name, output in outputs.items():
            saved = metadata(output, 0o600)
            with gzip.open(output, "rb") as stream:
                require(digest(stream) == PINS[name])
            compressed[output.name] = saved
        record = dict(review, originalAtimeNs=times, gzipFiles=compressed,
                      reason="Inactive historical code transfers", verifiedNs=time.time_ns())
        seal = publish(manifest, record)
        check_idle()
        require(seed.observe_host() == host)

        def verify_pair(name):
            require(dict(metadata(PRIVATE/name, 0o644), sha256=PINS[name]) == files[name])
            output = outputs[name]
            require(metadata(output, 0o600) == compressed[output.name])

        for name in files:
            verify_pair(name)
        for name in files:
            require(read(manifest) == seal)
            verify_pair(name)
            (PRIVATE/name).unlink()
        sync_directory(PRIVATE)
        result = dict(record, diskAvailableBytesAfter=shutil.disk_usage(PRIVATE).free,
                      status="ARCHIVED", completedNs=time.time_ns())
        publish(receipt, result)
        return result


def read_source(path):
    flags = getattr(os, "O_NOATIME", 0) | getattr(os, "O_NOFOLLOW", 0)
    return path.open("rb") if not flags else os.fdopen(os.open(path, os.O_RDONLY | flags), "rb")


def exclusive(path):
    return open(path, "xb", opener=lambda name, flags: os.open(name, flags, 0o600))


def sync_file(stream):
    stream.flush()
    os.fsync(stream.fileno())


def publish(path, document):
    data = json.dumps(document, sort_keys=True).encode()
    with exclusive(path) as stream:
        stream.write(data)
        sync_file(stream)
    sync_directory(path.parent)
    bootstrap.private_file(path, {0o600})
    require(read(path) == data)
    return data


def check_idle():
    folders = [PRIVATE, STORE.parent, STORE]
    if "native-qa" in os.listdir(PRIVATE):
        folders.append(PRIVATE/"native-qa")
    for folder in folders:
        require(folder.resolve(strict=True) == folder)
        for path in folder.iterdir():
            if "drill-code" in path.name.lower() or "20261014" in path.name:
                require(not re.search(r"(?:^|[-_.])(incident|holds?|unproven|active)(?:$|[-_.])",
                                      path.name, re.I))
            require(not re.fullmatch(r"\.?(incident([-_]hold|[-_]open)?|holds?|active)(\.json)?",
                                     path.name, re.I))
            if path.name == "operator-state.json":
                state = parse(read(path))
                require(state.get("incidentOpen") is False)
                require_clear(state)

    def unused(value):
        require(not any(name in value for name in PINS))

    def mounts(proc):
        lines = (proc/"mountinfo").read_text(errors="surrogateescape").splitlines()
        for line in lines:
            fields = line.split()
            require(len(fields) >= 10)
            for index, value in enumerate(fields[3:5], start=3):
                unused(value)
                if value == ROOT.as_posix():
                    # ProtectHome hides /root in another process without binding our source.
                    require(index == 4 and proc.name.isdigit() and int(proc.name) != os.getpid()
                            and fields[3] == "/systemd/inaccessible/dir"
                            and fields[-4:-2] == ["-", "tmpfs"] and "-" not in fields[:-4]
                            and re.fullmatch(r"0:[1-9][0-9]{0,6}", fields[2]))
                    device = PRIVATE.stat().st_dev
                    minor = int(fields[2][2:])
                    require(minor < 2**20 and (0, minor) != (os.major(device), os.minor(device)))
                    continue
                require(value not in (str(PRIVATE.parent), str(PRIVATE), "/"+PRIVATE.name))
        return lines

    require(mounts(PROC/"self"))
    for proc in PROC.iterdir():
        if not proc.name.isdigit():
            continue
        try:
            mounts(proc)
            unused((proc/"maps").read_text(errors="surrogateescape"))
            for link in (proc/"fd").iterdir():
                try:
                    unused(os.readlink(link))
                except FileNotFoundError:
                    pass
        except (FileNotFoundError, ProcessLookupError):
            require(proc.name not in os.listdir(PROC))


if __name__ == "__main__":
    try:
        os.umask(0o077)
        result = main(sys.argv[1:])
        public = ("previewSha256", "diskAvailableBytesBefore", "diskAvailableBytesAfter", "status")
        print(json.dumps({key: result[key] for key in public if key in result}))
    except Exception:
        sys.exit("INDEPENDENT_DRILL_CODE_ARCHIVE_REJECTED")
