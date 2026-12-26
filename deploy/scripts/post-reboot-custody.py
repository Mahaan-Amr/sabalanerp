"""Offline consistency review only. No path, network, device or process access."""
import base64
import hashlib
import json
import re
import sys
import time
from datetime import datetime

GEN = "ui-9a9bac9b5b2740488a7a0c3dcd03832f"
OLD = "ui-64cb7491bd874964ab705bfaed0c321c"
RAW = "23d9dd9970c9e947eec8fb981b5ca457e72ee1f6f9bdafd77baf723018a71e2b"
CUSTODY = "1e85b0d9c10b3bee2a5d70e9c94b23cd89fc1529ce4ac6bc68b8423cc08e3881"
DETACHED = "41229e70a39fced2ebcfdc0b0d398609e2cace7db0b07c4a16164f28fc9b423b"
START = "481e4dfdd2e8772b8079c7f0ace331286a556fb7ca542cfa1bc4de773eec2857"
SIZE = 11 * 1024**3
REBOOT = int(datetime.fromisoformat("2026-12-26T06:13:31+00:00").timestamp()) * 1000
LIMIT = 8 * 1024**2
PATH = "C:\\Users\\PC\\sabalanerp-qa-" + GEN[3:] + "\\data.ext4"
PERMISSIONS = ("releaseAdmission", "custodyReleased", "deleteAuthorized", "deletionAuthorized",
               "detachAuthorized", "restartAuthorized", "allocationAuthorized", "engineAuthorized",
               "apiAdmission", "replay", "qualified", "cleanShutdownProven", "continuityProven",
               "sourceReadAuthorized", "noWriterProven", "detachmentVerified", "archiveAuthorized")


def check(ok):
    if not ok:
        raise ValueError()


def unique(pairs):
    result = dict(pairs)
    check(len(result) == len(pairs))
    return result


def decode(raw):
    obj = json.loads(raw.decode("utf-8"), object_pairs_hook=unique,
                     parse_constant=lambda _: check(False))
    check(type(obj) is dict)
    return obj


def digest(data):
    return hashlib.sha256(data).hexdigest()


def pin(value):
    check(type(value) is str and re.fullmatch("[0-9a-f]{64}", value)
          and len(set(value)) > 1)
    return value


def original(bundle, name, expected):
    data = base64.b64decode(bundle["originals"][name], validate=True)
    check(0 < len(data) <= 1024**2 and digest(data) == pin(expected))
    return decode(data)


def prior(b):
    # Frozen custody authenticates the old readback through ready.json.
    c = original(b, "custody", CUSTODY)
    check(c["releaseGeneration"] is False and c["priorGenerationReleased"] is False and c["safetyOid"] == 16384
          and c["restoredOid"] == 73877 and c["generation"] == OLD)
    ready = original(b, "ready", c["readySha256"])
    check(ready["releaseGeneration"] is False and ready["detachedSha256"] == DETACHED and ready["rawSha256"] == RAW
          and ready["generation"] == OLD and ready["reservation"] == c["reservation"])
    read = original(b, "readback", ready["readback"])
    commit = original(b, "commit", read["commit"])
    remote = commit["remote"]
    req = remote["request"]
    check(read["format"] == "isolated-ui-readback/v1" and read["generation"] == OLD
          and read["rawBytes"] == SIZE and read["readbackSha256"] == RAW
          and read["archiveSha256"] == ready["archiveSha256"] == remote["sha256"]
          and read["id"] == req["id"] and 0 < read["bytes"] == req["bytes"] <= 12 * 1024**3
          and read["custodyReleased"] is False)
    check(all(row["releaseAdmission"] is False for row in (read, commit, remote)))
    for key in ("measurement", "admission"):
        check(pin(read[key]) == req[key])
    return pin(ready["archiveSha256"]), pin(commit["keyPin"]), ready["readback"]


def reviewed(row, now):
    check(type(row["observedAt"]) is int and 0 < row["observedAt"] <= now)
    check(row["independentReview"] is True and row["releaseAdmission"] is False)
    return pin(row["evidenceSha256"])


def current(b, name, now):
    row = b[name]
    reviewed(row, now)
    check(REBOOT <= row["observedAt"] <= b["reviewedAt"] <= now
          and now - row["observedAt"] < 900000
          and row["bootEvidence"] == pin(b["boot"]["evidenceSha256"]))
    return row


