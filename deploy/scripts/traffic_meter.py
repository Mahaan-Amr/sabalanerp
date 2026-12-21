"""Read Linux host counters or compare local evidence. See docs/operations/traffic-meter.md."""

import argparse
import json
import os
import tempfile
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID


def validate_interface(interface):
    if (not isinstance(interface, str) or interface == "lo"
            or not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,14}", interface)):
        raise ValueError("invalid interface")


def validate_snapshot(data):
    validate_interface(data["interface"])
    boot = data["boot_id"]
    if not isinstance(boot, str) or not UUID(boot).int:
        raise ValueError("invalid boot ID")
    if type(data["ifindex"]) is not int or data["ifindex"] <= 0:
        raise ValueError("invalid interface index")
    for key in ("rx_bytes", "tx_bytes"):
        if type(data[key]) is not int or not 0 <= data[key] < 2**64:
            raise ValueError("invalid counter")


def snapshot(root, interface):
    validate_interface(interface)
    link = root / "sys/class/net" / interface
    data = dict(
        observed_at=datetime.now(timezone.utc).isoformat(),
        interface=interface,
        boot_id=(root / "proc/sys/kernel/random/boot_id").read_text().strip(),
        ifindex=int((link / "ifindex").read_text()),
        rx_bytes=int((link / "statistics/rx_bytes").read_text()),
        tx_bytes=int((link / "statistics/tx_bytes").read_text()),
    )
    validate_snapshot(data)
    if data["ifindex"] != int((link / "ifindex").read_text()):
        raise ValueError("link replaced during capture")
    return data


def unique_fields(pairs):
    data = dict(pairs)
    if len(data) != len(pairs):
        raise ValueError("duplicate fields")
    return data


def timestamp(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def compare(args):
    baseline, current, provider = [
        json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_fields)
        for path in (args.baseline, args.current, args.provider)
    ]
    return evaluate(args, baseline, current, provider)


def evaluate(args, baseline, current, provider):
    if (any(type(n) is not int for n in (args.max_age_seconds, args.defer_bytes, args.warn_bytes))
            or args.max_age_seconds <= 0 or not 0 <= args.defer_bytes < args.warn_bytes):
        raise ValueError("invalid limits")
    for data in (baseline, current):
        validate_snapshot(data)
    for key in ("interface", "ifindex", "boot_id"):
        if baseline[key] != current[key]:
            raise ValueError("identity changed")
    start, reading, end = [
        timestamp(data["observed_at"])
        for data in (baseline, provider, current)
    ]
    now = datetime.now(timezone.utc)
    period_start = timestamp(provider["period_start"])
    period_end = timestamp(provider["period_end"])
    if not (period_start <= start <= reading <= end <= now < period_end and start < end
            and (now - start).total_seconds() <= args.max_age_seconds):
        raise ValueError("stale or unordered evidence")
    report = {}
    statuses = ("ok", "warn", "defer")
    severity = 0
    for direction in ("rx", "tx"):
        key = direction + "_bytes"
        delta = current[key] - baseline[key]
        balance = provider[direction + "_remaining_bytes"]
        if delta < 0 or type(balance) is not int or not 0 <= balance < 2**64:
            raise ValueError("counter reset or invalid provider balance")
        remaining = max(0, balance - delta)
        projected = remaining
        if args.command == "plan":
            bound = getattr(args, key)
            if bound < 0:
                raise ValueError("invalid transfer bound")
            projected = max(0, remaining - bound)
        level = 2 if projected <= args.defer_bytes else 1 if projected <= args.warn_bytes else 0
        if args.command == "pace":
            # Use integer microseconds to round up even with 64-bit counters.
            tick = timedelta(microseconds=1)
            elapsed = (end - start) // tick
            horizon = (period_end - end) // tick
            usage = (delta * horizon + elapsed - 1) // elapsed
            if remaining - usage <= args.warn_bytes:
                level = max(level, 1)
        severity = max(severity, level)
        report[direction] = dict(delta_bytes=delta, estimated_remaining_bytes=remaining,
                                 status=statuses[level])
        if args.command == "plan":
            report[direction]["after_plan_bytes"] = projected
        if args.command == "pace":
            report[direction]["projected_usage_bytes"] = usage
    return dict(report, status=statuses[severity])


def interval(previous, current, rx_limit, tx_limit):
    validate_snapshot(previous)
    elapsed = (timestamp(current["observed_at"]) - timestamp(previous["observed_at"])).total_seconds()
    rx = current["rx_bytes"] - previous["rx_bytes"]
    tx = current["tx_bytes"] - previous["tx_bytes"]
    times = dict(start=previous["observed_at"], end=current["observed_at"])
    if (elapsed <= 0 or min(rx, tx) < 0
            or any(previous[k] != current[k] for k in ("boot_id", "ifindex", "interface"))):
        return dict(times, status="gap")
    status = "warn" if rx >= rx_limit or tx >= tx_limit else "measured"
    return dict(times, status=status, rx_bytes=rx, tx_bytes=tx)


