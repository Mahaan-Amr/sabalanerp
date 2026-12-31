"""Read-only observations for an authenticated installation receipt."""
from unittest import TestCase

from erp_sms_return import sms_return_observation


class InstallationCatalog(TestCase):
    def test_grouped_departures_bind_the_full_history_without_granting_admission(self):
        activation = '1798755000123000'
        ledger = dict(count=561, sha256='9658ba17597e635e2648b6c81ce4185cf6513dbf10aeddde87b5cb77fdb0ff22')
        row = dict(ledger=ledger, smsActivationMicros=activation)
        self.assertEqual(sms_return_observation(row, activation_micros=activation),
                         dict(row, productionAdmission=False, rollbackAllowed=False, workerStartAllowed=False))
        for wrong in (dict(ledger, count=560), dict(ledger, count=561.0), dict(ledger, sha256='a'*64),
                      dict(ledger, sha256='5535053d0dc2a441ef523e00abb8100cf9033eeec4ea56c193b1922af930a1a4')):
            with self.subTest(ledger=wrong), self.assertRaises(ValueError):
                sms_return_observation(dict(row, ledger=wrong), activation_micros=activation)
        with self.assertRaises(ValueError):
            sms_return_observation(row, activation_micros='1798755000124000')

    def test_completed_catalog_bounds_all_three_receipts_to_the_installation(self):
        from erp_sms_return import sms_return_catalog_sql
        identity = dict(database='sabalanerp', operator='operator', peerRole='operator', auth='scram',
                        databaseOid='777', systemIdentifier='999')
        sql = sms_return_catalog_sql(identity, deployment_id='deploy-original', target_commit='b'*40,
                                     receipt_sha256='a'*64, activation_micros='1798755000123000')
        for clause in ('h.total=561', 'h.total=560', 'h.total=559',
                       '9658ba17597e635e2648b6c81ce4185cf6513dbf10aeddde87b5cb77fdb0ff22',
                       '20261230160000_multiple_loadings_per_admission',
                       'sales_dispatch_invoices_active_loading_trip', 'manual_outage_exits_queueTurnId_key',
                       'loadingsReceiptSha256', "NOT (m.logs::jsonb ? 'loadingsReceiptSha256')",
                       'measurementReceiptSha256', 'original."completedAt"', 'original."startedAt"',
                       'm.rolled_back_at IS NULL', 'h.names=h.total', 'transaction_read_only'):
            self.assertIn(clause, sql)
        # PostgreSQL resolves regclass literals even on an unused OR arm.
        for removed in ('"manual_outage_exits_queueTurnId_key"', '"guard_physical_exits_queueTurnId_key"',
                        'sales_dispatch_invoices_active_trip'):
            self.assertNotIn(f"'public.{removed}'::regclass", sql)
