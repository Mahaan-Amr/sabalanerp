import os
import copy
import unittest

from host_postgres import preflight


SOURCE = dict(version="150016", system="7382259864312345678", encoding="UTF8",
              locale=["en_US.utf8", "en_US.utf8", "c", None, None],
              databases=["postgres", "sabalan", "template0", "template1"],
              checksums="off", wal="replica", preload="", unsupported=0,
              database="sabalan", operator="admin", roles="1"*64,
              ownership="2"*64, extensions=[["plpgsql", "1.0", "pg_catalog"], ["btree_gist", "1.7", "public"], ["pgcrypto", "1.3", "public"]])


DRILL = dict(SOURCE, database="qa_host_drill", system="7719825179660621017",
             databases=["postgres", "qa_host_drill", "template0", "template1"])


class PhysicalHandoff(unittest.TestCase):
    def test_only_the_synthetic_cluster_can_request_private_replication(self):
        from host_postgres import unit_command
        def launch(source):
            return unit_command(source, "/secure/runtime.raw", "/secure/private/data",
                                975, 978, handoff=True)
        for other in (SOURCE, dict(DRILL, system="7719825179660621018"),
                      dict(SOURCE, system=DRILL["system"])):
            with self.assertRaises(ValueError):
                launch(other)
        command = launch(DRILL)
        self.assertIn("--property=BindPaths=/secure/private/restored:/mnt",
                      command)
        self.assertIn("--property=RestrictAddressFamilies=AF_UNIX", command)
        self.assertIn("--property=PrivateNetwork=yes", command)


    def test_unit_checks_source_before_copy_and_both_locks_after_readback(self):
        from host_postgres import unit_command
        script = unit_command(DRILL, "/secure/runtime.raw", "/secure/private/data",
                              975, 978, handoff=True)[-1]
        phases = ["hold /tmp/check 55431", "readback /tmp/check 55431",
                  "pg_basebackup ", "pg_verifybackup ", "start_copy",
                  "hold /tmp/second 55432", "readback /tmp/second 55432",
                  "confirm /tmp/second 55432", "confirm /tmp/check 55431"]
        cursor = 0
        for phase in phases:
            cursor = script.index(phase, cursor) + len(phase)
        for gate in ["pg_try_advisory_lock(741936425::bigint)", "-d postgres",
                     "backend_start", "l.database", "l.granted", "16384", "public.rehearsal",
                     "--wal-method=stream", "--manifest-checksums=SHA256"]:
            self.assertIn(gate, script)


    def test_cleanup_needs_both_inventories_and_both_stopped_clusters(self):
        import json
        import tempfile
        from pathlib import Path
        from host_postgres import verify_handoff
        record = json.dumps(DRILL).encode() + b"\n"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in ("data", "restored"):
                (root / name).mkdir()
            verify_handoff(DRILL, record * 2, root)
            changed = json.dumps(dict(DRILL, roles="0"*64)).encode() + b"\n"
            for bad in (record, changed + record, record + changed, record * 3):
                with self.assertRaises(ValueError):
                    verify_handoff(DRILL, bad, root)
            for name in ("data", "restored"):
                pid = root / name / "postmaster.pid"
                pid.touch()
                with self.assertRaises(ValueError):
                    verify_handoff(DRILL, record * 2, root)
                pid.unlink()


