import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import independent_drill_bootstrap as drill


def inventory():
    return dict(checkpointId='deploy-test', ciphertextSha256='a'*64, ciphertextSize=10,
                snapshotSha256='c'*64, owner='Owner',
                sourceDatabase=dict(name='source', oid='1', systemIdentifier='123'),
                roles=[dict(name=name, login=i == 1, connectionLimit=-1, validUntil=None)
                       for i, name in enumerate(('sabalan_allocation_controller', 'sabalan_application_runtime'))])


class Bootstrap(unittest.TestCase):
    def test_only_exact_pinned_inventory_with_safe_role_values(self):
        raw = json.dumps(inventory()).encode()
        pin = hashlib.sha256(raw).hexdigest()
        self.assertEqual(drill.parse_inventory(raw, pin), inventory())
        with self.assertRaises(ValueError):
            drill.parse_inventory(raw+b' ', pin)
        ambiguous = b'{"owner":"another",' + raw[1:]
        with self.assertRaises(ValueError):
            drill.parse_inventory(ambiguous, hashlib.sha256(ambiguous).hexdigest())
        for field, value in [('validUntil', "'; DROP ROLE bad;"), ('name', 'other'), ('login', 1)]:
            plan = inventory()
            plan['roles'][0][field] = value
            raw = json.dumps(plan).encode()
            with self.assertRaises(ValueError):
                drill.parse_inventory(raw, hashlib.sha256(raw).hexdigest())

    def test_scoped_service_checks_authenticated_identity_and_ends_on_pipe_close(self):
        target = dict(name='sabalan_drill', oid='42', owner='Owner', systemIdentifier='321')
        for change in ({}, {'owner': 'other'}, {'systemIdentifier': '123'}):
            with tempfile.TemporaryDirectory() as tmp, patch('subprocess.Popen') as launch, patch('os.chown', create=True):
                root = Path(tmp)
                service = launch.return_value
                service.stdout.readline.return_value = json.dumps(dict(target, **change)).encode()+b'\n'
                service.wait.return_value = 0

                def exercise():
                    with drill.service('/dev/shm/test/runtime.raw', root, inventory()) as actual:
                        self.assertEqual(actual, target)
                        self.assertFalse(service.stdin.closed is True)
                if change:
                    with self.assertRaises(ValueError):
                        exercise()
                else:
                    exercise()
                service.stdin.close.assert_called_once()
                command = launch.call_args.args[0]
                for prop in ['PrivateNetwork=yes', 'RestrictAddressFamilies=AF_UNIX', 'CapabilityBoundingSet=CAP_SETUID CAP_SETGID',
                             'RootImage=/dev/shm/test/runtime.raw']:
                    self.assertIn('--property='+prop, command)
                start = command.index('/usr/local/bin/gosu')
                self.assertEqual(command[start:start+3], ['/usr/local/bin/gosu', '70:70', '/bin/sh'])
                self.assertFalse(any(arg.startswith(('--property=User=', '--property=Group=')) for arg in command))
                self.assertIn('CapEff:', drill.WORKER)
                payload = service.stdin.write.call_args.args[0]
                values = [(root / filename).read_bytes().strip() for filename in
                          ('marker', 'owner.password', 'sabalan_application_runtime.password')]
                self.assertEqual(len(set(values)), 3)
                self.assertNotIn(values[2], payload)
                for secret in values[:2]:
                    self.assertIn(secret, payload)
                    self.assertNotIn(secret.decode(), str(command))
                self.assertFalse((root / 'sabalan_allocation_controller.password').exists())
                self.assertIn(b'NOLOGIN', payload)
                self.assertIn(b'deployment_drill_environment_marker', payload)

    def test_private_postgres_uses_small_wal_targets(self):
        startup = next(line for line in drill.WORKER.splitlines() if line.startswith("pg_ctl "))
        for option in ("max_wal_size=128MB", "min_wal_size=32MB", "checkpoint_timeout=60s"):
            self.assertIn("-c " + option, startup)

    def test_bootstrap_requires_live_wal_targets_and_durability_before_setup(self):
        with tempfile.TemporaryDirectory() as tmp:
            sql = drill.payload(Path(tmp), inventory()).decode().splitlines()[2]
        guard = sql.split("CREATE TABLE", 1)[0]
        for setting, value in (("max_wal_size", "128MB"), ("min_wal_size", "32MB"),
                               ("checkpoint_timeout", "1min"), ("fsync", "on"),
                               ("full_page_writes", "on"), ("synchronous_commit", "on")):
            self.assertIn(f"current_setting('{setting}') <> '{value}'", guard)
        self.assertIn("RAISE EXCEPTION", guard)
        self.assertIn("ON_ERROR_STOP=1", drill.WORKER)

    def test_worker_creates_and_verifies_non_inheriting_roles(self):
        plan = inventory()
        plan["roles"].append(dict(name="sabalan_sepidar_opening_controller", login=False,
                                  connectionLimit=-1, validUntil=None))
        with tempfile.TemporaryDirectory() as tmp:
            sql = drill.payload(Path(tmp), plan).decode().splitlines()[2]
        for role in plan["roles"]:
            self.assertIn(f'CREATE ROLE "{role["name"]}" NOINHERIT NOLOGIN ', sql)
        self.assertNotIn("PASSWORD", sql)
        self.assertIn("NOT rolcanlogin AND rolpassword IS NULL", sql)
        self.assertIn("NOT rolinherit", sql)
        self.assertIn("SELECT count(*) FROM pg_catalog.pg_authid", sql)
        self.assertIn(") = 3", sql)

    def test_enrolled_controllers_get_distinct_secrets_but_start_dormant(self):
        plan = inventory()
        plan["roles"][0]["login"] = True
        plan["roles"].append(dict(name="sabalan_sepidar_opening_controller", login=True,
                                  connectionLimit=-1, validUntil=None))
        raw = json.dumps(plan).encode()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            payload = drill.payload(root, drill.parse_inventory(raw, hashlib.sha256(raw).hexdigest()))
            values = {(root/(role["name"]+".password")).read_bytes() for role in plan["roles"]}
            self.assertEqual(len(values), 3)
            self.assertEqual(payload.count(b" NOLOGIN "), 3)
            for value in values:
                self.assertNotIn(value, payload)

    def test_existing_cluster_is_never_reused_or_removed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root/'data').mkdir()
            (root/'data/PG_VERSION').write_text('15')
            with self.assertRaises(ValueError):
                drill.prepare_empty(root)
            self.assertEqual((root/'data/PG_VERSION').read_text(), '15')
            self.assertFalse((root/'socket').exists())

    def test_denies_wrong_backup_machine_before_any_mutation(self):
        with patch('sys.platform', 'linux'), patch('os.geteuid', create=True, return_value=0), \
                patch.object(Path, 'read_text', return_value='wrong-machine'), patch('os.open') as opened:
            with self.assertRaises(ValueError):
                with drill.bootstrap(Path('/dev/shm/a/runtime.raw'), Path('/root/role-inventory.json'),
                                     'a'*64, Path('/root/scratch')):
                    self.fail()
            opened.assert_not_called()
