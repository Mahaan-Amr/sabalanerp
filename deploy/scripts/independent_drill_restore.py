"""Supervised, sealed independent recovery on the backup host only.

Default selection is latest-only. For one unverified historical V2 point append
--historical-v2 CHECKPOINT_ID CIPHERTEXT_SHA256 ORIGINAL_SIDECAR_SHA256.
Pin the entire resulting JSON for the usual retirement preview and apply.
"""
import calendar
from datetime import datetime
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import sys
import time

from independent_drill_bootstrap import bootstrap, parse_inventory, private_directory, private_file, require
from independent_drill_seed import IMAGE, observe_host, seed

ROOT = Path("/root")
SHM = Path("/dev/shm")
MEMINFO = Path("/proc/meminfo")
MIB = 1024**2


def capacity(scratch, work, starting=False):
    require(shutil.disk_usage(work).free >= (6000 if starting else 768)*MIB)
    require(shutil.disk_usage(scratch).free >= (1550 if starting else 256)*MIB)
    available = re.search(r"^MemAvailable:\s+(\d+) kB$", MEMINFO.read_text(), re.M)
    require(available and int(available[1]) >= (2400 if starting else 512)*1024)


def run(image, inventory, pin, scratch, work, *, historical=None):
    phase("PREFLIGHT")
    for directory, base in ((scratch, SHM), (work, ROOT)):
        private_directory(directory)
        require(base in directory.parents and not any(directory.iterdir())
                and directory.stat().st_dev == base.stat().st_dev)
    capacity(scratch, work, True)
    phase("BOOTSTRAP")
    with bootstrap(image, inventory, pin, scratch) as target:
        phase("SOURCE")
        plan = parse_inventory(inventory.read_bytes(), pin)
        side, raw, catalog, retired, mode = source(plan, historical)
        if historical is not None:
            snapshot = historical_catalog(side, raw, work, verify_bytes=True)
        original = regular(side)
        with (work/"original.json").open("xb") as evidence:
            evidence.write(raw)
            evidence.flush()
            os.fsync(evidence.fileno())
        phase("CONFIGURATION")
        env = runtime()
        phase("SEED")
        seal = seed(scratch, target, inventory, pin, work)
        seal_pin = sha(read(seal))
        host = observe_host()
        capacity(scratch, work)
        require(read(side) == raw and os.path.samestat(original, regular(side)))
        env.update(settings(scratch, target, side, seal_pin, mode))
        if historical is not None:
            require(historical_catalog(side, raw, work) == snapshot and read(side) == raw)
        issued = time.time_ns() // 1_000_000
        try:
            phase("RESTORE")
            supervise(options(scratch, work, side, seal, retired), env, scratch, work)
        finally:
            stopped = time.time_ns() // 1_000_000
            updated = read(side)
            if updated != raw:
                record = verify_publication(raw, updated, issued, stopped, plan, target["owner"],
                                            seal_pin, host, catalog, retired, env)
                restore_owner(side, original, updated)
        phase("READBACK")
        require(updated != raw and record["status"] == "HEALTHY" and observe_host() == host)
        operation = record["operationId"]
        report = read(work/"reports"/(operation+".json"))
        require(same_json(parse(report), dict(metadata=parse(raw), drill=record)) and read(side) == updated)
        if mode == "erp-only":
            restored = parse(read(work/"coordination"/"inquiry-retirement.json"))
            require(same_json(restored, parse(raw)["inquiryRetirementArchive"]))
        result = dict(ok=True, stopped=True, operationId=operation, reportSha256=sha(report), sidecarSha256=sha(updated))
        if historical is not None:
            require(historical_catalog(side, raw, work, verify_bytes=True) == snapshot and read(side) == updated)
            result.update(historicalCatalogSha256=snapshot, originalSidecarSha256=sha(raw))
    return result


PRIVATE = ROOT/"sabalan-recovery-private"
KEY = PRIVATE/"remote-recovery-private.pem"
KEY_PIN = "53f04770a79b7683e4575f2be6aa2d1fd7ee01594bb9a707ffcd7cdb0692e38d"
ENV = PRIVATE/"drill-current-6e8-8bf-tools-20261117/runtime.env"
STORE = Path("/srv/sabalanerp-recovery/checkpoints")
UID = 997
REMOTE = "/app/deployment-remote"


