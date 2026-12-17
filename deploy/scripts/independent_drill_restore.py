"""Supervised, sealed independent recovery on the backup host only."""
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


def run(image, inventory, pin, scratch, work):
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
        side, raw, catalog, retired, mode = source(plan)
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
        try:
            phase("RESTORE")
            supervise(options(scratch, work, side, seal, retired), env, scratch, work)
        except Exception:
            failed = read(side)
            if failed != raw:
                verify_running(raw, failed)
                restore_owner(side, original, failed)
            raise
        phase("READBACK")
        require(observe_host() == host)
        updated = read(side)
        meta = json.loads(updated)
        record = meta["lastDrill"]
        operation = record["operationId"]
        require(re.fullmatch("drill-"+plan["checkpointId"]+"-[0-9]+", operation))
        report = read(work/"reports"/(operation+".json"))
        require(json.loads(report) == dict(metadata=json.loads(raw), drill=record)
                and meta == dict(json.loads(raw), independentRestoreVerified=True, lastDrill=record)
                and record["status"] == "HEALTHY" and record["phase"] == "COMPLETE"
                and record["checkpointId"] == plan["checkpointId"] and record["checksum"] == plan["ciphertextSha256"]
                and record["recoveryMachineUuidSha256"] == host["machineUuidSha256"]
                and record["recoveryKernelBootIdSha256"] == host["kernelBootIdSha256"]
                and record.get("retiredInquiryExcluded" if mode == "erp-only" else "stagedSqliteIntegrity") is True
                and record["verifiedDatabaseRoles"] == dict(snapshotSha256=plan["snapshotSha256"],
                                                            owner=target["owner"], targetSealSha256=seal_pin)
                and record["verifiedProtectedCatalog"] == dict(sourceComponentSha256=catalog))
        if retired:
            receipt = json.loads(raw)["inquiryRetirementArchive"]
            require(record["verifiedRetiredInquiry"] == dict(archiveSha256=receipt["archiveSha256"],
                                                            plaintextSqliteSha256=receipt["plaintextSqliteSha256"]))
            if mode == "erp-only":
                require(json.loads(read(work/"coordination"/"inquiry-retirement.json")) == receipt)
        restore_owner(side, original, updated)
    return dict(ok=True, stopped=True, operationId=operation, reportSha256=sha(report), sidecarSha256=sha(updated))


PRIVATE = ROOT/"sabalan-recovery-private"
KEY = PRIVATE/"remote-recovery-private.pem"
KEY_PIN = "53f04770a79b7683e4575f2be6aa2d1fd7ee01594bb9a707ffcd7cdb0692e38d"
ENV = PRIVATE/"drill-current-6e8-8bf-tools-20261117/runtime.env"
STORE = Path("/srv/sabalanerp-recovery/checkpoints")
UID = 997
REMOTE = "/app/deployment-remote"


def verify_running(raw, failed):
    original, changed = json.loads(raw), json.loads(failed)
    record = changed["lastDrill"]
    require(re.fullmatch("drill-"+original["id"]+"-[0-9]+", record["operationId"])
            and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}\.[0-9]{3}Z", record["startedAt"]))
    expected = dict(format="sabalan-independent-checkpoint-drill/v1", status="RUNNING", phase="RESTORING",
                    operationId=record["operationId"], checkpointId=original["id"], releaseId=original["releaseId"],
                    checksum=original["checksum"], size=original["size"], startedAt=record["startedAt"])
    require(changed == dict(original, independentRestoreVerified=False, lastDrill=expected))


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


def source(plan):
    checkpoint = plan["checkpointId"]
    release = checkpoint[7:]
    archive = STORE/release/(checkpoint+".sabrec")
    side = archive.with_suffix(".sabrec.json")
    require(set(archive.parent.iterdir()) == {archive, side} and regular(side).st_uid == UID)
    raw = read(side)
    meta = json.loads(raw)
    require(meta["id"] == meta["deploymentId"] == checkpoint and meta["releaseId"] == release
            and meta["remotePath"] == f"{REMOTE}/{release}/{archive.name}" and meta["remoteVerified"] is True
            and meta["sourceDatabase"] == plan["sourceDatabase"]
            and meta["checksum"] == plan["ciphertextSha256"]
            and meta["size"] == plan["ciphertextSize"] == regular(archive).st_size
            and meta.get("lastDrill", {}).get("status") != "RUNNING")
    for other in STORE.glob("*/*.sabrec.json"):
        if other != side:
            require(json.loads(read(other))["createdAt"] < meta["createdAt"])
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
                and json.dumps(manifest.get("inquiryRetirementArchive"), sort_keys=True) == json.dumps(meta["inquiryRetirementArchive"], sort_keys=True))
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
                and math.isfinite(fingerprint["mtimeMs"]) and json.loads(read(evidence)) == receipt)
        digest = hashlib.sha256()
        with encrypted.open("rb") as stream:
            while chunk := stream.read(MIB):
                digest.update(chunk)
        require(digest.hexdigest() == receipt["archiveSha256"])
        retired = (encrypted, evidence)
    return side, raw, entries["recovery-coordination/deployment-protected-catalog-source.json"], retired, mode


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
                if state.startswith(("exited ", "created ")) and docker("rm", cid) == cid:
                    break
            except (OSError, subprocess.SubprocessError):
                pass
            completed = False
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
        _, image, inventory, pin, scratch, work = sys.argv
        print(json.dumps(run(Path(image), Path(inventory), pin, Path(scratch), Path(work))))
    except WorkerError as error:
        sys.exit("INDEPENDENT_DRILL_RESTORE_REJECTED " + str(error))
    except Exception:
        sys.exit("INDEPENDENT_DRILL_RESTORE_REJECTED")
