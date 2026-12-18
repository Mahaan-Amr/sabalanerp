import hashlib
import json
import unittest

import native_abort_archive as archive


def report(phase):
    rows = []
    previous = None
    for event, status in [('deployment-prepared', 'PREFLIGHT'), ('phase-transition', phase),
                          ('maintenance-deactivation-requested', 'REMOTE_CHECKPOINT_VERIFIED'),
                          ('deployment-finished', 'ABORTED')]:
        row = dict(deploymentId='deploy-one', sequence=len(rows)+1, previousHash=previous,
                   phase=status, event=event)
        previous = hashlib.sha256(json.dumps(row, separators=(',', ':')).encode()).hexdigest()
        rows.append(dict(row, hash=previous))
    return rows


class Evidence(unittest.TestCase):
    def test_only_final_pre_mutation_abort_can_qualify(self):
        archive.verify_report(report('TRAFFIC_BLOCKED'), 'deploy-one', False)
        for rows in [report('MUTATION_STARTED'), report('TRAFFIC_BLOCKED')[:-1]]:
            with self.assertRaises(RuntimeError):
                archive.verify_report(rows, 'deploy-one', False)
        rows = report('TRAFFIC_BLOCKED')
        rows[1]['phase'] = 'PREFLIGHT'
        with self.assertRaises(RuntimeError):
            archive.verify_report(rows, 'deploy-one', False)

    def test_return_requires_resolved_stop_and_reset_in_order(self):
        phases = ['BEGIN', 'CONTROLLED_RECOVERY', 'PRIVATE_STOP_VERIFIED',
                  'SOURCE_RESET_STARTED', 'SOURCE_RESET_VERIFIED', 'PRIVATE_TRANSFER_ABORTED']
        rows = [dict(phase=p, operation='op', ns=(100+i)*10**9) for i, p in enumerate(phases)]
        rows[-1]['unresolved'] = False
        archive.verify_engine(rows, 'op', 100)
        for bad in [rows[:-2]+rows[-1:], rows[:-1]+[dict(rows[-1], unresolved=True)]]:
            with self.assertRaises(RuntimeError):
                archive.verify_engine(bad, 'op', 100)

    def test_inventory_binds_same_size_content_and_rejects_aliases(self):
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as work:
            root = Path(work).resolve()
            data = root/'data'
            data.mkdir()
            path = data/'base'
            path.write_bytes(b'old')
            initial = archive.inventory(data)
            self.assertEqual(initial['data/base']['sha256'], hashlib.sha256(b'old').hexdigest())
            path.write_bytes(b'new')
            self.assertNotEqual(initial, archive.inventory(data))
            (root/'alias').hardlink_to(path)
            with self.assertRaises(RuntimeError):
                archive.inventory(data)


