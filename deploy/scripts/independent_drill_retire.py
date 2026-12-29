"""Retire one successful supervised restore. Preview unless --apply <inventorySha256> is supplied."""
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import time

import independent_drill_bootstrap as bootstrap
import independent_drill_restore as restore
from independent_drill_restore import parse, read, require, same_json, sha


def main(args):
    run, suffix, pin, *flags = args
    require(all(re.fullmatch("[a-zA-Z0-9]{8}", value) for value in (run, suffix))
            and re.fullmatch("[a-f0-9]{64}", pin)
            and (not flags or (len(flags) == 2 and flags[0] == "--apply"
                               and re.fullmatch("[a-f0-9]{64}", flags[1]))))
    with ExitStack() as stack:
        host = restore.observe_host()
        bootstrap.hold_locks(stack)
        return retire(stack, run, suffix, pin, host, flags[1] if flags else None)

ROOT_UID = 0
PG_UID = 70
PROC = Path("/proc")


def fingerprint(info):
    return (*identity(info), info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def verify_archive(stream, path, key):
    require(fingerprint(os.fstat(stream.fileno()))[:7] == key[:7]
            and fingerprint(restore.regular(path)) == key)


def require_clear(metadata):
    require(metadata.get("active", False) is False and metadata.get("incidentOpen", False) is False
            and metadata.get("incidentHold") is None and metadata.get("drillHold") is None)


def check_holds(run, release_dir):
    qa = restore.PRIVATE/"native-qa"
    shared = (restore.PRIVATE, qa, restore.STORE.parent, restore.STORE)
    for folder in (*shared, run, run/"work"/"coordination", run/"work"/"reports"):
        if folder == qa and qa.name not in os.listdir(restore.PRIVATE):
            continue
        require(folder.resolve(strict=True) == folder and stat.S_ISDIR(folder.lstat().st_mode))
        for path in folder.iterdir():
            # Shared custody roots also contain unrelated archived operations.
            if folder in shared and not any(token in path.name for token in
                                            (run.name, run.name.split(".")[1], release_dir.name+".")):
                require(not re.fullmatch(r"\.?(incident([-_]hold|[-_]open)?|holds?|active)(\.json)?",
                                         path.name, re.I))
            else:
                require(not re.search(r"(?:^|[-_.])(incident|hold|unproven|active)(?:$|[-_.])",
                                      path.name, re.I))
            if path.name == "operator-state.json":
                state = parse(read(path))
                require(state.get("incidentOpen") is False)
                require_clear(state)


def verify_sms_seal(plan, original, checkpoint):
    require(("smsInstallationSha256" in plan) == ("smsInstallation" in original))
    if "smsInstallation" not in original:
        return
    import erp_sms_custody
    require(Path(erp_sms_custody.__file__).resolve(strict=True)
            == Path(__file__).resolve(strict=True).with_name("erp_sms_custody.py"))
    source = original["sourceDatabase"]
    installation = original["smsInstallation"]
    require(type(installation) is dict
            and set(installation) == {"activationMicros", "deploymentId", "receiptSha256", "targetCommit"}
            and all(type(value) is str for value in installation.values())
            and installation["receiptSha256"] == original["directCatalogReceiptSha256"])
    require(plan["checkpointId"] == checkpoint and plan["ciphertextSha256"] == original["checksum"]
            and plan["sourceDatabase"] == source and plan["ciphertextSize"] == original["size"])
    authenticated = erp_sms_custody.inventory_installation_sha256(plan=plan, storage_owner=bootstrap.storage_owner())
    require(type(authenticated) is str and re.fullmatch("[a-f0-9]{64}", authenticated)
            and plan["smsInstallationSha256"] == authenticated)
    # Compare the original seven-field receipt to the independent pin, including its final LF.
    receipt = dict(database=source["name"], databaseOid=source["oid"], systemIdentifier=source["systemIdentifier"],
                   deployment_id=installation["deploymentId"], target_commit=installation["targetCommit"],
                   receipt_sha256=installation["receiptSha256"], activation_micros=installation["activationMicros"])
    require(sha((json.dumps(receipt, sort_keys=True, separators=(",", ":")) + "\n").encode()) == authenticated)
    return authenticated


def evidence(run, scratch, pin, host, stack=None):
    work = run/"work"
    raw = read(run/"result")
    require(sha(raw) == pin)
    result = parse(raw)
    operation = result["operationId"]
    match = re.fullmatch(r"drill-(deploy-([a-zA-Z0-9_-]{1,153}))-[1-9][0-9]*", operation)
    require(match)
    checkpoint, release = match.groups()
    side = restore.STORE/release/(checkpoint+".sabrec.json")
    check_holds(run, side.parent)
    require(set(side.parent.iterdir()) == {side, side.with_suffix("")})
    require(restore.regular(side).st_uid == restore.UID)
    updated = read(side)
    report = read(work/"reports"/(operation+".json"))
    require(same_json(result, dict(ok=True, stopped=True, operationId=operation,
                                   reportSha256=sha(report), sidecarSha256=sha(updated))))
    original = parse(read(work/"original.json"))
    require_clear(original)
    record = parse(updated)["lastDrill"]
    require(same_json(parse(updated), dict(original, independentRestoreVerified=True, lastDrill=record))
            and same_json(parse(report), dict(metadata=original, drill=record)))
    seal = read(scratch/"role-target.json")
    plan = parse(seal)
    roles = record["verifiedDatabaseRoles"]
    target = plan["targetDatabase"]
    bootstrap.validate_target(target, dict(owner=roles["owner"], sourceDatabase=original["sourceDatabase"]))
    require(record["operationId"] == operation and record["status"] == "HEALTHY" and record["phase"] == "COMPLETE"
            and record["releaseId"] == original["releaseId"] == release
            and record["checkpointId"] == original["id"] == original["deploymentId"] == checkpoint
            and original["remoteVerified"] is True
            and original["remotePath"] == f"{restore.REMOTE}/{release}/{checkpoint}.sabrec"
            and record["checksum"] == original["checksum"]
            and record["size"] == original["size"] == restore.regular(side.with_suffix("")).st_size
            and roles["targetSealSha256"] == sha(seal)
            and record["recoveryMachineUuidSha256"] == host["machineUuidSha256"]
            and record["recoveryKernelBootIdSha256"] == host["kernelBootIdSha256"])
    expected = dict(format="sabalan-independent-role-drill-target/v1", checkpointId=checkpoint,
                    recoveryHost=host, sourceDatabase=original["sourceDatabase"], targetDatabase=target,
                    ciphertextSha256=original["checksum"], ciphertextSize=original["size"],
                    snapshotSha256=roles["snapshotSha256"])
    installation_pin = verify_sms_seal(plan, original, checkpoint)
    if installation_pin is not None:
        expected["smsInstallationSha256"] = installation_pin
    require(same_json(plan, expected))
    archive = side.with_suffix("")
    key = fingerprint(restore.regular(archive))
    require(type(original["size"]) is int and key[5] == original["size"] > 0)
    if stack is not None:
        flags = os.O_RDONLY if os.name == "nt" else os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
        stream = stack.enter_context(os.fdopen(os.open(archive, flags), "rb"))
        verify_archive(stream, archive, key)
        digest = hashlib.sha256()
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
        require(digest.hexdigest() == original["checksum"])
        verify_archive(stream, archive, key)
    return dict(result, ciphertextIdentity=key, ciphertextSha256=original["checksum"],
                resultSha256=pin, sealSha256=sha(seal), systemIdentifier=target["systemIdentifier"])


def identity(info):
    return (info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid)


def inventory(work, scratch, proof):
    require(set(p.name for p in work.iterdir()) ==
            {"original.json", "coordination", "reports", "storage", "uploads", "inquiry"})
    for directory in (work/"storage", work/"uploads", work/"inquiry", work/"coordination",
                      work/"reports", scratch/"data", scratch/"socket"):
        require(stat.S_ISDIR(directory.lstat().st_mode))
    coordination = work/"coordination"
    state = parse(read(coordination/"state.json"))
    require_clear(state)
    require(not any(p.name.startswith("pending-restore") for p in coordination.iterdir())
            and state["mode"] == "NORMAL"
            and restore.regular(coordination/"deployment-runtime-control.lock").st_size == 0)
    data = scratch/"data"
    require(not any((scratch/"socket").iterdir()) and "postmaster.pid" not in os.listdir(data))
    # PostgreSQL 15 ControlFileData on the pinned little-endian recovery image.
    control = read(data/"global"/"pg_control")
    require(read(data/"PG_VERSION") == b"15\n" and len(control) == 8192
            and int.from_bytes(control[:8], "little") == int(proof["systemIdentifier"])
            and int.from_bytes(control[16:20], "little") == 1)  # DB_SHUTDOWN
    secrets = set(os.listdir(scratch)) - {"data", "socket", "role-target.json"}
    require({"owner.password", "marker"} <= secrets <=
            {"owner.password", "marker", *(role+".password" for role in bootstrap.ROLES)})
    for name in secrets:
        require(bootstrap.private_file(scratch/name, {0o400}) == 64
                and re.fullmatch(b"[a-f0-9]{64}", read(scratch/name)))

    entries = {}
    seen = set()

    def visit(path, device, uid, remove):
        info = path.lstat()
        key = identity(info)
        require(info.st_dev == device and info.st_uid == uid and key[:2] not in seen)
        seen.add(key[:2])
        if stat.S_ISDIR(info.st_mode):
            for child in sorted(path.iterdir()):
                visit(child, device, uid, remove)
        else:
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
        if remove:
            entries[path] = fingerprint(info)

    for base, folder, keep in ((restore.ROOT, work, {"reports","original.json","coordination"}),
                               (restore.SHM, scratch, {"role-target.json","socket"})):
        device = base.stat().st_dev
        require(folder.stat().st_dev == device)
        for path in sorted(folder.iterdir()):
            visit(path, device, PG_UID if path in (data, scratch/"socket") else ROOT_UID, path.name not in keep)
    return entries


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def publish_bytes(path, data):
    with path.open("xb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    sync_directory(path.parent)


def publish(path, document):
    publish_bytes(path, json.dumps(document, sort_keys=True).encode())


def terminal(run_id):
    unit = "sabalan-recovery-check-"+run_id+".service"

    def query(*args):
        return subprocess.check_output(args, timeout=30, text=True, env=restore.SAFE,
                                       stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    state = query("/usr/bin/systemctl", "show", unit, "-p", "LoadState,ActiveState,SubState,MainPID")
    fields = dict(line.split("=", 1) for line in state.splitlines())
    require(fields["ActiveState"] == "inactive" and fields["SubState"] == "dead"
            and fields["MainPID"] == "0" and fields["LoadState"] in ("loaded", "not-found"))
    lines = query("/usr/bin/journalctl", "-b", "--no-pager", "-o", "json", "_PID=1", "UNIT="+unit)
    events = [parse(line) for line in lines.splitlines()]
    require(sum(event.get("MESSAGE") == unit+": Deactivated successfully."
                and event["UNIT"] == unit and event["_PID"] == "1" for event in events) == 1)


def checked_idle(run_id, work, scratch):
    # A bind may only appear as a filesystem-relative root in another
    # namespace, including /drill-restore.* on the shared tmpfs.
    def unused(value):
        require(str(work) not in value and str(scratch) not in value
                and f"/{work.parent.name}/work" not in value and "/"+scratch.name not in value)

    def mounts(directory):
        lines = (directory/"mountinfo").read_text(errors="surrogateescape").splitlines()
        for line in lines:
            fields = line.split()
            require(len(fields) >= 10)
            unused(fields[3])
            unused(fields[4])
        return lines

    require(mounts(PROC/"self"))
    for proc in PROC.iterdir():
        if not proc.name.isdigit():
            continue
        try:
            mounts(proc)
            unused((proc/"maps").read_text(errors="surrogateescape"))
            for link in (proc/"cwd", proc/"root", proc/"exe", *(proc/"fd").iterdir()):
                try:
                    unused(os.readlink(link))
                except FileNotFoundError:
                    pass  # Kernel task or descriptor closed during observation.
        except (FileNotFoundError, ProcessLookupError):
            require(proc.name not in os.listdir(PROC))

    terminal(run_id)


def retire(stack, run_id, suffix, pin, host, reviewed):
    run = restore.ROOT/("continuity."+run_id)
    scratch = restore.SHM/("drill-restore."+suffix)
    work = run/"work"
    before, after = run/"retire-before.json", run/"retire-after.json"
    durable = run/"role-target.json"
    require(not any(os.path.lexists(p) for p in (before, after, durable)))
    for folder in (run, work, scratch):
        bootstrap.private_directory(folder)
    proof = evidence(run, scratch, pin, host, stack)
    entries = inventory(work, scratch, proof)
    manifest = dict(proof=proof, work=str(work), scratch=str(scratch), objects=len(entries),
                    diskAvailableBytesBefore=shutil.disk_usage(work).free,
                    shmAvailableBytesBefore=shutil.disk_usage(scratch).free,
                    bytes=sum(v[5] for v in entries.values() if stat.S_ISREG(v[2])),
                    inventorySha256=sha(json.dumps([(str(p), v) for p, v in entries.items()]).encode()))
    checked_idle(run_id, work, scratch)
    require(evidence(run, scratch, pin, host) == proof)
    if reviewed is None:
        return dict(manifest, status="PREVIEW")
    require(reviewed == manifest["inventorySha256"] and inventory(work, scratch, proof) == entries)
    seal = read(scratch/"role-target.json")
    require(sha(seal) == proof["sealSha256"])
    publish_bytes(durable, seal)
    require(read(durable) == seal and inventory(work, scratch, proof) == entries)
    publish(before, dict(manifest, status="PLANNED", timeNs=time.time_ns(),
                         objectsByPath={str(path): key for path, key in entries.items()}))
    checked_idle(run_id, work, scratch)
    require(inventory(work, scratch, proof) == entries and evidence(run, scratch, pin, host) == proof)
    require(read(durable) == seal)
    for path, key in entries.items():
        info = path.lstat()
        require(identity(info) == key[:5] and path.resolve(strict=True) == path)
        if stat.S_ISDIR(info.st_mode):
            path.rmdir()
        else:
            require(info.st_nlink == 1 and (info.st_size, info.st_mtime_ns, info.st_ctime_ns) == key[5:])
            path.unlink()
    for path in (work, scratch):
        sync_directory(path)
    require(set(os.listdir(work)) == {"coordination","reports","original.json"}
            and set(os.listdir(scratch)) == {"socket","role-target.json"}
            and evidence(run, scratch, pin, host) == proof and restore.observe_host() == host
            and read(durable) == seal)
    receipt = dict(manifest, status="RETIRED", timeNs=time.time_ns(),
                   diskAvailableBytesAfter=shutil.disk_usage(work).free,
                   shmAvailableBytesAfter=shutil.disk_usage(scratch).free)
    publish(after, receipt)
    return receipt


if __name__ == "__main__":
    try:
        os.umask(0o077)
        print(json.dumps(main(sys.argv[1:])))
    except Exception:
        sys.exit("INDEPENDENT_DRILL_RETIRE_REJECTED")