def parse(data):
    def unique(pairs):
        obj = dict(pairs)
        require(len(obj) == len(pairs))
        return obj
    return json.loads(data, object_pairs_hook=unique)


def same_json(actual, expected):
    # Python equality alone treats booleans as integer counts.
    return json.dumps(actual, sort_keys=True, allow_nan=False) == json.dumps(expected, sort_keys=True, allow_nan=False)


def milliseconds(value):
    require(re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z", value))
    stamp = datetime.strptime(value, "%Y-%m-%dT%H:%M:%S.%fZ")
    return calendar.timegm(stamp.timetuple()) * 1000 + stamp.microsecond // 1000


def verify_publication(raw, updated, issued, stopped, plan, owner, seal_pin, host, catalog, retired, env):
    original, changed = parse(raw), parse(updated)
    record = changed["lastDrill"]
    operation = record["operationId"]
    # The sealed worker generates Date.now() immediately after startedAt.
    match = re.fullmatch("drill-" + re.escape(plan["checkpointId"]) + "-([1-9][0-9]*)", operation)
    start = milliseconds(record["startedAt"])
    require(match and issued <= start <= int(match[1]) <= stopped
            and operation != original.get("lastDrill", {}).get("operationId"))
    expected = dict(format="sabalan-independent-checkpoint-drill/v1", status="RUNNING", phase="RESTORING",
                    operationId=operation, checkpointId=original["id"], releaseId=original["releaseId"],
                    checksum=original["checksum"], size=original["size"], startedAt=record["startedAt"])
    healthy = record["status"] == "HEALTHY"
    if healthy:
        end = milliseconds(record["completedAt"])
        require(int(match[1]) <= end <= stopped)
        for key, observed in (("sourceMachineUuidSha256", host["machineUuidSha256"]),
                              ("sourceKernelBootIdSha256", host["kernelBootIdSha256"])):
            require(re.fullmatch("[a-f0-9]{64}", original[key]) and original[key] != observed)
            expected[key] = original[key]
        expected.update(status="HEALTHY", phase="COMPLETE", packageType="COMPLETE",
                        completedAt=record["completedAt"], durationMs=end-start,
                        recoveryMachineUuidSha256=host["machineUuidSha256"],
                        recoveryKernelBootIdSha256=host["kernelBootIdSha256"],
                        stagedPostgresRestore=True, verifiedFiles=True,
                        verifiedBusinessData=True, verifiedApplicationPayloads=True, promoted=True,
                        compatibility=dict(compatible=True, reasons=[]),
                        verifiedDatabaseRoles=dict(snapshotSha256=plan["snapshotSha256"], owner=owner,
                                                   targetSealSha256=seal_pin),
                        verifiedProtectedCatalog=dict(sourceComponentSha256=catalog))
        if env["INQUIRY_RECOVERY_MODE"] == "erp-only":
            expected["retiredInquiryExcluded"] = True
        else:
            expected["stagedSqliteIntegrity"] = True
        if retired:
            receipt = original["inquiryRetirementArchive"]
            expected["verifiedRetiredInquiry"] = dict(archiveSha256=receipt["archiveSha256"],
                                                       plaintextSqliteSha256=receipt["plaintextSqliteSha256"])

        def counts(field, *keys):
            values = {key: record[field][key] for key in keys}
            require(all(type(value) is int and value >= 0 for value in values.values()))
            return values

        expected["initialPromotedFiles"] = counts("initialPromotedFiles", "files", "bytes")
        expected["promotedFiles"] = counts("promotedFiles", "files", "bytes")
        if "erasedFiles" in record["promotedFiles"]:
            expected["promotedFiles"].update(counts("promotedFiles", "erasedFiles"))
        expected["verifiedErasureReplay"] = counts("verifiedErasureReplay", "operations", "erasedArtifacts")
        expected["liveFileReferences"] = counts("liveFileReferences", "checkedColumns", "readyPerformanceExports",
                                                "dispatchArtifacts")
        expected["applicationPayloads"] = dict(counts("applicationPayloads", "payloads"),
            vaultKeyId=env["PERSONNEL_PERFORMANCE_ENCRYPTION_KEY_ID"],
            exportKeyId=env["PERSONNEL_PERFORMANCE_EXPORT_ENCRYPTION_KEY_ID"])
        business = record["businessData"]
        require(re.fullmatch("[0-9]+", business["records"]) and re.fullmatch("[a-f0-9]{64}", business["sha256"]))
        expected["businessData"] = dict(counts("businessData", "tables"), records=business["records"],
                                        sha256=business["sha256"])
    require(same_json(changed, dict(original, independentRestoreVerified=healthy, lastDrill=expected)))
    return record


def restore_owner(side, original, updated):
    with side.open("rb") as stream:
        require(os.path.samestat(os.fstat(stream.fileno()), regular(side)) and stream.read() == updated)
        os.chown(stream.fileno(), original.st_uid, original.st_gid)
        os.fsync(stream.fileno())


def sha(data):
    return hashlib.sha256(data).hexdigest()


def regular(path):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and path.resolve(strict=True) == path)
    return info


