import io
import sys
from unittest.mock import patch
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from pathlib import Path

from traffic_meter import main


class TrafficMeter(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.boot = "01aa1316-f748-48ed-9dea-c33194eb3869"

    def cli(self, *args, exit_code=0):
        with redirect_stdout(io.StringIO()) as output:
            result = main(args, root=self.root)
        self.assertEqual(result, exit_code, output.getvalue())
        return json.loads(output.getvalue())

    def test_snapshot_reads_only_selected_link(self):
        for name, value in {
            "proc/sys/kernel/random/boot_id": self.boot,
            "sys/class/net/ens3/ifindex": 2,
            "sys/class/net/ens3/statistics/rx_bytes": 100,
            "sys/class/net/ens3/statistics/tx_bytes": 200,
        }.items():
            file = self.root / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(str(value) + "\n")
        snapshot = self.cli("snapshot", "--interface", "ens3")
        self.assertEqual(datetime.fromisoformat(snapshot.pop("observed_at")).tzinfo, timezone.utc)
        self.assertEqual(snapshot, dict(boot_id=self.boot, interface="ens3", ifindex=2,
                                        rx_bytes=100, tx_bytes=200))


    def evidence(self):
        now = datetime.now(timezone.utc)
        self.before = dict(boot_id=self.boot, interface="ens3", ifindex=2, rx_bytes=100,
                           tx_bytes=200, observed_at=(now - timedelta(seconds=30)).isoformat())
        self.after = dict(self.before, rx_bytes=140, tx_bytes=280, observed_at=now.isoformat())
        self.provider = dict(observed_at=self.before["observed_at"],
                             period_start=(now - timedelta(days=1)).isoformat(),
                             period_end=(now + timedelta(days=1)).isoformat(),
                             rx_remaining_bytes=120, tx_remaining_bytes=300)

    def compare(self, exit_code=0, plan=None, pace=False):
        args = ["compare", "--max-age-seconds", "60", "--warn-bytes", "80", "--defer-bytes", "20"]
        if pace:
            args[0] = "pace"
        if plan is not None:
            args[0] = "plan"
            args.extend(["--rx-bytes", str(plan[0]), "--tx-bytes", str(plan[1])])
        for name, value in (("baseline", self.before), ("current", self.after),
                            ("provider", self.provider)):
            file = self.root / name
            file.write_text(json.dumps(value))
            args.extend(["--" + name, str(file)])
        return self.cli(*args, exit_code=exit_code)

    def test_plan_warns_before_either_transfer_eats_reserve(self):
        self.evidence()
        self.provider["rx_remaining_bytes"] = 200
        self.assertEqual(self.compare(plan=(79, 139))["status"], "ok")
        for plan in [(80, 0), (0, 140)]:
            self.assertEqual(self.compare(1, plan)["status"], "warn")
        for plan in [(140, 0), (0, 200), (0, 900)]:
            self.assertEqual(self.compare(1, plan)["status"], "defer")
        report = self.compare(1, (140, 900))
        self.assertEqual(report["rx"]["estimated_remaining_bytes"], 160)
        self.assertEqual(report["rx"]["after_plan_bytes"], 20)
        self.assertEqual(report["tx"]["after_plan_bytes"], 0)

    def test_plan_requires_reliable_evidence_and_nonnegative_bounds(self):
        self.evidence()
        for plan in [(-1, 0), (0, -1)]:
            self.assertEqual(self.compare(2, plan)["status"], "unknown")
        self.after["ifindex"] = 3
        self.assertEqual(self.compare(2, (0, 0))["status"], "unknown")

    def test_pace_warns_if_current_rate_consumes_reserve_before_reset(self):
        self.evidence()
        self.provider.update(rx_remaining_bytes=200000, tx_remaining_bytes=220000)
        report = self.compare(1, pace=True)
        self.assertEqual(report["status"], "warn")
        self.assertEqual(report["rx"]["status"], "ok")
        self.assertEqual(report["tx"]["status"], "warn")
        self.assertEqual(report["tx"]["projected_usage_bytes"], 230400)
        self.assertEqual(report["tx"]["estimated_remaining_bytes"], 219920)
        self.assertEqual(self.compare()["status"], "ok")

    def test_pace_keeps_existing_defer_and_rejects_counter_reset(self):
        self.evidence()
        self.after.update(rx_bytes=100, tx_bytes=200)
        self.assertEqual(self.compare(pace=True)["rx"]["projected_usage_bytes"], 0)
        self.provider["rx_remaining_bytes"] = 20
        self.assertEqual(self.compare(1, pace=True)["status"], "defer")
        self.after["tx_bytes"] = 199
        self.assertEqual(self.compare(2, pace=True)["status"], "unknown")

    def test_pace_rounds_partial_bytes_up_before_comparing_with_reserve(self):
        self.evidence()
        end = datetime.fromisoformat(self.after["observed_at"])
        self.provider["period_end"] = (end + timedelta(seconds=31)).isoformat()
        self.after.update(rx_bytes=101, tx_bytes=200)
        self.provider["rx_remaining_bytes"] = 83
        report = self.compare(1, pace=True)
        self.assertEqual(report["rx"]["projected_usage_bytes"], 2)
        self.assertEqual(report["rx"]["status"], "warn")

    @unittest.skipUnless(sys.platform == "linux", "Linux collector")
    def test_collector_preserves_bounded_private_history_and_warns(self):
        self.evidence()
        state = self.root / "private"
        state.mkdir(mode=0o700)
        args = ["sample", "--interface", "ens3", "--state-dir", str(state),
                "--rx-alert-bytes", "40", "--tx-alert-bytes", "81"]
        with patch("traffic_meter.snapshot", side_effect=[self.before, self.after]):
            self.assertEqual(self.cli(*args)["status"], "baseline")
            report = self.cli(*args, exit_code=1)
        self.assertEqual(report["status"], "warn")
        self.assertEqual(report["rx_bytes"], 40)
        self.assertEqual(report["tx_bytes"], 80)
        self.assertNotIn(self.boot, json.dumps(report))
        file = state / "history.json"
        self.assertEqual(file.stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads(file.read_text())["intervals"], [report])
        with patch("traffic_meter.snapshot", return_value=dict(self.after, ifindex=4)):
            self.assertEqual(self.cli(*args, exit_code=2)["status"], "gap")
        self.assertEqual(json.loads(file.read_text())["intervals"][-1]["status"], "gap")

    @unittest.skipUnless(sys.platform == "linux", "Linux collector")
    def test_collector_preserves_corrupt_history_and_refuses_public_dir(self):
        self.evidence()
        state = self.root / "private"
        state.mkdir(mode=0o700)
        args = ["sample", "--interface", "ens3", "--state-dir", str(state),
                "--rx-alert-bytes", "41", "--tx-alert-bytes", "80"]
        with patch("traffic_meter.snapshot", return_value=self.before):
            state.chmod(0o755)
            self.cli(*args, exit_code=2)
            self.assertFalse((state / "history.json").exists())
            state.chmod(0o700)
            file = state / "history.json"
            file.write_text("broken")
            self.cli(*args, exit_code=2)
            self.assertEqual(file.read_text(), "broken")

    @unittest.skipUnless(sys.platform == "linux", "Linux collector")
    def test_history_rolls_over_and_busy_collector_does_not_overwrite(self):
        import fcntl
        import os

        self.evidence()
        state = self.root / "private"
        state.mkdir(mode=0o700)
        args = ["sample", "--interface", "ens3", "--state-dir", str(state),
                "--rx-alert-bytes", "41", "--tx-alert-bytes", "80"]
        with patch("traffic_meter.snapshot", side_effect=[self.before, self.after]):
            self.cli(*args)
            file = state / "history.json"
            initial = file.read_bytes()
            fd = os.open(state, os.O_DIRECTORY)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX)
                self.cli(*args, exit_code=2)
                self.assertEqual(file.read_bytes(), initial)
            finally:
                os.close(fd)
            start = datetime.fromisoformat(self.before["observed_at"])
            history = json.loads(initial)
            history["intervals"] = [
                dict(status="measured", rx_bytes=1, tx_bytes=2,
                     start=(start - timedelta(minutes=i+1)).isoformat(),
                     end=(start - timedelta(minutes=i)).isoformat())
                for i in range(287, -1, -1)]
            file.write_text(json.dumps(history))
            report = self.cli(*args, exit_code=1)
            rows = json.loads(file.read_text())["intervals"]
            self.assertEqual(len(rows), 288)
            self.assertEqual(rows[0], history["intervals"][1])
            self.assertEqual(rows[-1], report)
            self.assertEqual(report["status"], "warn")

    def quota_inputs(self):
        self.evidence()
        self.state = self.root / "private"
        self.state.mkdir(mode=0o700)
        self.quota = self.root / "quota.json"
        self.args = ["sample", "--interface", "ens3", "--state-dir", str(self.state),
                     "--rx-alert-bytes", "500", "--tx-alert-bytes", "500",
                     "--quota", str(self.quota)]
        self.policy = dict(baseline=self.before, provider=self.provider, max_age_seconds=60,
                           warn_bytes=80, defer_bytes=20)
        self.quota.write_text(json.dumps(self.policy))

    @unittest.skipUnless(sys.platform == "linux", "Linux collector")
    def test_automatic_quota_warning_survives_quiet_interval(self):
        self.quota_inputs()
        with patch("traffic_meter.snapshot", return_value=self.after):
            result = self.cli(*self.args, exit_code=1)
            self.assertEqual(result["status"], "baseline")
            self.assertEqual(result["quota"]["status"], "warn")
            self.assertEqual(result["quota"]["tx"]["status"], "warn")
            self.assertNotIn(self.boot, json.dumps(result))
            self.provider["rx_remaining_bytes"] = 60
            self.quota.write_text(json.dumps(self.policy))
            (self.state / "history.json").unlink()
            self.assertEqual(self.cli(*self.args, exit_code=1)["quota"]["status"], "defer")

    @unittest.skipUnless(sys.platform == "linux", "Linux collector")
    def test_missing_or_invalid_quota_still_collects_usage(self):
        self.quota_inputs()
        self.quota.unlink()
        with patch("traffic_meter.snapshot", side_effect=[self.before, self.after]):
            self.assertEqual(self.cli(*self.args, exit_code=2)["quota"]["status"], "unknown")
            self.policy["max_age_seconds"] = True
            self.quota.write_text(json.dumps(self.policy))
            result = self.cli(*self.args, exit_code=2)
            self.assertEqual(result["quota"]["status"], "unknown")
            self.assertEqual(result["rx_bytes"], 40)
            self.assertEqual(json.loads((self.state / "history.json").read_text())["intervals"], [result])

    @unittest.skipUnless(sys.platform == "linux", "Linux collector")
    def test_observed_reset_invalidates_old_quota_even_after_counters_catch_up(self):
        self.quota_inputs()
        start = datetime.fromisoformat(self.before["observed_at"])
        first = dict(self.after, observed_at=(start + timedelta(seconds=5)).isoformat())
        reset = dict(self.before, observed_at=(start + timedelta(seconds=10)).isoformat())
        with patch("traffic_meter.snapshot", side_effect=[first, reset, self.after]):
            self.cli(*self.args, exit_code=1)
            self.assertEqual(self.cli(*self.args, exit_code=2)["status"], "gap")
            self.assertEqual(self.cli(*self.args, exit_code=2)["quota"]["status"], "unknown")

    @unittest.skipUnless(sys.platform == "linux", "Linux collector")
    def test_fresh_quota_can_recover_after_stale_evidence_with_environment_path(self):
        self.quota_inputs()
        start = datetime.fromisoformat(self.before["observed_at"])
        first = dict(self.after, observed_at=(start + timedelta(seconds=10)).isoformat())
        self.policy["max_age_seconds"] = 5
        self.quota.write_text(json.dumps(self.policy))
        with patch.dict("os.environ", SABALAN_TRAFFIC_QUOTA=str(self.quota)), patch(
                "traffic_meter.snapshot", side_effect=[first, self.after]):
            self.assertEqual(self.cli(*self.args[:-2], exit_code=2)["quota"]["status"], "unknown")
            self.policy.update(baseline=first, max_age_seconds=60)
            self.provider["observed_at"] = first["observed_at"]
            self.quota.write_text(json.dumps(self.policy))
            report = self.cli(*self.args[:-2])
            self.assertEqual(report["quota"]["status"], "ok")
            self.assertEqual(report["status"], "measured")

    def test_stricter_direction_controls_advice(self):
        self.evidence()
        result = self.compare()
        self.assertEqual(result["rx"], dict(delta_bytes=40, estimated_remaining_bytes=80, status="warn"))
        self.assertEqual(result["tx"], dict(delta_bytes=80, estimated_remaining_bytes=220, status="ok"))
        self.assertEqual(result["status"], "warn")
        self.provider["tx_remaining_bytes"] = 100
        self.assertEqual(self.compare(1)["status"], "defer")


    def test_unknown_when_identity_chronology_or_counts_are_unreliable(self):
        now = datetime.now(timezone.utc)
        old = (now - timedelta(seconds=90)).isoformat()
        future = (now + timedelta(seconds=90)).isoformat()
        for source, key, value in [
            ("after", "boot_id", "01aa1316-f748-48ed-9dea-c33194eb3868"),
            ("provider", "period_start", (now - timedelta(seconds=15)).isoformat()),
            ("provider", "period_end", now.isoformat()), ("provider", "period_end", None),
            ("after", "ifindex", 5), ("after", "interface", "ens4"),
            ("after", "rx_bytes", 99), ("after", "tx_bytes", 199),
            ("before", "rx_bytes", -1), ("provider", "tx_remaining_bytes", None),
            ("provider", "rx_remaining_bytes", True), ("before", "observed_at", old),
            ("after", "observed_at", future), ("provider", "observed_at", old),
            ("provider", "observed_at", (now - timedelta(seconds=40)).isoformat()),
            ("after", "observed_at", "2026-12-19T13:02:00"),
        ]:
            with self.subTest(source=source, key=key, value=value):
                self.evidence()
                getattr(self, source)[key] = value
                self.assertEqual(self.compare(2)["status"], "unknown")

    def test_invalid_or_missing_interface_is_unknown(self):
        for interface in ("lo", "../ens3", "missing"):
            self.assertEqual(self.cli("snapshot", "--interface", interface, exit_code=2)["status"],
                             "unknown")


    def test_duplicate_provider_readings_are_ambiguous(self):
        self.evidence()
        self.compare()
        file = self.root / "provider"
        file.write_text('{"rx_remaining_bytes":0,' + file.read_text()[1:])
        report = self.cli("compare", "--baseline", str(self.root / "baseline"),
                          "--current", str(self.root / "current"), "--provider", str(file),
                          "--max-age-seconds", "60", "--warn-bytes", "80",
                          "--defer-bytes", "20", exit_code=2)
        self.assertEqual(report["status"], "unknown")


if __name__ == "__main__":
    unittest.main()
