"""Exercise the private terminal comparison at the native PostgreSQL boundary."""
import hashlib
import json
from unittest import TestCase
from unittest.mock import Mock, mock_open, patch

import erp_sms_completed_readback as reader


class Lock:
    fd = 9

    def check(self):
        return 17


class RollbackSQL(TestCase):
    def setUp(self):
        self.database = dict(database='sabalanerp', databaseOid='777', systemIdentifier='999',
                             operator='operator', peerRole='operator', auth='scram', imageSha256=reader.pg.IMAGE_SHA)
        self.observed = dict(self.database, pid=801)
        release = '20261230T010000Z-abcdef0123456789-release'
        session = dict(deploymentId='deploy-' + release, releaseId=release, targetCommit='b'*40,
                       owner='private-owner', leaseToken='c'*64, phase='ROLLBACK_STARTED', bootstrap=False,
                       previousApplicationTopology='erp-only', targetApplicationTopology='erp-only')
        self.checkpoint = dict(id=session['deploymentId'], deploymentId=session['deploymentId'],
                               targetCommit=session['targetCommit'], releaseId=release, checksum='a'*64,
                               captureMethod='PROTECTED_MAINTENANCE_COMPLETE', directCatalogReceiptSha256='d'*64,
                               sourceDatabase=dict(name='sabalanerp', oid='555', systemIdentifier='999'))
        self.notice = ('2026-12-30T01:12:00.000Z', '2026-12-30T01:12:01.000Z', '2026-12-30T01:29:00.000Z')
        self.proof = (dict(holder=201, session=[302, '123.000000', 'postgres', '999']), (13, b'pin'))
        facts = ('2026-12-30T01:00:00.000000Z', 'd'*64, 302, '123.000000')
        self.args = dict(lock=Lock(), guard=lambda: None, holder=Mock(pid=201, **{'poll.return_value': None}),
                         proof=self.proof, observed=self.observed, session=session, facts=facts,
                         checkpoint=self.checkpoint)
        self.enterContext(patch.object(reader, 'InheritedHost', Lock))
        self.enterContext(patch.object(reader, 'observer'))
        self.private = self.enterContext(patch.object(reader, '_private', return_value=self.proof))
        for name, result in [('verify', self.observed), ('preflight', (self.database, 1, 2)), ('process', (801,))]:
            self.enterContext(patch.object(reader.pg, name, return_value=result))
        self.query = self.enterContext(patch.object(reader.pg, 'bounded_query', side_effect=self.respond))

    def respond(self, command):
        data = json.dumps(self.checkpoint).encode()
        return dict(started=self.args['facts'][0], digest=hashlib.sha256(data).hexdigest(),
                    size=len(data), chunk=data.hex())

    def test_rollback_requires_pre_installation_constraints_even_with_558_receipts(self):
        reader._rollback_readback(**self.args, pending_notice=self.notice)
        sql = self.query.call_args.args[0][-1]
        for clause in ('guard_physical_exits_queueTurnId_key', 'manual_outage_exits_queueTurnId_key',
                       'sales_dispatch_invoices_active_trip', 'project_return_item_calculation_unit_check',
                       'project_return_item_calculation_basis_check', 'sales_dispatch_invoices_active_loading_trip',
                       'visitTurnId', 'visitEvidence', 'guardDiscrepancy', 'sms_tracking_activation',
                       'sms_delivery_records', 'pg_get_indexdef', 'indisvalid', 'indisready', 'convalidated'):
            self.assertIn(clause, sql)

    def test_active_lease_requires_exact_renewal_and_both_original_runtime_clients(self):
        actors = (('sabalan-rt-' + '1'*48, 'a'*64), ('sabalan-rt-' + '2'*48, 'b'*64))
        self.assertIsNone(reader._rollback_readback(**self.args, active_expiry=self.notice[2], actors=actors))
        sql = self.query.call_args.args[0][-1]
        for clause in ["d.phase='ROLLBACK_STARTED'", """d."activeKey"='production'""", self.notice[2],
                       'd."completedAt" IS NULL', "interval '30 seconds'", "interval '1200 seconds'",
                       'count(*) = 558', 'rollback-deploy-', 'pg_read_all_stats', actors[0][0], actors[1][0]]:
            self.assertIn(clause, sql)
        with self.assertRaises(RuntimeError):
            reader._rollback_readback(**self.args, active_expiry=self.notice[2], actors=actors[:1])
        self.query.assert_called_once()

    def test_pending_callback_checks_original_rollback_without_reporting_success(self):
        result = reader._rollback_readback(**self.args, pending_notice=self.notice)
        self.assertEqual(result, 'DEPLOYMENT_NOTIFICATION_PENDING')
        sql = self.query.call_args.args[0][-1]
        for clause in ['BEGIN READ ONLY', 'ROLLBACK;', 'oid = 777', 'a.pid = 302', '123.000000',
                       'COMPLETED_WITH_NOTIFICATION_FAILURE', '"errorMessage"=\'ROLLED_BACK\'',
                       'DEPLOYMENT_NOTIFICATION_PENDING', '"activeKey" IS NOT NULL', 'count(*) = 558',
                       'rollback-deploy-', *self.notice]:
            self.assertIn(clause, sql)
        for key in ('owner', 'leaseToken'):
            value = self.args['session'][key]
            self.assertNotIn(value, sql)
            self.assertIn(hashlib.sha256(value.encode()).hexdigest(), sql)

    def terminal(self, pending=False, recovery=False):
        phase = 'COMPLETED_WITH_NOTIFICATION_FAILURE' if pending else 'ROLLED_BACK'
        if recovery:
            phase = 'RECOVERY_REQUIRED'
        requested, finished, expiry = self.notice
        lines = []
        previous = None
        for state, event, at, details in [
            ('MUTATION_STARTED', 'lease-heartbeat', '2026-12-30T01:09:00.001Z', dict(leaseExpiresAt=expiry)),
            ('ROLLBACK_STARTED', 'phase-transition', '2026-12-30T01:10:00.000Z', None),
            ('ROLLBACK_STARTED', 'maintenance-deactivation-requested', requested, None),
            *([('ROLLBACK_STARTED', 'maintenance-activated', '2026-12-30T01:12:00.500Z', None)] if recovery else []),
            (phase, 'deployment-finished', finished, dict(originalResult='ROLLED_BACK') if pending else None),
        ]:
            row = dict(sequence=len(lines)+1, deploymentId=self.args['session']['deploymentId'], at=at,
                       phase=state, event=event, previousHash=previous)
            if details:
                row['details'] = details
            previous = hashlib.sha256(json.dumps(row, separators=(',', ':')).encode()).hexdigest()
            lines.append(json.dumps(dict(row, hash=previous), separators=(',', ':')))
        raw = ('\n'.join(lines)+'\n').encode()
        info = Mock(st_dev=1, st_ino=2, st_size=len(raw), st_ctime_ns=3, st_mtime_ns=4,
                    st_mode=0o100600, st_uid=0, st_nlink=1)
        self.enterContext(patch.object(type(reader.ROOT), 'lstat', return_value=info))
        self.enterContext(patch.object(reader.os, 'O_NOFOLLOW', 0, create=True))
        self.enterContext(patch.object(reader.os, 'O_NONBLOCK', 0, create=True))
        self.enterContext(patch.object(reader.os, 'open', return_value=15))
        self.enterContext(patch.object(reader.os, 'fdopen', mock_open(read_data=raw)))
        self.enterContext(patch.object(reader.os, 'fstat', return_value=info))
        return phase, (1, 2, len(raw), 3, 4), hashlib.sha256(raw).hexdigest()

    def test_recovery_requires_reclosure_under_original_holder(self):
        terminal = self.terminal(recovery=True)
        self.assertIsNone(reader._rollback_readback(**self.args, terminal=terminal))
        sql = self.query.call_args.args[0][-1]
        for clause in ["d.phase='RECOVERY_REQUIRED'", '2026-12-30T01:12:00.500Z', 'a.pid = 302',
                       'count(*) = 558', 'd."activeKey" IS NULL']:
            self.assertIn(clause, sql)
        with self.assertRaises(RuntimeError):
            reader._rollback_readback(**self.args, terminal=('ROLLED_BACK', *terminal[1:]))

    def test_rolled_back_is_bound_to_the_final_rename_and_renewal(self):
        terminal = self.terminal()
        self.assertIsNone(reader._rollback_readback(**self.args, terminal=terminal))
        sql = self.query.call_args.args[0][-1]
        for clause in ["d.phase='ROLLED_BACK'", 'd."errorCode" IS NULL', *self.notice]:
            self.assertIn(clause, sql)
        with self.assertRaises(RuntimeError):
            reader._rollback_readback(**self.args, terminal=(*terminal[:2], 'f'*64))

    def test_pending_notice_can_only_be_rechecked_against_its_own_final_journal(self):
        terminal = self.terminal(pending=True)
        self.assertEqual(reader._rollback_readback(**self.args, terminal=terminal, pending_notice=self.notice),
                         'DEPLOYMENT_NOTIFICATION_PENDING')
        for notice in [None, (self.notice[0], self.notice[0], self.notice[2])]:
            with self.assertRaises(RuntimeError):
                reader._rollback_readback(**self.args, terminal=terminal, pending_notice=notice)
        self.query.assert_called_once()

    def test_refuses_substituted_holder_or_original_database(self):
        self.private.return_value = (self.proof[0], (14, b'pin'))
        with self.assertRaises(RuntimeError):
            reader._rollback_readback(**self.args, pending_notice=self.notice)
        self.private.return_value = self.proof
        self.database['databaseOid'] = self.observed['databaseOid'] = '555'
        with self.assertRaises(RuntimeError):
            reader._rollback_readback(**self.args, pending_notice=self.notice)
        self.query.assert_not_called()

    def test_refuses_replaced_checkpoint_even_with_consistent_digest(self):
        data = json.dumps(dict(self.checkpoint, checksum='f'*64)).encode()
        self.query.side_effect = None
        self.query.return_value = dict(started=self.args['facts'][0], digest=hashlib.sha256(data).hexdigest(),
                                       size=len(data), chunk=data.hex())
        with self.assertRaisesRegex(RuntimeError, '^ERP_SMS_ROLLBACK_READBACK_UNPROVEN$'):
            reader._rollback_readback(**self.args, pending_notice=self.notice)

    def test_holder_loss_during_query_invalidates_comparison(self):
        def lose_holder(command):
            self.args['holder'].poll.return_value = 1
            return self.respond(command)
        self.query.side_effect = lose_holder
        with self.assertRaises(RuntimeError):
            reader._rollback_readback(**self.args, pending_notice=self.notice)