def read(path):
    require(regular(path).st_size <= 32*MIB)
    return path.read_bytes()


def source(plan, historical=None):
    checkpoint = plan["checkpointId"]
    release = checkpoint[7:]
    archive = STORE/release/(checkpoint+".sabrec")
    side = archive.with_suffix(".sabrec.json")
    require(set(archive.parent.iterdir()) == {archive, side} and regular(side).st_uid == UID)
    raw = read(side)
    meta = parse(raw)
    require(meta["id"] == meta["deploymentId"] == checkpoint and meta["releaseId"] == release
            and meta["remotePath"] == f"{REMOTE}/{release}/{archive.name}" and meta["remoteVerified"] is True
            and meta["sourceDatabase"] == plan["sourceDatabase"]
            and meta["checksum"] == plan["ciphertextSha256"]
            and meta["size"] == plan["ciphertextSize"] == regular(archive).st_size
            and meta.get("lastDrill", {}).get("status") != "RUNNING")
    if historical is None:
        for other in STORE.glob("*/*.sabrec.json"):
            if other != side:
                require(json.loads(read(other))["createdAt"] < meta["createdAt"])
    else:
        require(historical == (checkpoint, meta["checksum"], sha(raw))
                and meta["manifest"]["formatVersion"] == 2)
    manifest = meta["manifest"]
    version = manifest["formatVersion"]
    require(manifest["packageType"] == "COMPLETE" and type(version) is int and version in (1, 2))
    entries = {item["path"]: item["sha256"] for item in manifest["components"]}
    require(len(entries) == len(manifest["components"]) and "database/main.dump" in entries)
    inquiry = [path for path in entries if path.startswith("inquiry/")]
    if version == 2:
        mode = "erp-only"
        require(manifest.get("applicationTopology") == mode and not inquiry
                and "inquiryRetirementArchive" in meta
                and same_json(manifest.get("inquiryRetirementArchive"), meta["inquiryRetirementArchive"]))
    else:
        mode = "legacy-inquiry"
        require("applicationTopology" not in manifest and inquiry == ["inquiry/inquiry.db"])
    active = "database/protected-role-acls.json"
    dormant = "recovery-coordination/deployment-protected-dormant-acl.json"
    require((active in entries) != (dormant in entries))
    require(entries.get(active, entries.get(dormant)) == plan["snapshotSha256"])
    if dormant in entries:
        require(len(plan["roles"]) == 3 and all(role["login"] is False for role in plan["roles"]))
    retired = ()
    if "inquiryRetirementArchive" in meta:
        phase("RETIREMENT")
        receipt = meta["inquiryRetirementArchive"]
        fingerprint = receipt["remoteFingerprint"]
        deployment = receipt["deploymentId"]
        require(re.fullmatch(r"deploy-[A-Za-z0-9._-]{1,120}", deployment))
        if version == 1:
            require(deployment == checkpoint and receipt["rollbackCheckpointSha256"] == plan["ciphertextSha256"]
                    and receipt["plaintextSqliteSha256"] == entries["inquiry/inquiry.db"])
        encrypted = STORE/"inquiry-retirement"/(deployment+".sqlite.encrypted")
        evidence = encrypted.with_suffix(".encrypted.json")
        # Writer-mount timestamps need not match this host. The immutable
        # worker also checks both local fingerprints across decryption.
        require(receipt["format"] == "sabalan-retired-inquiry-archive/v1"
                and all(re.fullmatch("[a-f0-9]{64}", receipt[field]) for field in
                        ("rollbackCheckpointSha256", "plaintextSqliteSha256", "archiveSha256"))
                and type(fingerprint["size"]) is int and fingerprint["size"] == regular(encrypted).st_size > 0
                and type(fingerprint["mtimeMs"]) in (int, float) and math.isfinite(fingerprint["mtimeMs"])
                and same_json(parse(read(evidence)), receipt))
        digest = hashlib.sha256()
        with encrypted.open("rb") as stream:
            while chunk := stream.read(MIB):
                digest.update(chunk)
        require(digest.hexdigest() == receipt["archiveSha256"])
        retired = (encrypted, evidence)
    return side, raw, entries["recovery-coordination/deployment-protected-catalog-source.json"], retired, mode


