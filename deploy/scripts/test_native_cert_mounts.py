"""Offline certificate mount provisioning with a real journal and simulated host."""
import json
import unittest
from unittest.mock import patch

import native_cert_mounts as mounts
import test_native_provision as fixture


class MountProvision(unittest.TestCase):
    def setUp(self):
        fixture.Provision.prepare(self)
        self.owner = self.args[:3]

    def test_missing_postgres_verification(self):
        with patch("subprocess.run") as run, self.assertRaises(RuntimeError):
            mounts.provision(*self.owner)
        run.assert_not_called()
        self.assertIn("CONTROLLED_RECOVERY", self.journal.path.read_text())

    def ready(self):
        digest = json.loads(self.journal.path.read_bytes().splitlines()[-1])["sha256"]
        self.journal.record("POSTGRES_PROVISION_STARTED", sha256=digest)
        self.journal.record("POSTGRES_PROVISION_VERIFIED", sha256=digest)
        self.enterContext(patch.object(mounts.install, "_mask_identity", return_value=(1, 2, 3)))
        self.mask = self.enterContext(patch.object(mounts.install, "_masked"))
        self.enterContext(patch.object(mounts.certificates, "preflight"))
        self.enterContext(patch.object(mounts.certificates, "openssl", return_value=b"x"*32))
        self.enterContext(patch.object(mounts.certificates, "directories"))
        self.enterContext(patch.object(mounts, "UNITS", self.root))
        self.run = self.enterContext(patch.object(mounts.install.review, "_read"))

    def reject_replacement(self, step):
        from docker_engine_controller import Supervisor

        host, journal, _ = self.owner
        for pid in (44, 43):
            with self.subTest(pid=pid):
                owner = ((1, 2), (pid, "123.4", "postgres", "5678"), "bootstrap")
                before = journal.path.read_bytes()
                with Supervisor(lambda: owner) as replacement, self.assertRaises(RuntimeError):
                    step(host, journal, replacement)
                self.assertEqual(journal.path.read_bytes(), before)

    def test_replacement_after_provisioning_cannot_mount(self):
        self.linux()
        self.reject_replacement(mounts.provision)
        self.assertEqual(self.starts, [])

    def test_replacement_after_mounting_cannot_install_ingress(self):
        import native_ingress_install as ingress
        self.linux()
        mounts.provision(*self.owner)
        with patch.object(mounts, "verify", side_effect=AssertionError("reached ingress")):
            self.reject_replacement(ingress.install)

    def test_foreign_volume(self):
        self.ready()
        self.run.return_value = json.dumps([{"Name": "foreign"}]).encode()
        with self.assertRaises(RuntimeError):
            mounts.provision(*self.owner)
        self.assertNotIn("CERT_MOUNTS_STARTED", self.journal.path.read_text())
        self.assertIn("CONTROLLED_RECOVERY", self.journal.path.read_text())

    def linux(self):
        import os
        self.ready()
        self.enterContext(patch.object(mounts, "_sync"))
        self.enterContext(patch.object(mounts.postgres, "_sync"))
        self.enterContext(patch.object(mounts.postgres.pg, "owned"))
        self.enterContext(patch.object(os, "O_NOFOLLOW", create=True, new=0))
        self.enterContext(patch.object(os, "fchmod", create=True))
        self.enterContext(patch.object(mounts.certificates, "check_sources"))
        self.enterContext(patch.object(mounts, "_source", side_effect=lambda v: self.root / v))
        self.enterContext(patch.object(mounts, "_same_directory", return_value=True))
        self.enterContext(patch.object(mounts, "_link_target", side_effect=lambda p: p.read_text()))
        self.enterContext(patch.object(os, "symlink", side_effect=lambda src, dst: dst.write_text(str(src))))
        self.enterContext(patch.object(mounts, "_mountinfo", side_effect=lambda: self.table))
        self.table = ["1 0 8:1 / / rw - ext4 /dev/x rw"]
        self.starts = []
        self.loaded = False
        for volume in ("certbot_conf", "certbot_www"):
            (self.root / volume).mkdir()

        def run(binary, *args):
            if binary == "/usr/bin/docker":
                name = args[-1]
                volume = name.removeprefix("sabalanerp_")
                return json.dumps([dict(Name=name, Driver="local", Scope="local", Options=None,
                    CreatedAt="today", Mountpoint=str(self.root / volume),
                    Labels={"com.docker.compose.project":"sabalanerp",
                            "com.docker.compose.volume":volume})]).encode()
            self.assertEqual(binary, "/usr/bin/systemctl")
            if args[0] == "daemon-reload":
                self.loaded = True
            elif args[0] == "start":
                self.starts.extend(args[1:])
                self.table.extend([f"33 1 8:1 /data {dest} ro,nodev,nosuid,noexec - ext4 /dev/x rw"
                                   for dest in ("/etc/letsencrypt", "/var/www/certbot")])
            else:
                self.assertEqual(args[0], "show")
                unit = args[-1]
                state = "active" if unit in self.starts else "inactive"
                load = "loaded" if self.loaded else "not-found"
                fragment = str(self.root / unit) if self.loaded else ""
                return (f"LoadState={load}\nActiveState={state}\nFragmentPath={fragment}\n"
                        "NeedDaemonReload=no\nDropInPaths=\n").encode()
        self.run.side_effect = run

    def test_only_mount_units_started_and_verifiable(self):
        self.linux()
        receipt = mounts.provision(*self.owner)
        self.assertEqual(receipt, mounts.verify())
        self.assertEqual(self.starts, ["etc-letsencrypt.mount", "var-www-certbot.mount"])
        row = json.loads(self.journal.path.read_bytes().splitlines()[-1])
        self.assertEqual(row["phase"], "CERT_MOUNTS_VERIFIED")
        self.assertEqual(row["sha256"], mounts.verify())

    def test_missing_mount_table_blocks_start(self):
        self.linux()
        self.table.clear()
        with self.assertRaises(RuntimeError):
            mounts.provision(*self.owner)
        self.assertEqual(self.starts, [])

    def test_reject_mount_drift_and_missing_link(self):
        self.linux()
        mounts.provision(*self.owner)
        baseline = list(self.table)
        for table in (baseline + ["55 1 8:1 /data /etc/letsencrypt/live ro - ext4 /dev/x rw"],
                      baseline + [baseline[-1]], baseline[:-1],
                      [line.replace("ro,", "rw,") for line in baseline],
                      [line.replace(",nosuid", "") for line in baseline]):
            self.table = table
            with self.assertRaises(RuntimeError):
                mounts.verify()
        self.table = baseline
        with patch.object(mounts, "_same_directory", return_value=False), self.assertRaises(RuntimeError):
            mounts.verify()
        (self.root / "nginx.service.requires/etc-letsencrypt.mount").unlink()
        with self.assertRaises(RuntimeError):
            mounts.verify()

    def test_loss_of_mask_stops_after_intent(self):
        self.linux()
        self.mask.side_effect = [None, None, RuntimeError()]
        with self.assertRaises(RuntimeError):
            mounts.provision(*self.owner)
        self.assertEqual(self.starts, [])
        self.assertIn("CONTROLLED_RECOVERY", self.journal.path.read_text())
        self.assertNotIn("CERT_MOUNTS_VERIFIED", self.journal.path.read_text())

    def test_untrusted_or_expiring_chain(self):
        self.linux()
        mounts.certificates.openssl.side_effect = [b"", ValueError()]
        with self.assertRaises(ValueError):
            mounts.provision(*self.owner)
        self.assertEqual(self.starts, [])
        self.assertIn("CONTROLLED_RECOVERY", self.journal.path.read_text())