class Rehearsal(unittest.TestCase):
    @unittest.skipUnless(getattr(os, "getuid", lambda: -1)() == 0, "root filesystem")
    def test_cleanup_requires_success_and_independent_shutdown(self):
        import hashlib
        import io
        import json
        import tarfile
        import tempfile
        from pathlib import Path
        from types import SimpleNamespace
        from unittest.mock import patch
        from host_postgres import rehearse

        self.addCleanup(os.umask, os.umask(0o077))
        with tempfile.TemporaryDirectory(dir="/root") as tmp:
            root = Path(tmp)
            source = root / "source.json"
            source.write_text(json.dumps(SOURCE))
            image = root / "runtime.raw"
            image.write_bytes(b"fixture")
            archive = root / "cold.tar"
            with tarfile.open(archive, "w") as tar:
                for name in ("PG_VERSION", "global/pg_control"):
                    entry = tarfile.TarInfo(name)
                    entry.size = 3
                    tar.addfile(entry, io.BytesIO(b"15\n"))
            args = SimpleNamespace(source=source, image_sha256=hashlib.sha256(image.read_bytes()).hexdigest(),
                                   archive_sha256=hashlib.sha256(archive.read_bytes()).hexdigest())
            with patch("host_postgres.drill_account", return_value=(975, 978)), patch("os.chown"), \
                    patch("subprocess.run", side_effect=KeyboardInterrupt):
                with self.assertRaises(KeyboardInterrupt):
                    rehearse(args)
            def copies():
                return set(root.glob("pg-check-*/data/global/pg_control"))

            self.assertEqual(len(copies()), 1)
            success = SimpleNamespace(returncode=0, stdout=json.dumps(SOURCE))
            units = set()
            for code, state, clean in [(0, b"active", False), (1, b"inactive", False),
                                       (0, b"inactive", True)]:
                before = copies()
                status = SimpleNamespace(returncode=code, stdout=state + b"\n")
                with patch("host_postgres.drill_account", return_value=(975, 978)), patch("os.chown"), \
                        patch("subprocess.run", side_effect=[success, status]) as run:
                    if clean:
                        rehearse(args)
                        self.assertEqual(copies(), before)
                    else:
                        with self.assertRaises(ValueError):
                            rehearse(args)
                        self.assertEqual(len(copies() - before), 1)
                launch, check = [call.args[0] for call in run.call_args_list]
                unit, = [arg.split("=")[1] for arg in launch if arg.startswith("--unit=")]
                self.assertNotIn(unit, units)
                units.add(unit)
                self.assertEqual(check, ["/usr/bin/systemctl", "show", "--property=ActiveState", "--value", unit])

    def test_only_known_alpine_catalog_is_supported(self):
        preflight(SOURCE)
        for key, value in dict(version="160001", system="", unsupported=1,
                               locale=["en_US.utf8", "en_US.utf8", "c", "2.39", "2.39"],
                               roles=None, extensions=SOURCE["extensions"][:1], database="postgres").items():
            with self.subTest(key=key), self.assertRaises(ValueError):
                preflight({**SOURCE, key: value})

    def test_extension_version_and_schema_are_pinned(self):
        for i, row in enumerate(SOURCE["extensions"]):
            for field in (1, 2):
                changed = copy.deepcopy(SOURCE)
                changed["extensions"][i][field] = "unknown"
                with self.subTest(extension=row[0], field=field), self.assertRaises(ValueError):
                    preflight(changed)

    def test_restored_server_must_match_source_identity_and_grants(self):
        from host_postgres import verify_restore
        verify_restore(SOURCE, copy.deepcopy(SOURCE))
        for key, value in dict(system="7382259864312345679", roles="a"*64, ownership="b"*64,
                               extensions=SOURCE["extensions"]+[["citext","1.6","public"]]).items():
            with self.subTest(key=key), self.assertRaises(ValueError):
                verify_restore(SOURCE, {**SOURCE, key: value})

    def test_operator_can_validate_inventory_without_printing_secrets(self):
        import json
        import subprocess
        import sys
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "inventory"
            for value, expected in [(SOURCE, 0), ({**SOURCE, "wal": "minimal"}, 1)]:
                path.write_text(json.dumps(value))
                result = subprocess.run([sys.executable, Path(__file__).with_name("host_postgres.py"),
                                         "preflight", path], capture_output=True)
                self.assertEqual(expected, result.returncode)
                self.assertNotIn(SOURCE["roles"].encode(), result.stdout + result.stderr)

    def test_only_a_clean_archive_can_populate_new_data(self):
        import io
        import tarfile
        import tempfile
        from pathlib import Path
        from host_postgres import unpack
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for i, member in enumerate(["base/1/1", "../escape", "./standby.signal",
                                        "postmaster.pid", "pg_tblspc/10", "link"]):
                with self.subTest(member=member):
                    archive = root / "cold.tar"
                    with tarfile.open(archive, "w") as tar:
                        for name in ["./PG_VERSION", "./global/pg_control", member]:
                            entry = tarfile.TarInfo(name)
                            entry.size = 3
                            if name == "link":
                                entry.type = tarfile.SYMTYPE
                                entry.linkname = "/etc"
                            tar.addfile(entry, io.BytesIO(b"15\n"))
                    data = root / str(i)
                    if i:
                        with self.assertRaises(ValueError):
                            unpack(archive, data)
                    else:
                        unpack(archive, data)
                        self.assertTrue((data / member).is_file())
                        with self.assertRaises(FileExistsError):
                            unpack(archive, data)
            self.assertFalse((root / "escape").exists())

    def test_unit_has_no_network_or_existing_database_endpoint(self):
        from host_postgres import unit_command
        cmd = unit_command(SOURCE, "/secure/runtime.raw", "/secure/private/data", 975, 978)
        for setting in ["PrivateNetwork=yes", "RestrictAddressFamilies=AF_UNIX",
                        "ProtectSystem=strict", "User=975", "Group=978",
                        "BindReadOnlyPaths=/secure/private/passwd:/etc/passwd",
                        "BindReadOnlyPaths=/secure/private/group:/etc/group",
                        "RootImage=/secure/runtime.raw",
                        "BindPaths=/secure/private/data:/var/lib/postgresql/data"]:
            self.assertIn("--property=" + setting, cmd)
        self.assertIn("listen_addresses=", cmd[-1])
        self.assertIn("pg_controldata", cmd[-1])
        self.assertIn("pg_ctl", cmd[-1])
        self.assertIn("ON_ERROR_STOP", cmd[-1])
        self.assertIn("--wait", cmd)
        self.assertNotIn("docker", cmd)

    def test_artifacts_are_bound_before_unpack(self):
        import tempfile
        from pathlib import Path
        from host_postgres import check_digest
        with tempfile.TemporaryDirectory() as tmp:
            image = Path(tmp) / "runtime.raw"
            image.write_bytes(b"abc")
            expected = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
            check_digest(image, expected)
            image.write_bytes(b"bad")
            with self.assertRaises(ValueError):
                check_digest(image, expected)

    def test_oci_requires_pinned_manifest_config_and_ordered_layers(self):
        import gzip
        import hashlib
        import json
        import tempfile
        from pathlib import Path
        from host_postgres_image import validate
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            blobs = root / "blobs/sha256"
            blobs.mkdir(parents=True)
            (root / "oci-layout").write_text('{"imageLayoutVersion":"1.0.0"}')

            def add(data):
                identity = hashlib.sha256(data).hexdigest()
                (blobs / identity).write_bytes(data)
                return dict(digest="sha256:" + identity, size=len(data))

            layers = [b"one", b"two"]
            config = add(json.dumps(dict(os="linux", architecture="amd64", rootfs=dict(
                type="layers", diff_ids=[add(layer)["digest"] for layer in layers]))).encode())
            descriptors = [dict(**add(gzip.compress(v)),
                                mediaType="application/vnd.oci.image.layer.v1.tar+gzip")
                           for v in layers]
            for i, contents in enumerate([descriptors, descriptors[::-1], descriptors[:1]]):
                manifest = add(json.dumps(dict(schemaVersion=2, config=config, layers=contents)).encode())
                manifest["annotations"] = {"org.opencontainers.image.ref.name": "pinned"}
                (root / "index.json").write_text(json.dumps(dict(schemaVersion=2, manifests=[manifest])))
                if i:
                    with self.assertRaises(ValueError):
                        validate(root, manifest["digest"], config["digest"])
                else:
                    validate(root, manifest["digest"], config["digest"])
                    with self.assertRaises(ValueError):
                        validate(root, manifest["digest"], "sha256:" + "0"*64)

    def test_roundtrip_detects_missing_paths_and_changed_content(self):
        import tempfile
        from pathlib import Path
        from host_postgres_image import inventory
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "postgres").write_bytes(b"pg")
            expected = inventory(root)
            (root / "postgres").write_bytes(b"xx")
            self.assertNotEqual(expected, inventory(root))
            (root / "postgres").unlink()
            self.assertNotEqual(expected, inventory(root))

    def test_squashfs_root_requires_search_access(self):
        from host_postgres_image import verify_root
        verify_root({".": (0o40755, 0, 0)})
        for mode, uid in [(0o40700, 0), (0o40777, 0), (0o40755, 70)]:
            with self.assertRaises(ValueError):
                verify_root({".": (mode, uid, 0)})

    def test_only_a_locked_dedicated_nonlogin_account_can_own_the_copy(self):
        from host_postgres import verify_account
        from types import SimpleNamespace
        name = "sabalan-pg-drill"
        user = dict(pw_name=name, pw_uid=975, pw_gid=978, pw_shell="/usr/sbin/nologin")
        group = SimpleNamespace(gr_name=name, gr_gid=978, gr_mem=[])
        args = [SimpleNamespace(**user), group, [978], "!"]
        self.assertEqual((975, 978), verify_account(*args))
        for change in (dict(pw_uid=0), dict(pw_gid=0), dict(pw_shell="/bin/sh")):
            with self.assertRaises(ValueError):
                verify_account(SimpleNamespace(**{**user, **change}), *args[1:])
        for groups, lock in [([978, 111], "!"), ([978], ""), ([978], "valid")]:
            with self.assertRaises(ValueError):
                verify_account(*args[:2], groups, lock)

    def test_guest_maps_the_drill_ids_to_postgres_without_host_passwords(self):
        import tempfile
        from pathlib import Path
        from host_postgres import guest_identity
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            guest_identity(root, 975, 978)
            self.assertIn("postgres:!:975:978:", (root / "passwd").read_text())
            self.assertIn("postgres:!:978:", (root / "group").read_text())
            with self.assertRaises(FileExistsError):
                guest_identity(root, 975, 978)