def require_clear(metadata):
    require(metadata.get("active", False) is False and metadata.get("incidentOpen", False) is False
            and metadata.get("incidentHold") is None and metadata.get("drillHold") is None)


def check_holds(run, release_dir, preparing=False):
    qa = PRIVATE/"native-qa"
    shared = (PRIVATE, qa, STORE.parent, STORE)
    folders = [*shared, run]
    for folder in (run/"work"/"coordination", run/"work"/"reports"):
        if not preparing or os.path.lexists(folder):
            folders.append(folder)
    for folder in folders:
        if folder == qa and qa.name not in os.listdir(PRIVATE):
            continue
        require(folder.resolve(strict=True) == folder and stat.S_ISDIR(folder.lstat().st_mode))
        for path in folder.iterdir():
            # Shared custody roots also contain unrelated archived operations.
            if folder in shared and not any(token in path.name for token in
                                            (run.name, run.name.split(".")[-1], release_dir.name+".")):
                require(not re.fullmatch(r"\.?(incident([-_]hold|[-_]open)?|holds?|active)(\.json)?",
                                         path.name, re.I))
            else:
                require(not re.search(r"(?:^|[-_.])(incident|hold|unproven|active)(?:$|[-_.])",
                                      path.name, re.I))
            if path.name == "operator-state.json":
                state = parse(read(path))
                require(state.get("incidentOpen") is False)
                require_clear(state)


def verify_prior_publication(meta, host):
    """Check prior V2 publication against its own source, boot, seal and component pins."""
    record = meta["lastDrill"]
    require(record["status"] == "HEALTHY")
    roles = record["verifiedDatabaseRoles"]
    components = meta["manifest"]["components"]
    entries = {item["path"]: item["sha256"] for item in components}
    snapshots = [entries[k] for k in ("database/protected-role-acls.json",
                 "recovery-coordination/deployment-protected-dormant-acl.json") if k in entries]
    catalog = entries["recovery-coordination/deployment-protected-catalog-source.json"]
    receipt = meta["inquiryRetirementArchive"]
    require(len(entries) == len(components) and len(snapshots) == 1 and "database/main.dump" in entries
            and not any(k.startswith("inquiry/") for k in entries)
            and same_json(receipt, meta["manifest"]["inquiryRetirementArchive"])
            and isinstance(roles["owner"], str) and roles["owner"])
    boot = record["recoveryKernelBootIdSha256"]
    for digest in (boot, snapshots[0], roles["targetSealSha256"], catalog,
                   receipt["archiveSha256"], receipt["plaintextSqliteSha256"]):
        require(re.fullmatch("[a-f0-9]{64}", digest))
    payloads = record["applicationPayloads"]
    env = dict(INQUIRY_RECOVERY_MODE="erp-only",
               PERSONNEL_PERFORMANCE_ENCRYPTION_KEY_ID=payloads["vaultKeyId"],
               PERSONNEL_PERFORMANCE_EXPORT_ENCRYPTION_KEY_ID=payloads["exportKeyId"])
    original = dict(meta, independentRestoreVerified=False)
    del original["lastDrill"]
    verify_publication(json.dumps(original), json.dumps(meta), milliseconds(meta["createdAt"]),
                       int(time.time()*1000), dict(checkpointId=meta["id"], snapshotSha256=snapshots[0]),
                       roles["owner"], roles["targetSealSha256"], dict(host, kernelBootIdSha256=boot),
                       catalog, True, env)


