"""Consume fresh protected storage-preflight.sh output under the deployment lock."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import traffic_meter as meter


def require(condition):
    if not condition:
        raise ValueError("invalid release budget")


def count(value, minimum=0):
    require(type(value) is int and minimum <= value < 2**53)
    return value


def headroom(receipt, project, mode):
    require(receipt["project"] == project and receipt["mode"] == mode
            and receipt["ok"] is True and receipt["sufficient"] is True)
    mounts = receipt["capacity"]
    require(isinstance(mounts, list) and mounts)
    margins = []
    for mount in mounts:
        free = count(mount["availableBytes"]) - count(mount["requiredBytes"], 1)
        require(free >= 0 and count(mount["shortfallBytes"]) == 0)
        margins.append(free)
    require(min(margins) == count(receipt["availableBytes"]) - count(receipt["requiredBytes"], 1))
    return min(margins)


def read_json(path, limit):
    require(not path.is_symlink() and path.is_file() and path.stat().st_size <= limit)
    return json.loads(path.read_bytes(), object_pairs_hook=meter.unique_fields)


def evaluate_quota(args, traffic):
    try:
        history = read_json(args.history, 1048576)
        policy = read_json(args.quota, 16384)
        baseline = policy["baseline"]
        current = history["last"]
        gap = history.get("last_gap")
        require(gap is None or meter.timestamp(baseline["observed_at"]) > meter.timestamp(gap))
        age = datetime.now(timezone.utc) - meter.timestamp(current["observed_at"])
        require(0 <= age.total_seconds() <= 360)
        limits = argparse.Namespace(command="plan", max_age_seconds=policy["max_age_seconds"],
                                    warn_bytes=policy["warn_bytes"], defer_bytes=policy["defer_bytes"], **traffic)
        return meter.evaluate(limits, baseline, current, meter.mapped_provider(policy))
    except (OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError, RecursionError):
        return {"status": "unknown"}


def budget(args):
    raw = sys.stdin.buffer.read(2**22 + 1)
    require(len(raw) <= 2**22)
    inspection, local, backup = [json.loads(row, object_pairs_hook=meter.unique_fields)
                                 for row in raw.splitlines()]
    checkpoint = count(local["remoteRequiredBytes"], 1)
    stage = local["stage"]
    require(inspection["format"] == "sabalan-host-backup-retention-prerequisites/v1"
            and inspection["inspected"] is True and inspection["sshStarted"] is False
            and inspection["mutation"] is False and stage in ("transfer", "maintenance"))
    margins = dict(production=headroom(local, "sabalanerp", "plan"),
                   backup=headroom(backup, "sabalanerp-backup", "forecast"))
    require(len(backup["capacity"]) == 1 and backup["requiredBytes"] == checkpoint
            and backup["capacity"][0]["requiredBytes"] == checkpoint)
    archive = count(local["transferArchiveBytes"], 1) if stage == "transfer" else 0
    traffic = dict(rx_bytes=count(archive + checkpoint * count(args.readbacks, 1)
                                  + count(args.retained_read_bytes)),
                   tx_bytes=checkpoint)
    configured = args.quota is not None or args.history is not None
    quota = evaluate_quota(args, traffic) if configured else {"status": "unknown"}
    defer = (quota["status"] == "defer" or (configured and quota["status"] == "unknown")
             or (args.optional and quota["status"] != "ok"))
    return dict(decision="defer" if defer else "within-plan", traffic=traffic, quota=quota,
                headroom_bytes=margins)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--readbacks", type=int, required=True)
    parser.add_argument("--retained-read-bytes", type=int, required=True)
    parser.add_argument("--history", type=Path)
    parser.add_argument("--quota", type=Path)
    parser.add_argument("--optional", action="store_true")
    try:
        report = budget(parser.parse_args())
    except (ValueError, KeyError, TypeError, RecursionError, OSError):
        report = dict(decision="defer", reason="invalid-capacity-or-transfer-plan")
    print(json.dumps(report))
    return 2 if report["decision"] == "defer" else 0


if __name__ == "__main__":
    raise SystemExit(main())