def ntfs(row):
    check(row["generation"] == GEN and row["path"] == PATH and row["filesystem"] == "NTFS"
          and row["ntfsVolume"] == "158262914271363137" and row["singleLink"] is True
          and row["reparse"] is False and row["deletePending"] is False
          and row["sparse"] is row["compressed"] is False
          and type(row["bytes"]) is type(row["allocated"]) is int
          and row["bytes"] == row["allocated"] == SIZE)
    for k in ("ntfsFile", "ntfsParent", "changeTime", "lastWriteTime"):
        check(re.fullmatch("[1-9][0-9]{0,19}", row[k]) and int(row[k]) < 2**64)
    check(row["ntfsFile"] != row["ntfsParent"])


def history(b, now):
    start = original(b, "startup", START)
    check(start["newGeneration"] == GEN and start["custody"] == CUSTODY)
    old = b["historical"]
    reviewed(old, now)
    ntfs(old)
    check(old["observedAt"] < REBOOT and old["wslInode"] == "1970324838631720"
          and old["correlation"] == "independent-cross-os" and pin(old["crossOS"]) != old["evidenceSha256"])


def boot(b, now):
    row = b["boot"]
    reviewed(row, now)
    check(row["rebootAt"] == REBOOT and row["generation"] == GEN
          and row["observedAt"] >= REBOOT and row["observedAt"] <= b["reviewedAt"]
          and row["previousMonitorLost"] is True
          and row["qaDistro"] == "Stopped" and now - row["observedAt"] < 900000)
    check(pin(row["monitorLossEvidence"]) != row["evidenceSha256"])


def observations(b, now):
    x, y = [current(b, name, now) for name in ("before", "after")]
    ntfs(x)
    ntfs(y)
    check(x["observedAt"] < y["observedAt"] and x["evidenceSha256"] != y["evidenceSha256"])
    check(x["evidenceSha256"] != x["bootEvidence"] != y["evidenceSha256"])
    return x, y


def gap(b, now):
    row = current(b, "gap", now)
    check(row["status"] == "UNRESOLVED" and row["continuousMonitoring"] is False
          and row["missingIntervalPreserved"] is True)
    last = row["lastVerifiedAt"]
    check(last is None or (type(last) is int and 0 < last < REBOOT and pin(row["lastEvidence"])))
    first = row["firstNewObservationAt"]
    check(type(first) is int and REBOOT <= first <= row["observedAt"]
          and first <= b["before"]["observedAt"] and pin(row["firstEvidence"]))


def exclusion(b, now):
    x, y = observations(b, now)
    row = current(b, "exclusion", now)
    check(row["generation"] == GEN and row["path"] == PATH
          and row["before"] == x["evidenceSha256"] and row["after"] == y["evidenceSha256"])
    check(type(row["from"]) is type(row["through"]) is int
          and REBOOT <= row["from"] <= x["observedAt"] < y["observedAt"]
          <= row["through"] <= row["observedAt"])
    check(row["reattachmentFenced"] is True and row["writerFenceEnforced"] is True)
    keys = ("windowsHandles", "mappings", "vmAttachments", "loops", "mounts",
            "namespaceReferences", "pendingTransfers", "writers", "unknowns")
    refs = {row["evidenceSha256"], x["evidenceSha256"], y["evidenceSha256"]}
    for key in keys:
        item = row["coverage"][key]
        check(item["complete"] is True and type(item["count"]) is int and item["count"] == 0)
        ref = pin(item["source"])
        check(ref not in refs)
    return row["through"]


def holds(b, now, old):
    name = "priorHold" if old else "inPlace"
    row = current(b, name, now)
    check(row["generation"] == (OLD if old else GEN) and row["holdsPreserved"] is True
          and row["mandateReleased"] is False and row["locksContinuous"] is False
          and row["originalRecordsHeld"] is True and row["noReuse"] is True
          and pin(row["inventory"]) != row["evidenceSha256"])
    if old:
        check(prior(b) == (row["archiveSha256"], row["keyPin"], row["readback"])
              and row["permanentHold"] is True and row["durableKeyProtected"] is True
              and row["safety452Held"] is True and row["restored439Held"] is True)
    else:
        check(row["path"] == PATH and row["sourceRetained"] is True
              and row["after"] == pin(b["after"]["evidenceSha256"])
              and row["observedAt"] >= b["after"]["observedAt"]
              and row["bytesReserved"] == SIZE and row["supportPreserved"] is True
              and row["noCleanup"] is True and row["isolationRequired"] is True)


