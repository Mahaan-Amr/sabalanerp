import os
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import archive_nginx_pin as custody


def encode(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()


class Custody(unittest.TestCase):
    def setUp(self):
        if os.name == 'nt':
            self.enterContext(patch('stat.S_IMODE', return_value=0o600))
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.state = root / '.deploy-state'
        self.state.mkdir()
        reports = root / 'reports/deploy'
        reports.mkdir(parents=True)
        self.directory = root / 'runtime'
        self.directory.mkdir()
        previous = dict(activeSha256=custody.ACTIVE, release=dict(commit='a' * 40),
                        fleet=dict(nginx=dict(container='1' * 64, image='sha256:' + 'b' * 64)))
        self.raw = encode(previous)
        self.armed = self.state / ('runtime-' + custody.ACTIVE + '.json')
        self.armed.write_bytes(self.raw)
        self.current = json.loads(self.raw)
        self.current['fleet']['nginx']['container'] = '2' * 64
        self.host = Mock()
        self.host.owner.read_state.side_effect = lambda path: (json.loads(path.read_bytes()), path.read_bytes())
        self.host.owner.encode = encode
        self.host.observe.return_value = (self.current, self.directory, 42)
        self.host.docker.return_value = ('2' * 64 + '\n').encode()
        operation = custody.OPERATION
        self.report = reports / (operation + '.previous.json')
        self.journal = reports / (operation + '.journal.jsonl')
        self.report.write_bytes(encode(dict(
            format='sabalan-deployment-report', version=2, mode='PREVIOUS_UNCHANGED',
            applicationTopology='erp-only', deploymentId=operation, releaseId=operation[7:],
            targetCommit='a' * 40, gates=[dict(name=name, passed=True) for name in custody.GATES])))
        self.journal.write_bytes(b''.join(encode(dict(sequence=i, phase=phase, event=event,
                                                     deploymentId=operation))
                                         for i, (phase, event) in enumerate(custody.EVENTS, 1)))
        for path in [self.armed, self.report, self.journal]:
            path.chmod(0o600)
        for key, raw in [('PREVIOUS', self.raw), ('CURRENT', encode(self.current)),
                         ('REPORT', self.report.read_bytes()), ('JOURNAL', self.journal.read_bytes())]:
            self.enterContext(patch.object(custody, key, hashlib.sha256(raw).hexdigest()))

    def test_only_archives_original_bytes_and_leaves_unarmed(self):
        archive = custody.archive(self.state, self.host)
        self.assertEqual(archive.read_bytes(), self.raw)
        self.assertFalse(self.armed.exists())
        self.assertEqual(self.host.observe.call_count, 2)
        self.host.sync.assert_called_with(self.state)



    def refused(self):
        with self.assertRaises(ValueError):
            custody.archive(self.state, self.host)
        self.assertEqual(self.armed.read_bytes(), self.raw)

    def test_pending_recovery(self):
        (self.state / ('runtime-pending-' + custody.ACTIVE + '.json')).touch()
        self.refused()

    def test_old_stopped_container_or_missing_positive_inventory(self):
        for inventory in [b'', b'unknown', ('1' * 64 + '\n' + '2' * 64).encode()]:
            self.host.docker.return_value = inventory
            self.refused()

    def test_image_drift_even_if_reviewed(self):
        self.current['fleet']['nginx']['image'] = 'sha256:' + 'c' * 64
        with patch.object(custody, 'CURRENT', hashlib.sha256(encode(self.current)).hexdigest()):
            self.refused()

    def test_second_sample_pid_drift(self):
        self.host.observe.side_effect = [(self.current, self.directory, pid) for pid in (42, 43)]
        self.refused()

    def test_missing_authority_or_changed_digest(self):
        for key in ['CURRENT', 'PREVIOUS', 'JOURNAL', 'REPORT']:
            with patch.object(custody, key, '0' * 64):
                self.refused()

    def test_gate_failure_even_with_matching_hash(self):
        report = json.loads(self.report.read_bytes())
        report['gates'][0]['passed'] = False
        self.report.write_bytes(encode(report))
        with patch.object(custody, 'REPORT', hashlib.sha256(encode(report)).hexdigest()):
            self.refused()

    def test_wrong_abort_even_with_matching_hash(self):
        changed = self.journal.read_bytes().replace(b'ABORTED', b'COMPLETED')
        self.journal.write_bytes(changed)
        with patch.object(custody, 'JOURNAL', hashlib.sha256(changed).hexdigest()):
            self.refused()


    def test_closed_recovery_marker(self):
        (self.directory / 'runtime-recovery-closed.json').touch()
        self.refused()
