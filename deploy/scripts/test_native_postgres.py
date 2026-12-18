import ast
from pathlib import Path
import unittest

import native_postgres as pg

PIN = dict(auth="peer", systemIdentifier="7382259864312345678", database="sabalan",
           databaseOid="16384", operator="admin",
           imageSha256="98c40bbcb9cceb65ebd9f6cb00e117f05e4ada0858ba3e78a8e98fdccb25ba4d")


class NativePostgres(unittest.TestCase):
    def test_pins_match_cluster_and_database(self):
        pg.check_identity(PIN, PIN)
        for key, bad in dict(systemIdentifier="7382259864312345679", database="foreign",
                             databaseOid="16385", operator="postgres", imageSha256="a"*64).items():
            with self.subTest(key=key), self.assertRaises(ValueError):
                pg.check_identity(PIN, {**PIN, key: bad})
            with self.assertRaises(ValueError):
                pg.check_identity({**PIN, "database": "dbname=x"}, PIN)

    def test_only_exact_recovery_statement_is_admitted(self):
        tree = ast.parse(Path(__file__).with_name("same-release-host.py").read_text(encoding="utf8"))
        sql = next(n.value.value for n in tree.body if isinstance(n, ast.Assign)
                   and getattr(n.targets[0], "id", None) == "SQL")
        command = pg.query_command(PIN, sql)
        self.assertIn("BEGIN READ ONLY", command[-1])
        self.assertIn(f"'observation', ({sql}))\nFROM pg_database d", command[-1])
        self.assertIn("/run/sabalan-postgres", command)
        weakened = sql.replace('later."targetCommit"=current_deployment."targetCommit"', 'TRUE')
        self.assertNotEqual(weakened, sql)
        for bad in (weakened, "", sql + "; COMMIT", "SELECT 1", "x"*65537):
            with self.assertRaises(ValueError):
                pg.query_command(PIN, bad)

    def test_unit_must_be_running_reviewed_image_without_overrides(self):
        unit = dict(ActiveState="active", SubState="running", MainPID="413",
                    RootImage="/etc/sabalan-postgres/runtime.raw", DropInPaths="",
                    FragmentPath="/etc/systemd/system/sabalan-postgres.service",
                    User="sabalan-postgres", Group="sabalan-pg-client",
                    NeedDaemonReload="no", PrivateNetwork="yes")
        self.assertEqual(pg.unit_pid(unit), 413)
        for k, v in unit.items():
            with self.subTest(key=k), self.assertRaises(ValueError):
                pg.unit_pid({**unit, k: "0" if v else "/override"})

    def test_only_host_root_gets_peer_access(self):
        files = pg.config_files({**PIN, "peerRole": "sabalan_host_admin"}, 900, 901)
        self.assertEqual(files["pg_ident.conf"], "hostroot root sabalan_host_admin\n")
        self.assertEqual(files["pg_hba.conf"].splitlines(), [
            'local all "sabalan_host_admin" peer map=hostroot', 'local all all scram-sha-256'])
        self.assertIn("postgres:!:900:901:", files["passwd"])

    def test_shared_socket_has_no_peer_exception(self):
        pin = {**PIN, "auth": "scram"}
        files = pg.config_files(pin, 900, 901)
        self.assertEqual(files["pg_hba.conf"], "local all all scram-sha-256\n")
        self.assertEqual(files["pg_ident.conf"], "")
        self.assertIn("require_auth=scram-sha-256", pg.query_command(pin)[-3])
        with self.assertRaises(ValueError):
            pg.config_files({k: v for k, v in pin.items() if k != "auth"}, 900, 901)
        with self.assertRaises(ValueError):
            pg.config_files({**pin, "auth": "trust"}, 900, 901)

    def test_client_bind_survives_explicit_stop_start(self):
        service = (Path(__file__).parents[1] / "systemd/sabalan-postgres.service").read_text()
        for directive in ("RuntimeDirectory=sabalan-postgres", "RuntimeDirectoryMode=0750",
                          "RuntimeDirectoryPreserve=yes", "Restart=no", "SendSIGKILL=no"):
            self.assertIn(directive, service.splitlines())

    def test_both_loaded_fragments_must_match_reviewed_bytes_even_before_start(self):
        for name in ("sabalan-postgres.service", "sabalan-postgres-check.service"):
            props = dict(FragmentPath="/etc/systemd/system/" + name, DropInPaths="",
                         NeedDaemonReload="no", LoadState="loaded", ActiveState="activating")
            data = (Path(__file__).parents[1] / "systemd" / name).read_bytes()
            pg.check_fragment(name, props, data)
            with self.assertRaises(ValueError):
                pg.check_fragment(name, props, data + b"# changed")
            for key, value in dict(DropInPaths="/override", NeedDaemonReload="yes",
                                   LoadState="error", FragmentPath="/elsewhere").items():
                with self.assertRaises(ValueError):
                    pg.check_fragment(name, {**props, key: value}, data)

    def test_wait_ready_requires_sql_success_and_stops_on_drift_or_timeout(self):
        from unittest.mock import Mock
        probe = Mock(side_effect=[pg.Starting(), PIN])
        self.assertEqual(pg.wait_ready(probe, sleep=lambda _: None), PIN)
        with self.assertRaisesRegex(ValueError, "drift"):
            pg.wait_ready(Mock(side_effect=[ValueError("drift"), PIN]), sleep=lambda _: None)
        with self.assertRaises(TimeoutError):
            pg.wait_ready(Mock(side_effect=[pg.Starting(), PIN]), sleep=lambda _: None,
                          clock=iter([0, 0, 91]).__next__)

    def test_preserved_directory_must_be_private_before_systemd_reuses_it(self):
        import stat
        from types import SimpleNamespace
        from unittest.mock import Mock
        directory = Mock()
        directory.lstat.side_effect = FileNotFoundError()
        pg.check_socket_directory(directory, 900, 901)
        directory.lstat.side_effect = None
        info = dict(st_mode=stat.S_IFDIR | 0o750, st_uid=900, st_gid=901)
        directory.lstat.return_value = SimpleNamespace(**info)
        pg.check_socket_directory(directory, 900, 901)
        for change in (dict(st_mode=stat.S_IFLNK | 0o750), dict(st_mode=stat.S_IFDIR | 0o770),
                       dict(st_uid=0), dict(st_gid=0)):
            directory.lstat.return_value = SimpleNamespace(**{**info, **change})
            with self.assertRaises(ValueError):
                pg.check_socket_directory(directory, 900, 901)

    def test_postmaster_starts_in_verified_guest_data_directory_before_exec(self):
        service = (Path(__file__).parents[1] / "systemd/sabalan-postgres.service").read_text()
        self.assertIn("WorkingDirectory=/var/lib/postgresql/data", service.splitlines())