class Archive(unittest.TestCase):
    @unittest.skipUnless(archive.os.name == 'posix', 'Linux only')
    def test_exact_readback_before_removal(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            data = folder/'data'
            data.mkdir()
            (data/'base').write_bytes(b'old')
            index = archive.inventory(data)
            output = folder/'cold.tar.zst'
            with patch.object(archive, 'ZSTD', '/usr/bin/gzip'):
                archive.compress(data, output)
                archive.compare(data, output, index)
                with self.assertRaises(RuntimeError):
                    archive.compare(data, output, {**index, 'data/missing': {}})
                bad = dict(index, data=dict(index['data'], atime=0))
                with self.assertRaises(RuntimeError):
                    archive.compare(data, output, bad)
                (data/'base').write_bytes(b'new')
                with self.assertRaises(archive.subprocess.CalledProcessError):
                    archive.compare(data, output, index)
                self.assertEqual((data/'base').read_bytes(), b'new')

    def test_control_requires_same_system_and_clean_shutdown(self):
        control = bytearray(8192)
        control[:8] = (123).to_bytes(8, 'little')
        control[8:12] = (1300).to_bytes(4, 'little')
        control[16] = 1
        archive.control_file(control, 123)
        with self.assertRaises(RuntimeError):
            archive.control_file(control, 124)
        control[16] = 6
        with self.assertRaises(RuntimeError):
            archive.control_file(control, 123)

    def test_idle_rejects_live_users_and_mount_aliases(self):
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as work:
            proc = Path(work)/'1'
            (proc/'fd').mkdir(parents=True)
            (proc/'mountinfo').write_text('1 0 0:1 / / rw - x y z')
            (proc/'maps').touch()
            (proc/'cmdline').touch()
            archive.idle(proc.parent)
            root = archive.COPIES[archive.FIRST][0]
            (proc/'maps').write_text('mmap '+str(root/'state/data/file'))
            with self.assertRaises(RuntimeError):
                archive.idle(proc.parent)
            (proc/'maps').write_text('')
            (proc/'mountinfo').write_text(f'1 0 0:1 {root}/state /mnt rw - x y z')
            with self.assertRaises(RuntimeError):
                archive.idle(proc.parent)

    @unittest.skipUnless(archive.os.name == 'posix', 'Linux only')
    def test_apply_requires_current_preview_and_preserves_both_until_verified(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as work:
            copies = {}
            for op in ('one', 'two'):
                root = Path(work)/op
                copies[op] = (root,)
                (root/'state/data').mkdir(parents=True)
                (root/'state/data/base').write_bytes(b'old'*100000)
            with patch.object(archive, 'COPIES', copies), patch.object(archive, 'authority', return_value={}), \
                    patch.object(archive, 'provenance'), patch.object(archive, 'idle'), \
                    patch.object(archive, 'ZSTD', '/usr/bin/gzip'):
                preview = archive.run([])
                first = copies['one'][0]
                (first/'state/data/base').write_bytes(b'new'*100000)
                with self.assertRaises(RuntimeError):
                    archive.run(['--apply', preview['previewSha256']])
                token = archive.run([])['previewSha256']
                with patch.object(archive, 'compare', side_effect=[None, RuntimeError()]):
                    with self.assertRaises(RuntimeError):
                        archive.run(['--apply', token])
                for root, in copies.values():
                    self.assertTrue((root/'state/data/base').exists())
                with self.assertRaises(RuntimeError):
                    archive.run(['--apply', token])

    @unittest.skipUnless(archive.os.name == 'posix', 'Linux only')
    def test_exact_application_leaves_audited_archive_and_other_files(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            data = root/'state/data'
            data.mkdir(parents=True)
            (data/'base').write_bytes(b'old'*100000)
            for path in (data, data/'base'):
                archive.os.utime(path, ns=(1234567890123456789, path.stat().st_mtime_ns))
            (root/'config').write_bytes(b'preserved')
            with patch.object(archive, 'COPIES', {'one': (root,)}), \
                    patch.object(archive, 'authority', return_value={}), \
                    patch.object(archive, 'provenance'), patch.object(archive, 'idle'), \
                    patch.object(archive, 'ZSTD', '/usr/bin/gzip'):
                token = archive.run([])['previewSha256']
                archive.run(['--apply', token])
                self.assertFalse(data.exists())
                self.assertEqual((root/'config').read_bytes(), b'preserved')
                receipt = json.loads((root/'cold-data.receipt.json').read_bytes())
                verified = (root/'cold-data.verified.json').read_bytes()
                self.assertEqual(receipt['manifestSha256'], hashlib.sha256(verified).hexdigest())
                for row in json.loads(verified)['inventory'].values():
                    self.assertEqual(row['atime'], 1234567890123456789)
                output = root/'cold-data.tar.zst'
                self.assertEqual(output.stat().st_mode & 0o777, 0o400)
                self.assertEqual(json.loads(verified)['archives']['one'], hashlib.sha256(output.read_bytes()).hexdigest())

    def test_historical_hold_unrelated_but_operation_or_scratch_reference_blocks(self):
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            hold = folder/'buyer-sms-hold-deploy-history.json'
            hold.write_text('{"operation":"unrelated"}')
            archive.check_references(folder)
            for value in (archive.FIRST, str(archive.COPIES[archive.SECOND][0])):
                hold.write_text(value)
                with self.assertRaises(RuntimeError):
                    archive.check_references(folder)

    def test_historical_external_incident_env_still_scans_references(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            stage = folder/'incident-stage-old'
            stage.mkdir(mode=0o700)
            record = stage/'incident.env'
            copies = {'deploy-20990101T000000Z-one': archive.COPIES[archive.FIRST],
                      'deploy-20990102T000000Z-two': archive.COPIES[archive.SECOND]}
            with patch.object(archive, 'COPIES', copies):
                record.touch(mode=0o600)
                record.write_text('STATUS=closed\nALERT_THRESHOLD=10\n')
                archive.check_references(folder)
                for value in [*copies, *(entry[0].name for entry in copies.values())]:
                    record.write_text('REFERENCE=' + value)
                    with self.subTest(value=value), self.assertRaises(RuntimeError):
                        archive.check_references(folder)

    def test_external_incident_env_requires_trusted_older_configuration(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            stage = folder/'incident-stage'
            stage.mkdir(mode=0o700)
            record = stage/'incident.env'
            record.touch(mode=0o600)
            future = {'deploy-20990101T000000Z-one': archive.COPIES[archive.FIRST],
                      'deploy-20990102T000000Z-two': archive.COPIES[archive.SECOND]}
            record.write_text('STATUS=closed')
            mixed = dict(future)
            mixed['deploy-20000101T000000Z-one'] = mixed.pop(next(iter(mixed)))
            with patch.object(archive, 'COPIES', mixed), self.assertRaises(RuntimeError):
                archive.check_references(folder)
            with patch.object(archive, 'COPIES', future):
                with patch.object(archive, 'STATE', folder), self.assertRaises(RuntimeError):
                    archive.check_references(folder)
                for mode in (0o640, 0o666):
                    record.chmod(mode)
                    with self.subTest(mode=mode), self.assertRaises(RuntimeError):
                        archive.check_references(folder)
                record.chmod(0o600)
                alias = stage/'copy'
                alias.hardlink_to(record)
                with self.assertRaises(RuntimeError):
                    archive.check_references(folder)
                alias.unlink()
                for name in ('hold.env', 'incident-open.env', 'incident.env.bak', 'incident'):
                    marker = stage/name
                    record.rename(marker)
                    with self.subTest(name=name), self.assertRaises(RuntimeError):
                        archive.check_references(folder)
                    marker.rename(record)
                for contents in ('', 'pending', '# comment', 'INCIDENT_HOLD=true'):
                    record.write_text(contents)
                    with self.subTest(contents=contents), self.assertRaises(RuntimeError):
                        archive.check_references(folder)

    def test_nested_evidence_and_unmarked_review_protect_both_operations(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as work:
            state = Path(work)
            nested = state/'incident-evidence'/'pending'
            nested.mkdir(parents=True)
            with patch.object(archive, 'STATE', state):
                for record in (nested/'note', state/'review.json'):
                    record.write_text(json.dumps(dict(operation='elsewhere', incidentHold=True)))
                    archive.check_references(state)
                    for operation in archive.COPIES:
                        record.write_text(json.dumps(dict(operation=operation, incidentHold=True)))
                        with self.subTest(record=record, operation=operation), self.assertRaises(RuntimeError):
                            archive.check_references(state)
                    record.unlink()

    @unittest.skipUnless(archive.sys.platform == 'linux', 'Linux only')
    def test_nodump_blocks_archiving_even_on_directories(self):
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as work:
            data = Path(work)
            (data/'base').touch()
            for path in (data/'base', data):
                archive.subprocess.run(['chattr', '+d', path], check=True)
                with self.assertRaises(RuntimeError):
                    archive.inventory(data)
                archive.subprocess.run(['chattr', '-d', path], check=True)

    def test_external_review_and_operation_parent_are_checked(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            (folder/'review.json').write_text(json.dumps(dict(incidentHold=True, operation=archive.SECOND)))
            with self.assertRaises(RuntimeError):
                archive.check_references(folder)
            (folder/'review.json').unlink()
            (folder/archive.FIRST).mkdir()
            (folder/archive.FIRST/'review.json').write_text('{"incidentHold": true}')
            with patch.object(archive, 'STATE', folder), self.assertRaises(RuntimeError):
                archive.check_references(folder)

    def test_large_evidence_checks_across_read_boundaries(self):
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            record = folder/'incident-history'
            with record.open('wb') as stream:
                stream.seek(65*1024**2 - 3)
                stream.write(b'unrelated')
            archive.check_references(folder)
            with record.open('r+b') as stream:
                stream.seek(65*1024**2 - 3)
                stream.write(archive.SECOND.encode())
            with self.assertRaises(RuntimeError):
                archive.check_references(folder)

    def test_scratch_subdirectories_protect_nested_and_empty_holds(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work).resolve()
            (folder/'state/data').mkdir(parents=True)
            (folder/'state/data/base').write_text(folder.name)
            (folder/'config').mkdir()
            (folder/'install').mkdir()
            with patch.object(archive, 'COPIES', {archive.FIRST: (folder,)}):
                archive.check_references(folder)
                for name, body in [('config/incident-hold', ''),
                                   ('config/incidentHold.json', 'true'),
                                   ('config/legalHold.json', 'true'),
                                   ('config/review.json', '{"incidentHold":true}'),
                                   ('config/incident-hold-123.txt', 'preserve'), ('install/hold.json', archive.FIRST),
                                   ('install/runtime.raw', 'incidentHold ' + archive.FIRST)]:
                    item = folder/name
                    item.write_text(body)
                    with self.subTest(name=name), self.assertRaises(RuntimeError):
                        archive.check_references(folder)
                    item.unlink()
                (folder/'config'/'incident-evidence').mkdir()
                with self.assertRaises(RuntimeError):
                    archive.check_references(folder)

    def test_external_relative_scratch_path_is_a_reference(self):
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work).resolve()
            (folder/(archive.COPIES[archive.FIRST][0].name+'.json')).touch()
            with self.assertRaises(RuntimeError):
                archive.check_references(folder)

    def test_only_exact_scratch_runtime_can_contain_binary_hold_text(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work).resolve()
            (folder/'config').mkdir()
            image = folder/'config/runtime.raw'
            payload = b'hold'
            image.write_bytes(payload)
            with patch.object(archive, 'COPIES', {archive.FIRST: (folder,)}), \
                    patch.object(archive, 'RUNTIME_PIN', (len(payload), hashlib.sha256(payload).hexdigest())):
                archive.check_references(folder)
                image.write_bytes(b'else')
                with self.assertRaises(RuntimeError):
                    archive.check_references(folder)

    def test_only_six_exact_empty_retention_records_are_accepted(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work).resolve()
            with patch.object(archive, 'REPORTS', folder):
                for operation in (archive.FIRST, archive.SECOND, archive.LATEST):
                    for step in ('BEFORE', 'AFTER'):
                        record = folder/f'retention-holds-{operation}-{step}_CHECKPOINT.json'
                        record.write_bytes(b'[]\n')
                archive.check_references(folder)
                record.write_bytes(b'[]')
                with self.assertRaises(RuntimeError):
                    archive.check_references(folder)
                record.unlink()
                with self.assertRaises(RuntimeError):
                    archive.check_references(folder)

    def test_only_authenticated_generated_files_may_bypass_reference_scanning(self):
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work).resolve()
            generated = {}
            with patch.object(archive, 'COPIES', {archive.FIRST: (folder,)}):
                for name in ('cold-data.receipt.json', 'cold-data.verified.json', 'cold-data.tar.zst'):
                    item = folder/name
                    item.write_bytes(b'hold')
                    with self.assertRaises(RuntimeError):
                        archive.check_references(folder, generated)
                    generated[item] = hashlib.sha256(b'hold').hexdigest()
                    archive.check_references(folder, generated)
                alias = folder/'alias'
                alias.hardlink_to(item)
                with self.assertRaises(RuntimeError):
                    archive.check_references(folder, generated)
                alias.unlink()
                item.write_bytes(b'changed')
                with self.assertRaises(RuntimeError):
                    archive.check_references(folder, generated)

    def test_external_hold_substrings_cover_operation_only_evidence(self):
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work).resolve()
            for name in ('incidentHold.json', 'pendingLegalHOLD.txt', 'preserveIncident'):
                record = folder/name
                record.write_text(json.dumps({'operation': archive.SECOND}))
                with self.subTest(name=name), self.assertRaises(RuntimeError):
                    archive.check_references(folder)
                record.unlink()

    def test_external_operation_directory_protects_nested_marker(self):
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work).resolve()
            nested = folder/archive.FIRST/'review'
            nested.mkdir(parents=True)
            (nested/'legalHold').touch()
            with self.assertRaises(RuntimeError):
                archive.check_references(folder)

    def test_wide_json_text_still_identifies_held_operations(self):
        import tempfile
        from pathlib import Path
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work).resolve()
            body = json.dumps(dict(legalHold=True, operation=archive.SECOND))
            for encoding in ('utf-16', 'utf-32-be'):
                (folder/'review.json').write_bytes(body.encode(encoding))
                with self.subTest(encoding=encoding), self.assertRaises(RuntimeError):
                    archive.check_references(folder)
