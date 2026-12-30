"""Pure checks for PC03 ownership and terminal evidence. No database or host actions."""
import hashlib
import unittest
from unittest.mock import patch

import erp_pc03_session as pc


class Pc03SessionTests(unittest.TestCase):
    def setUp(self):
        self.release = '20260504T120000Z-0123456789abcdef-release'
        self.operation = 'deploy-pc03-' + 'a'*32
        self.scope = dict(deploymentId=self.operation, releaseId=self.release, targetCommit='b'*40,
                          purpose='biometric-pc03', owner='biometric-pc03', phase='LEASE_ACQUIRED',
                          bindingSha256='c'*64, archiveSha256='d'*64, maintenanceSha256='e'*64,
                          approvalSha256='f'*64, databaseOid='80', systemIdentifier='91')
        self.token = '1'*64

    def test_sql_binds_original_exclusive_holder_and_prevents_replacement_or_token_disclosure(self):
        for action in ('acquire', 'heartbeat', 'finish', 'readback'):
            kwargs = {} if action == 'acquire' else dict(token=self.token)
            if action in ('finish', 'readback'):
                kwargs.update(expires=1800999999000, receipt='2'*64)
            sql = pc._statement(self.scope, action, 'PINNED_HOLDER', **kwargs)
            self.assertIn('PINNED_HOLDER', sql)
            self.assertIn('deploy-'+self.release, sql)
            self.assertIn(self.operation, sql)
            self.assertIn('original.phase=\'COMPLETED\'', sql)
            self.assertIn('NOT EXISTS', sql)
            self.assertNotIn(self.token, sql)
            self.assertNotIn('ON CONFLICT', sql)
            if action != 'acquire':
                self.assertIn(hashlib.sha256(self.token.encode()).hexdigest(), sql)
                self.assertIn('biometric-pc03', sql)
            if action == 'readback':
                self.assertNotIn('UPDATE ', sql)
                self.assertIn('completedAt', sql)
        for change in (dict(deploymentId='deploy-'+self.release), dict(purpose='release'),
                       dict(releaseId='bad'), dict(targetCommit='bad'), dict(owner='operator')):
            with self.assertRaises(Exception):
                pc._statement({**self.scope, **change}, 'acquire', 'PINNED_HOLDER')

    def test_denial_erases_frame_without_acquiring_an_advisory(self):
        frame = bytearray(b'private')
        with patch.object(pc, 'NativeAdvisory') as advisory:
            with self.assertRaisesRegex(RuntimeError, '^ERP_PC03_SESSION_HOLD$'):
                pc.register_pc03(release_id=self.release, target_commit='b'*40, maintenance_sha256='e'*64,
                                 archive_sha256='d'*64, binding_sha256='c'*64, approval_sha256='f'*64,
                                 frame=frame, operator_commit='9'*40, guard=lambda:False, review=lambda *_:False)
            advisory.assert_not_called()
        self.assertEqual(frame, bytearray(len(frame)))

    def test_terminal_requires_exact_new_operation_chain_and_preparation(self):
        suffix = []
        anchor = '3'*64
        details = dict(operationId='4'*64, actor=self.scope['owner'], releaseId=self.release, previous='5'*64,
                       workstationId='SABALAN-ACCOUNTING-PC03', action='add')
        for n,event in enumerate(('started','stored','protected','stored','prepared','completed')):
            item = dict(details)
            if n:
                item['reference'] = ('6' if n<3 else '7')*64
            if event == 'stored':
                item['phase'] = 'current' if n==1 else 'proposed'
            row = dict(sequence=8+n, event=event, phase='BIOMETRIC_REGISTRY', deploymentId=self.operation,
                       previousHash=anchor, details=item)
            anchor = pc._sha(pc._encode(row))
            suffix.append({**row,'hash':anchor})
        prepared = dict(generation=2, previous='5'*64, reference='7'*64, operationId='4'*64, journalAnchor=suffix[4]['hash'])
        current = dict(generation=2,recoveryReference='7'*64)
        def verify(rows=suffix,pin=prepared,pointer=current):
            raw = b''.join(pc._encode(r)+b'\n' for r in rows)
            return pc._terminal(self.scope, '3'*64, '5'*64, raw, pin, pointer)
        self.assertEqual(verify()['journalAnchor'], anchor)
        for rows in [suffix[:-1],suffix+suffix, [{**suffix[0], 'event':'denied'},*suffix[1:]]]:
            with self.assertRaises(Exception):
                verify(rows)
        for key in prepared:
            with self.assertRaises(Exception):
                verify(pin={**prepared,key:'8'*64})
        with self.assertRaises(Exception):
            verify(pointer={**current,'generation':1})


if __name__ == '__main__':
    unittest.main()