def mapped_provider(policy):
    directions = policy["directions"]
    if directions not in ({"download": "rx", "upload": "tx"}, {"download": "tx", "upload": "rx"}):
        raise ValueError("unconfirmed billing directions")
    source = policy["provider"]
    if set(source) != {"period_start", "period_end", "observed_at",
                       "download_remaining_bytes", "upload_remaining_bytes"}:
        raise ValueError("ambiguous billing evidence")
    provider = {key: source[key] for key in ("period_start", "period_end", "observed_at")}
    for label, direction in directions.items():
        provider[direction + "_remaining_bytes"] = source[label + "_remaining_bytes"]
    return provider


def quota_status(path, current, last_gap):
    try:
        if path.is_symlink() or not path.is_file() or path.stat().st_size > 16384:
            raise ValueError("invalid quota evidence")
        policy = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_fields)
        baseline = policy["baseline"]
        if last_gap is not None and timestamp(baseline["observed_at"]) <= timestamp(last_gap):
            raise ValueError("new baseline needed after observed gap")
        limits = argparse.Namespace(command="pace", max_age_seconds=policy["max_age_seconds"],
                                    warn_bytes=policy["warn_bytes"], defer_bytes=policy["defer_bytes"])
        provider = mapped_provider(policy) if "directions" in policy else policy["provider"]
        return evaluate(limits, baseline, current, provider)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError, RecursionError):
        # Keep collecting interval evidence even when billing data is unavailable.
        return {"status": "unknown"}


def sample(args, root):
    import fcntl

    directory = args.state_dir
    meta = directory.lstat()
    if (directory.is_symlink() or not directory.is_dir() or meta.st_uid != os.geteuid()
            or meta.st_mode & 0o077 or min(args.rx_alert_bytes, args.tx_alert_bytes) <= 0):
        raise ValueError("private collector directory and positive thresholds required")
    fd = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        path = directory / "history.json"
        current = snapshot(root, args.interface)
        records = []
        last_gap = None
        report = dict(status="baseline")
        if path.is_symlink():
            raise ValueError("invalid collector state")
        if path.exists():
            if not path.is_file() or path.stat().st_size > 1048576:
                raise ValueError("invalid history")
            state = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_fields)
            records = state["intervals"]
            if not isinstance(records, list) or len(records) > 288:
                raise ValueError("invalid intervals")
            report = interval(state["last"], current, args.rx_alert_bytes, args.tx_alert_bytes)
            last_gap = state.get("last_gap")
            if report["status"] == "gap":
                candidates = [report["start"], report["end"]]
                if last_gap is not None:
                    candidates.append(last_gap)
                last_gap = max(candidates, key=timestamp)
            records.append(report)
        if args.quota is not None:
            report["quota"] = quota_status(args.quota, current, last_gap)
        with tempfile.NamedTemporaryFile(dir=directory, delete=False) as tmp:
            try:
                tmp.write(json.dumps(dict(last=current, last_gap=last_gap, intervals=records[-288:])).encode())
                tmp.flush()
                os.fsync(tmp.fileno())
                os.replace(tmp.name, path)
                os.fsync(fd)
            finally:
                Path(tmp.name).unlink(missing_ok=True)
        return report
    finally:
        os.close(fd)


def main(argv=None, *, root=Path("/")):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("snapshot").add_argument("--interface", required=True)
    collector = commands.add_parser("sample")
    collector.add_argument("--interface", required=True)
    collector.add_argument("--quota", type=Path, default=os.getenv("SABALAN_TRAFFIC_QUOTA"))
    collector.add_argument("--state-dir", required=True, type=Path)
    for direction in ("rx", "tx"):
        collector.add_argument(f"--{direction}-alert-bytes", required=True, type=int)
    for name in ("compare", "plan", "pace"):
        offline = commands.add_parser(name)
        for option in ("baseline", "current", "provider"):
            offline.add_argument("--" + option, type=Path, required=True)
        for option in ("max-age-seconds", "warn-bytes", "defer-bytes"):
            offline.add_argument("--" + option, type=int, required=True)
        if name == "plan":
            for option in ("rx-bytes", "tx-bytes"):
                offline.add_argument("--" + option, type=int, required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == "sample":
            report = sample(args, root)
        else:
            report = snapshot(root, args.interface) if args.command == "snapshot" else compare(args)
    except (ImportError, OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError, RecursionError):
        print(json.dumps(dict(status="unknown", reason="missing, invalid, stale or inconsistent evidence or limits")))
        return 2
    print(json.dumps(report))
    quota = report.get("quota", {}).get("status")
    if report.get("status") == "gap" or quota == "unknown":
        return 2
    if quota in ("warn", "defer"):
        return 1
    if args.command in ("plan", "pace", "sample") and report["status"] == "warn":
        return 1
    return 1 if report.get("status") == "defer" else 0


if __name__ == "__main__":
    raise SystemExit(main())
