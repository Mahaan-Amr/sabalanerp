import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import native_postgres as pg
from native_private_start import PrivateStart
from test_host_postgres import SOURCE


class PrivateStartTest(unittest.TestCase):
    def setUp(self):
        data = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(pg, 'BASE', data))
        (data / 'native_postgres.py').write_bytes(Path(pg.__file__).read_bytes())
        self.enterContext(patch.object(pg, 'DATA', data))
        self.enterContext(patch.object(pg, 'SOCKET', str(data / 'socket')))
        self.pin = dict(auth='scram', database='sabalan', databaseOid='12700', operator='admin',
                        systemIdentifier=SOURCE['system'], imageSha256=pg.IMAGE_SHA)
        self.original = ((1, 2), (125, '1718000000.123456', 'postgres', SOURCE['system']), 'deploy-test')
        self.backup = Mock()
        self.backup.revalidate.return_value = 'a'*64
        self.site = PrivateStart(self.backup, self.pin)
        self.check = Mock()
        self.enterContext(patch.object(pg, 'preflight', return_value=(
            dict(self.pin, peerRole='admin'), 200, 201)))
        self.enterContext(patch.object(pg, 'owned'))
        self.enterContext(patch('os.chown', create=True))
        self.process = self.enterContext(patch.object(pg, 'process', return_value=(98, '123')))
        self.query = self.enterContext(patch.object(pg, 'bounded_query',
                                                   return_value=dict(self.pin, peerRole='admin')))
        self.system = self.enterContext(patch('subprocess.check_output',
            return_value='ActiveState=inactive\nUnitFileState=disabled\nMainPID=0\n'))
        (data / 'PG_VERSION').write_bytes(b'15\n')
        (data / 'global').mkdir()
        (data / 'global/pg_control').write_bytes(int(SOURCE['system']).to_bytes(8, 'little'))
        (data / 'backup_label').write_bytes(b'KEEP')
        for name in ('postgresql.conf', 'postgresql.auto.conf'):
            (data / name).write_bytes(b"include = 'unsafe'\n")

    def start(self):
        return self.site.start_private(self.original, 'a'*64, self.check)

    def test_replaced_startup_script_prevents_service_start(self):
        (pg.BASE / 'native_postgres.py').write_bytes(b'changed')
        with self.assertRaises(RuntimeError):
            self.start()
        self.assertFalse(any('start' in c.args[0] for c in self.system.call_args_list))

    def test_only_starts_private_service_with_fresh_configuration(self):
        self.assertEqual(self.start(), 'a'*64)
        self.backup.revalidate.assert_called_once_with(self.original, 'a'*64, self.check)
        self.assertEqual([c.args[0] for c in self.system.call_args_list if 'show' not in c.args[0]],
                         [['/usr/bin/systemctl', 'start', pg.UNIT]])
        self.assertEqual((pg.DATA / 'backup_label').read_bytes(), b'KEEP')
        config = (pg.DATA / 'postgresql.conf').read_bytes()
        self.assertNotIn(b'unsafe', config)
        self.assertIn(b'default_transaction_read_only = on', config)
        self.assertEqual((pg.DATA / 'postgresql.auto.conf').read_bytes(), b'')

    def test_inventory_is_bound_to_the_same_server_and_copy(self):
        self.start()
        self.query.return_value = SOURCE
        holder = (222, '1718000000.123456', 'postgres', SOURCE['system'])
        self.assertEqual(self.site.destination_inventory(holder, 'a'*64),
                         hashlib.sha256(json.dumps(SOURCE, sort_keys=True).encode()).hexdigest())
        self.assertIn('pg_authid', self.query.call_args.args[0][-1])
        self.process.return_value = (98, '456')
        with self.assertRaises(RuntimeError):
            self.site.destination_inventory(holder, 'a'*64)
        self.process.return_value = (98, '123')
        with self.assertRaises(RuntimeError):
            self.site.destination_inventory(holder, 'a'*64)

    def test_explicit_recovery_and_locale_settings(self):
        self.start()
        config = (pg.DATA / 'postgresql.conf').read_bytes()
        for setting in (b'max_connections = 100', b'max_worker_processes = 8', b'max_wal_senders = 10',
                        b'max_prepared_transactions = 0', b'max_locks_per_transaction = 64',
                        b"lc_time = 'en_US.utf8'", b"default_text_search_config = 'pg_catalog.english'"):
            self.assertIn(setting, config)

    def test_enabled_unit_prevents_start_and_preserves_copy(self):
        self.system.return_value = 'ActiveState=inactive\nUnitFileState=enabled\nMainPID=0\n'
        with self.assertRaises(RuntimeError):
            self.start()
        self.assertIn(b'unsafe', (pg.DATA / 'postgresql.conf').read_bytes())
        self.assertFalse(any('start' in c.args[0] for c in self.system.call_args_list))

    def test_recovery_signal_blocks_start(self):
        (pg.DATA / 'standby.signal').touch()
        with self.assertRaises(RuntimeError):
            self.start()
        self.assertFalse(any('start' in c.args[0] for c in self.system.call_args_list))

    def test_foreign_system_id_blocks_start(self):
        (pg.DATA / 'global/pg_control').write_bytes(b'0'*8)
        with self.assertRaises(RuntimeError):
            self.start()
        self.assertFalse(any('start' in c.args[0] for c in self.system.call_args_list))

    def test_lost_manifest_blocks_any_service_interaction(self):
        self.backup.revalidate.return_value = '0'*64
        with self.assertRaises(RuntimeError):
            self.start()
        self.system.assert_not_called()

    def test_wrong_database_oid_quarantines_even_if_retried(self):
        self.query.return_value['databaseOid'] = '12701'
        with self.assertRaises(ValueError):
            self.start()
        with self.assertRaises(RuntimeError):
            self.start()
        self.assertEqual(sum('start' in c.args[0] for c in self.system.call_args_list), 1)
