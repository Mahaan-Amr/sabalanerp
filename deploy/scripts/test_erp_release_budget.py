import json
import subprocess
import sys
import unittest
from pathlib import Path


class ReleaseBudget(unittest.TestCase):
    def setUp(self):
        self.inspection = dict(format="sabalan-host-backup-retention-prerequisites/v1",
                               inspected=True, sshStarted=False, mutation=False)
        common = dict(ok=True, sufficient=True, requiredBytes=100, availableBytes=200,
                      capacity=[dict(requiredBytes=100, availableBytes=200, shortfallBytes=0)])
        self.local = dict(common, project="sabalanerp", stage="transfer", mode="plan",
                          remoteRequiredBytes=100, transferArchiveBytes=50)
        self.backup = dict(common, project="sabalanerp-backup", mode="forecast")

    def cli(self, *args, status=0):
        result = subprocess.run([sys.executable, "-IB", str(Path(__file__).with_name("erp_release_budget.py")),
                                 "--readbacks", "2", "--retained-read-bytes", "300", *args],
                                input="".join(json.dumps(row) + "\n" for row in
                                              (self.inspection, self.local, self.backup)),
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, status, result.stderr + result.stdout)
        return json.loads(result.stdout)

    def test_release_charges_staging_upload_and_every_full_readback(self):
        report = self.cli()
        self.assertEqual(report["traffic"], dict(rx_bytes=550, tx_bytes=100))
        self.assertEqual(report["quota"], {"status": "unknown"})
        self.assertEqual(self.cli("--optional", status=2)["decision"], "defer")

    def test_forecast_missing_backup_or_hidden_mount_shortfall_cannot_admit_work(self):
        self.local["mode"] = "forecast"
        self.cli(status=2)
        self.local["mode"] = "plan"
        self.backup["requiredBytes"] = 90
        self.cli(status=2)
        self.backup["requiredBytes"] = 100
        self.local["capacity"].append(dict(requiredBytes=155, availableBytes=154, shortfallBytes=1))
        self.cli(status=2)

    def test_explicit_download_mapping_and_recent_meter_gap(self):
        from datetime import datetime, timedelta, timezone
        from tempfile import TemporaryDirectory
        now = datetime.now(timezone.utc)
        def at(seconds):
            return (now + timedelta(seconds=seconds)).isoformat()

        baseline = dict(interface="eth0", ifindex=2, boot_id="12345678-1234-1234-abcd-123456789abc",
                        rx_bytes=10, tx_bytes=10, observed_at=at(-120))
        policy = dict(baseline=baseline, max_age_seconds=300, warn_bytes=100, defer_bytes=50,
                      directions=dict(download="tx", upload="rx"),
                      provider=dict(observed_at=at(-60), period_start=at(-3600), period_end=at(600),
                                    download_remaining_bytes=200, upload_remaining_bytes=800))
        history = dict(last=dict(baseline, observed_at=at(-1), tx_bytes=11))
        with TemporaryDirectory() as directory:
            quota, meter = Path(directory)/"quota", Path(directory)/"history"
            args = ["--quota", str(quota), "--history", str(meter)]
            quota.write_text(json.dumps(policy))
            meter.write_text(json.dumps(history))
            report = self.cli(*args)
            self.assertEqual(report["quota"]["tx"]["after_plan_bytes"], 99)
            self.assertEqual(report["quota"]["status"], "warn")
            self.cli(*args, "--optional", status=2)
            policy["directions"] = dict(download="rx", upload="tx")
            quota.write_text(json.dumps(policy))
            self.assertEqual(self.cli(*args, status=2)["quota"]["status"], "defer")
            meter.write_text(json.dumps(dict(history, last_gap=at(-20))))
            self.assertEqual(self.cli(*args, status=2)["quota"]["status"], "unknown")