def historical_catalog(side, raw, work, verify_bytes=False):
    """Pin every object except the sole writable sidecar, whose publication is checked separately."""
    target = parse(raw)
    require(target["independentRestoreVerified"] is False and "lastDrill" not in target)
    check_holds(work.parent, side.parent, preparing=True)
    host = observe_host()
    objects = {}
    points = {}
    checksums = set()
    retention = {}
    for folder in [STORE, *sorted(path for path in STORE.iterdir() if path.is_dir())]:
        info = folder.lstat()
        require(stat.S_ISDIR(info.st_mode) and folder.resolve(strict=True) == folder)
        require(not re.search(r"(?:^|[-_.])(incident|holds?|unproven|active|running)(?:$|[-_.])",
                              folder.name, re.I))
        objects[str(folder)] = [info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid]
        if folder != side.parent:
            objects[str(folder)].extend([info.st_mtime_ns, info.st_ctime_ns])
        for path in sorted(folder.iterdir()):
            if path.is_dir() and folder == STORE:
                continue
            info = regular(path)
            if path == side:
                data = raw
            else:
                key = [info.st_dev, info.st_ino, info.st_mode, info.st_uid, info.st_gid,
                       info.st_size, info.st_mtime_ns, info.st_ctime_ns]
                objects[str(path)] = key
                if path.name.endswith(".sabrec"):
                    require(path.with_suffix(".sabrec.json").is_file())
                    continue
                require(not re.search(r"(?:^|[-_.])(incident|holds?|unproven|active|running)(?:$|[-_.])",
                                      path.name, re.I))
                if path.name.endswith(".sqlite.encrypted"):
                    continue
                data = read(path)
                key.append(sha(data))
                if path == STORE/"retention-audit.jsonl":
                    for line in data.splitlines():
                        entry = parse(line)
                        require(entry["event"] in ("RETENTION_INTENT", "RETENTION_ARCHIVE_REMOVED",
                                                   "RETENTION_COMPLETED"))
                        retention[entry["id"], entry["checksum"]] = entry["event"]
                if not path.name.endswith(".sabrec.json"):
                    continue
            meta = parse(data)
            require_clear(meta)
            require(meta.get("hold") is None and meta.get("retentionHold") is None
                    and meta.get("status") != "RUNNING")
            release = folder.name
            checkpoint = "deploy-" + release
            archive = path.with_suffix("")
            manifest = meta["manifest"]
            stamp = milliseconds(meta["createdAt"])
            require(re.fullmatch("[A-Za-z0-9_-]{1,153}", release)
                    and path.name == checkpoint+".sabrec.json" and folder.parent == STORE
                    and set(folder.iterdir()) == {path, archive}
                    and checkpoint == meta["id"] == meta["deploymentId"] and meta["releaseId"] == release
                    and meta["remotePath"] == f"{REMOTE}/{release}/{archive.name}" and meta["remoteVerified"] is True
                    and type(meta["size"]) is int and meta["size"] == regular(archive).st_size > 0
                    and re.fullmatch("[a-f0-9]{64}", meta["checksum"]) and meta["checksum"] not in checksums
                    and stamp not in points and manifest["packageType"] == "COMPLETE"
                    and type(manifest["formatVersion"]) is int and manifest["formatVersion"] == 2
                    and manifest["applicationTopology"] == "erp-only"
                    and meta.get("lastRehearsal", {}).get("status") != "RUNNING")
            checksums.add(meta["checksum"])
            if verify_bytes:
                digest = hashlib.sha256()
                with archive.open("rb") as stream:
                    while chunk := stream.read(MIB):
                        digest.update(chunk)
                require(digest.hexdigest() == meta["checksum"])
            if meta["independentRestoreVerified"] is True:
                verify_prior_publication(meta, host)
            else:
                require(meta["independentRestoreVerified"] is False and "lastDrill" not in meta)
            points[stamp] = meta
    identifiers = {meta["id"] for meta in points.values()}
    require(all(event == "RETENTION_COMPLETED" and checkpoint not in identifiers and checksum not in checksums
                for (checkpoint, checksum), event in retention.items()))
    created = milliseconds(target["createdAt"])
    require(points.get(created) == target and sum(stamp > created and meta["independentRestoreVerified"]
            for stamp, meta in points.items()) >= 2)
    return sha(json.dumps(objects, sort_keys=True).encode())


