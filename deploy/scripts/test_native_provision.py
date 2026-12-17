"""Offline host provisioning. Exercise the protected entry point without Linux mutations."""
import unittest
from unittest.mock import patch

import native_provision as provisioner


class Provision(unittest.TestCase):
    def test_refuse_without_live_owner(self):
        with patch("subprocess.run") as run, self.assertRaises(RuntimeError):
            provisioner.provision(None, None, None, {}, None, b"secret")
        run.assert_not_called()

    def prepare(self, system="5678"):
        import hashlib
        import json
        from pathlib import Path
        import tempfile
        from types import SimpleNamespace
        from docker_engine_controller import Journal, HostOwner, Supervisor
        import native_host_install as install
        import native_postgres as pg

        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        host = HostOwner(root)
        host.path = root / "deployment.lock"
        host.fd = 9
        journal = self.enterContext(Journal(root, "bootstrap"))
        supervisor = self.enterContext(Supervisor(lambda: ((1, 2), (43, "123.4", "postgres", "5678"), "bootstrap")))
        self.enterContext(patch.object(host, "check", return_value=(1, 2)))
        self.enterContext(patch.object(install.review, "_lock", return_value=(1, 2)))
        self.enterContext(patch.object(install, "STATE", root))
        self.enterContext(patch.object(install, "_trusted", side_effect=lambda p: SimpleNamespace(
            st_size=p.stat().st_size, st_mode=0o600, st_dev=p.stat().st_dev, st_ino=p.stat().st_ino)))
        for phase in ("both-storage-hosts", "signed-host-package-chain", "host-package-review"):
            journal.record(phase, sha256="1"*64)
        journal.record("HOST_INSTALL_INTENT")
        journal.record("HOST_PACKAGE_STARTED", sha256="1"*64)
        journal.record("HOST_PACKAGE_PID", pid=42)
        journal.record("HOST_PACKAGE_EXIT", status=0)
        journal.record("HOST_PACKAGES_VERIFIED", sha256="1"*64)
        image = root / "runtime.raw"
        image.write_bytes(b"fixture")
        digest = hashlib.sha256(image.read_bytes()).hexdigest()
        self.enterContext(patch.object(pg, "IMAGE_SHA", digest))
        pin = dict(auth="scram", database="qa", operator="postgres", systemIdentifier=system,
                   databaseOid="16384", imageSha256=digest)
        journal.record("POSTGRES_PROVISION_INTENT",
                       sha256=hashlib.sha256(json.dumps(pin, sort_keys=True).encode()).hexdigest())
        self.args = (host, journal, supervisor, pin, image, b"secret:abc\\xyz")
        self.root, self.journal = root, journal

    def test_pin_must_match_live_holder_before_install(self):
        self.prepare(system="1234")
        self.linux()
        with self.assertRaises(RuntimeError):
            provisioner.provision(*self.args)
        self.run.assert_not_called()
        self.assertIn("CONTROLLED_RECOVERY", self.journal.path.read_text())

    def test_password_line_injection_stops_in_recovery(self):
        self.prepare()
        with patch("subprocess.run") as run, self.assertRaises(RuntimeError):
            provisioner.provision(*self.args[:-1], b"secret\n*:*:*:*:bad")
        run.assert_not_called()
        self.assertIn("CONTROLLED_RECOVERY", self.journal.path.read_text())
        self.assertNotIn("secret", self.journal.path.read_text())

    def linux(self):
        import os
        from pathlib import Path
        from types import SimpleNamespace
        from unittest.mock import Mock
        import native_postgres as pg

        root = self.root
        base = root / "etc"
        self.units = root / "units"
        self.units.mkdir()
        self.enterContext(patch.multiple(pg, BASE=base, CONFIG=base/"config", IMAGE=base/"runtime.raw",
                                         DATA=root/"db"/"data"))
        self.enterContext(patch.object(provisioner, "UNITS", self.units))
        self.enterContext(patch.object(provisioner, "_parents"))
        self.enterContext(patch.object(provisioner, "_sync"))
        self.enterContext(patch.object(pg, "owned"))
        self.enterContext(patch.object(os, "fchmod", create=True))
        self.enterContext(patch.object(os, "geteuid", create=True, return_value=0))
        self.enterContext(patch.object(os, "getegid", create=True, return_value=0))
        self.enterContext(patch.object(os, "O_NOFOLLOW", create=True, new=0))
        self.preflight = self.enterContext(patch.object(pg, "preflight"))
        def configure(configure=False, before_capture=False):
            self.assertTrue(before_capture)
            if configure:
                pg.CONFIG.mkdir()
            return self.args[3], 998, 997
        self.preflight.side_effect = configure
        self.groups = {}
        grp, pwd = Mock(), Mock()
        def lookup(name):
            return self.groups[name]
        grp.getgrnam.side_effect = lookup
        grp.getgrall.side_effect = lambda: list(self.groups.values())
        pwd.getpwnam.side_effect = KeyError
        pwd.getpwall.return_value = []
        self.enterContext(patch.dict("sys.modules", grp=grp, pwd=pwd))

        def command(argv, **kwargs):
            output = b""
            if "show" in argv:
                name = argv[2]
                loaded = (self.units/name).exists()
                state = ("disabled" if name == pg.UNIT else "static") if loaded else ""
                output = ("ActiveState=inactive\nSubState=dead\nMainPID=0\n"
                          f"LoadState={'loaded' if loaded else 'not-found'}\nUnitFileState={state}\n").encode()
            elif argv[0].endswith("groupadd"):
                name = argv[-1]
                self.groups[name] = SimpleNamespace(gr_gid=998-len(self.groups), gr_mem=[], gr_name=name)
            else:
                self.assertTrue("daemon-reload" in argv or argv[0].endswith("useradd"))
            return SimpleNamespace(stdout=output, stderr=b"", returncode=0)
        self.run = self.enterContext(patch("subprocess.run", side_effect=command))

    def test_fresh_only_disabled_with_two_escaped_credentials(self):
        import native_postgres as pg
        self.prepare()
        self.linux()
        provisioner.provision(*self.args)
        self.assertIn("POSTGRES_PROVISION_VERIFIED", self.journal.path.read_text())
        self.assertNotIn("secret", self.journal.path.read_text() + repr(self.run.call_args_list))
        self.assertFalse(pg.DATA.exists())
        self.assertEqual(pg.IMAGE.read_bytes(), b"fixture")
        self.assertEqual(set(p.name for p in self.units.iterdir()), set(pg.UNIT_DIGESTS))
        self.assertEqual((pg.BASE/"pgpass").read_bytes(),
                         b"/run/sabalan-postgres:5432:postgres:postgres:secret\\:abc\\\\xyz\n"
                         b"/run/sabalan-postgres:5432:qa:postgres:secret\\:abc\\\\xyz\n")
        self.preflight.assert_called_with(before_capture=True)

    def test_existing_client_group_blocks_all_commands(self):
        import native_postgres as pg
        self.prepare()
        self.linux()
        self.groups[pg.CLIENTS] = object()
        with self.assertRaises(RuntimeError):
            provisioner.provision(*self.args)
        self.run.assert_not_called()

    def test_lost_owner_stops_further_mutation(self):
        self.prepare()
        self.linux()
        host = self.args[0]
        host.check.side_effect = [(1, 2)] * 3 + [(1, 99)]
        with self.assertRaises(RuntimeError):
            provisioner.provision(*self.args)
        self.assertEqual(len(self.groups), 1)
        self.assertIn("CONTROLLED_RECOVERY", self.journal.path.read_text())

    def test_reject_credential_drift_before_verification(self):
        import native_postgres as pg
        self.prepare()
        self.linux()
        configure = self.preflight.side_effect
        def drift(**kwargs):
            result = configure(**kwargs)
            (pg.BASE / "pgpass").write_bytes(b"changed")
            return result
        self.preflight.side_effect = drift
        with self.assertRaises(RuntimeError):
            provisioner.provision(*self.args)
        self.assertNotIn("POSTGRES_PROVISION_VERIFIED", self.journal.path.read_text())