def assess(b, now):
    check(b["format"] == "post-reboot-custody/v1" and b["generation"] == GEN
          and b["priorGeneration"] == OLD and b["releaseAdmission"] is False
          and b["independentReview"] is True and type(b["reviewedAt"]) is int
          and REBOOT <= b["reviewedAt"] <= now < b["reviewedAt"] + 900000)
    names = ("boot", "historical", "before", "after", "gap", "exclusion", "inPlace", "priorHold")
    check(set(b) <= set(names) | {"format", "generation", "priorGeneration", "releaseAdmission",
                                  "independentReview", "reviewedAt", "originals"})
    for name in names:
        if name in b:
            check(type(b[name]) is dict and all(b[name].get(k, False) is False for k in PERMISSIONS))
    checks = {}

    def record(name, fn, label="RECORDS_CONSISTENT"):
        try:
            value = fn()
        except (ValueError, KeyError, TypeError, OverflowError, RecursionError):
            checks[name] = "UNRESOLVED"
            return None
        checks[name] = label
        return value

    record("boot", lambda: boot(b, now))
    record("gapRecord", lambda: gap(b, now), "GAP_DOCUMENTED")
    record("priorHistory", lambda: prior(b))
    record("priorHold", lambda: holds(b, now, True))
    record("historicalNTFS", lambda: history(b, now))
    pair = record("currentNTFS", lambda: observations(b, now))
    record("inPlace", lambda: holds(b, now, False))
    through = record("exclusion", lambda: exclusion(b, now), "BOUNDED_RECORD_ONLY")
    if checks["boot"] == "UNRESOLVED":
        for key in ("currentNTFS", "priorHold", "inPlace", "exclusion", "gapRecord"):
            checks[key] = "UNRESOLVED"
        pair = through = None
    checks["currentStability"] = "UNRESOLVED"
    if pair:
        fields = ("ntfsFile", "ntfsParent", "changeTime", "lastWriteTime")
        checks["currentStability"] = ("MATCH_AT_OBSERVATIONS" if all(
            pair[0][key] == pair[1][key] for key in fields) else "MISMATCH")
    if checks["currentStability"] != "MATCH_AT_OBSERVATIONS":
        checks["exclusion"] = "UNRESOLVED"
        through = None
    groups = {"fileIdentity": ("ntfsVolume", "ntfsParent", "ntfsFile"),
              "timestamps": ("changeTime", "lastWriteTime"), "content": ("rawSha256",)}
    for label, keys in groups.items():
        checks[label] = "UNRESOLVED"
        if pair and checks["historicalNTFS"] != "UNRESOLVED":
            rows = (b["historical"], *pair)
            if label == "content":
                try:
                    for row in rows:
                        pin(row["rawSha256"])
                        check(row["fullHash"] is True)
                except (KeyError, ValueError, TypeError):
                    continue
            checks[label] = ("MATCH_AT_OBSERVATIONS" if all(
                all(row[k] == rows[0][k] for row in rows) for k in keys) else "MISMATCH")
    if (not all(checks[k] == "MATCH_AT_OBSERVATIONS" for k in groups)
            or checks["exclusion"] == "UNRESOLVED" or checks["gapRecord"] == "UNRESOLVED"):
        checks["inPlace"] = "UNRESOLVED"
    return dict(checks=checks, exclusionReportedThrough=through,
                unresolvedAlways=["monitoringGap", "currentWriterStatus", "cleanExit", "detachment", "custodyContinuity"],
                unresolved=[k for k, v in checks.items() if v in ("MISMATCH", "UNRESOLVED")])


def main():
    report = dict(format="post-reboot-custody-report/v1", generation=GEN, priorGeneration=OLD,
                  outcome="INTERRUPTED_UNRESOLVED", monitoringGap="UNRESOLVED",
                  continuity="LOST", disposition="PRESERVE_IN_PLACE", newGeneration="BLOCKED",
                  **dict.fromkeys(PERMISSIONS, False))
    status = 2
    try:
        check(len(sys.argv) == 2 and sys.flags.isolated and sys.dont_write_bytecode)
        raw = sys.stdin.buffer.read(LIMIT + 1)
        check(0 < len(raw) <= LIMIT and digest(raw) == pin(sys.argv[1]))
        now = time.time_ns() // 1_000_000
        result = assess(decode(raw), now)
        report.update(result, bundleSha256=digest(raw), reviewedAt=now)
        # No successful exit for consumption by an admission pipeline.
        status = 3
    except Exception:
        report["unresolved"] = ["INPUT_REJECTED"]
    print(json.dumps(report, sort_keys=True, separators=(",", ":")))
    return status


if __name__ == "__main__":
    sys.exit(main())