def runtime():
    require(private_file(KEY, {0o400}) <= 65536 and sha(KEY.read_bytes()) == KEY_PIN)
    require(private_file(ENV, {0o600}) <= MIB)
    allowed = {"PRODUCTION_DATABASE_URL", "PERSONNEL_PERFORMANCE_ENCRYPTION_KEY_ID",
               "PERSONNEL_PERFORMANCE_ENCRYPTION_KEY_BASE64", "PERSONNEL_PERFORMANCE_EXPORT_ENCRYPTION_KEY_ID",
               "PERSONNEL_PERFORMANCE_EXPORT_ENCRYPTION_KEY_BASE64"}
    values = {}
    for line in ENV.read_text().splitlines():
        key, _, value = line.partition("=")
        if key in allowed:
            require(key not in values and value and not re.search(r"""[\s'"\x00]""", value))
            values[key] = value
    require(values.keys() == allowed)
    return values


def settings(scratch, target, side, seal_pin, mode):
    def secret(name):
        path = scratch/name
        require(private_file(path, {0o400}) == 64)
        value = path.read_text()
        require(re.fullmatch("[a-f0-9]{64}", value))
        return value

    return dict(PATH="/usr/local/bin:/usr/bin:/bin", HOME="/tmp", NODE_ENV="test", BACKEND_RUNTIME_ROLE="control",
                DATABASE_URL=f"postgresql://{target['owner']}:{secret('owner.password')}@localhost:5432/"
                             "sabalan_drill?host=/mnt&connection_limit=3&pool_timeout=10",
                DEPLOYMENT_DRILL_DATABASE_MARKER=secret("marker"), DEPLOYMENT_DRILL_ISOLATED="true",
                DEPLOYMENT_DRILL_ROLE_TARGET_FILE="/role-target.json", DEPLOYMENT_DRILL_ROLE_TARGET_SHA256=seal_pin,
                DEPLOYMENT_REMOTE_RECOVERY_PRIVATE_KEY_FILE="/key.pem", DEPLOYMENT_REMOTE_MOUNT=REMOTE,
                DEPLOYMENT_DRILL_METADATA_PATH=f"{REMOTE}/{side.parent.name}/{side.name}",
                RECOVERY_STORAGE_DIR="/app/storage/recovery", RECOVERY_COORDINATION_DIR="/app/recovery-coordination",
                INQUIRY_RECOVERY_SOURCE_DIR="/app/recovery-sources/inquiry", INQUIRY_RECOVERY_MODE=mode,
                DEPLOYMENT_REPORT_DIR="/app/deployment-reports")


class WorkerError(ValueError):
    pass


def phase(name):
    if __name__ == "__main__":
        try:
            print(json.dumps({"phase": name}), file=sys.stderr, flush=True)
        except OSError:
            pass  # Lost supervision output must never interrupt lock ownership.


WORKER = r"""
const env = JSON.parse(require('node:fs').readFileSync(0,'utf8'))
const result = require('node:child_process').spawnSync('sh',
  ['scripts/with-backend-control-ownership.sh','node','dist/scripts/deployment-recovery-drill.js'],
  {env, stdio:['ignore','ignore','pipe'], encoding:'utf8', maxBuffer:4*1024*1024})
if (result.status !== 0) {
  // Native stderr can include credentials. Never forward a line or message.
  try {
    const failure = JSON.parse(result.stderr.trim().split('\n').pop())
    if (failure.ok === false && typeof failure.code === 'string' &&
        /^[A-Z][A-Z0-9_]{2,95}$/.test(failure.code)) {
      require('node:fs').writeSync(1, failure.code)
    }
  } catch {}
}
process.exit(result.status === 0 ? 0 : 1)
"""