class TerminalScope(TestCase):
    def exercise(self, pending=False, replaced=False):
        from contextlib import contextmanager
        import erp_sms_finish_journal as journal
        args = dict.fromkeys(('lock', 'holder', 'proof', 'observed', 'facts', 'checkpoint', 'deadline'))
        session = dict(phase='ROLLBACK_STARTED')
        reports = Mock(return_value=None)
        callback = reader._restored_terminal(**args, guard=lambda: None, session=session,
            reports=reports, actors=(('worker', 'a'), ('api', 'b')), health=Mock(), history=lambda phase: (session, 1, 2))

        @contextmanager
        def scope(**kwargs):
            def after(check):
                if replaced:
                    reports.side_effect = RuntimeError('report replaced')
                if pending:
                    self.assertEqual(check(1, 2, 3), 'DEPLOYMENT_NOTIFICATION_PENDING')
                return ('COMPLETED_WITH_NOTIFICATION_FAILURE' if pending else 'ROLLED_BACK', 1, 2)
            yield None, None, after, lambda: 'expiry'

        verdict = 'DEPLOYMENT_NOTIFICATION_PENDING' if pending else None
        with patch.object(journal, '_rollback_finish_journal', scope), patch.object(
                reader, '_rollback_readback', return_value=verdict) as compare:
            with callback() as (_, _, finish, active):
                compare.return_value = None
                active()
                self.assertEqual(compare.call_args.kwargs['active_expiry'], 'expiry')
                compare.reset_mock()
                compare.return_value = verdict
                finish()
                self.assertEqual(compare.call_count, 2 if pending else 1)
            with self.assertRaises(Exception), callback():
                self.fail('replayed')

    def test_terminal_scope(self):
        self.exercise()
        with self.assertRaisesRegex(RuntimeError, 'NOTIFICATION_PENDING'):
            self.exercise(pending=True)
        with self.assertRaisesRegex(RuntimeError, 'report replaced'):
            self.exercise(replaced=True)