def options(scratch, work, side, seal, retired):
    release = f"{REMOTE}/{side.parent.name}"
    archive = side.with_suffix("")
    machine = "/sys/class/dmi/id/product_uuid"
    args = ["-i", "--network=none", "--read-only", "--pull=never", "--log-driver=none", "--ulimit=core=0",
            "--security-opt=no-new-privileges", "--cap-drop=ALL", "--cap-add=DAC_OVERRIDE", "--user=0:0",
            "--workdir=/app", "--entrypoint=node", "--tmpfs=/tmp:rw,nosuid,nodev,size=128m,mode=1777"]

    def bind(src, dst, readonly=True):
        args.extend(["--mount", f"type=bind,src={src},dst={dst}" + (",readonly" if readonly else "")])

    bind(scratch/"socket", "/mnt")
    bind(machine, machine)
    bind(KEY, "/key.pem")
    bind(seal, "/role-target.json")
    bind(side.parent, release, False)
    bind(archive, release+"/"+archive.name)
    for path in retired:
        bind(path, f"{REMOTE}/inquiry-retirement/{path.name}")
    for name, dst in (("storage","storage"), ("uploads","uploads"), ("reports","deployment-reports"),
                      ("inquiry","recovery-sources/inquiry"), ("coordination","recovery-coordination")):
        (work/name).mkdir(mode=0o700, exist_ok=name == "coordination")
        bind(work/name, "/app/"+dst, False)
    return [*args, IMAGE, "-e", WORKER]


DOCKER = ["/usr/bin/docker", "--host=unix:///var/run/docker.sock"]
SAFE = {"PATH":"/usr/bin:/bin", "LC_ALL":"C"}


def docker(*args):
    return subprocess.run([*DOCKER, *args], env=SAFE, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, check=True, timeout=60).stdout.decode().strip()


def supervise(args, env, scratch, work):
    phase("CREATE")
    cid = docker("create", *args)
    require(re.fullmatch("[0-9a-f]{64}", cid))
    phase("START")
    process = subprocess.Popen([*DOCKER, "start", "-ai", cid], env=SAFE, stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)

    # Keep both locks while Docker cannot prove the worker stopped.
    deadline = time.monotonic() + 3*3600
    data = json.dumps(env).encode()
    completed = False
    try:
        while True:
            try:
                output = process.communicate(input=data, timeout=2)
                completed = process.returncode == 0
                break
            except subprocess.TimeoutExpired:
                data = None
                try:
                    capacity(scratch, work)
                except Exception:
                    phase("CAPACITY")
                    raise
                require(time.monotonic() < deadline)
    finally:
        while True:
            try:
                if not completed:
                    try:
                        docker("kill", cid)
                    except subprocess.CalledProcessError:
                        pass  # May already be stopped. Require independent readback.
                state = docker("inspect", "--format", "{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}", cid)
                if state.startswith(("exited ", "created ")):
                    if docker("rm", cid) == cid:
                        break
                else:
                    completed = False  # A nonterminal worker still needs to be stopped.
            except (OSError, subprocess.SubprocessError):
                pass  # Retry readback without discarding the worker exit result.
            time.sleep(5)
        phase("EXIT")
        process.wait()
    if not completed or state != "exited 0 false":
        code = output[0] if isinstance(output, tuple) else None
        if code and re.fullmatch(rb"[A-Z][A-Z0-9_]{2,95}", code):
            raise WorkerError(code.decode("ascii"))
        raise WorkerError("WORKER_FAILED")


if __name__ == "__main__":
    try:
        os.umask(0o077)
        for sig in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, signal.SIG_IGN)
        _, image, inventory, pin, scratch, work, *flags = sys.argv
        require(not flags or (len(flags) == 4 and flags[0] == "--historical-v2"))
        print(json.dumps(run(Path(image), Path(inventory), pin, Path(scratch), Path(work),
                             historical=tuple(flags[1:]) if flags else None)))
    except WorkerError as error:
        sys.exit("INDEPENDENT_DRILL_RESTORE_REJECTED " + str(error))
    except Exception:
        sys.exit("INDEPENDENT_DRILL_RESTORE_REJECTED")
