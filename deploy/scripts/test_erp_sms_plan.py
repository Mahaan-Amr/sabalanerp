"""Check the native plan at the child process output boundary, without Docker."""
import json
from subprocess import CompletedProcess
from unittest import TestCase

from erp_sms_plan import validate_native_plan


class NativePlan(TestCase):
    def test_only_the_reviewed_three_additions_are_accepted(self):
        target = 'a' * 40
        pending = ['20261228131500_project_return_measurement_modes',
                   '20261228170000_sms_tracking', '20261230160000_multiple_loadings_per_admission']
        plan = dict(migration=pending[1], sqlSha256='67eb830d856e7bd55345c758eb631970d611086a93bbabe7d0663f47e5a49dfa',
                    before='10c11e96e950fe14640bbadd075ac51dfb1c261cf2bc2d4c01d74766df9b69d6',
                    after='9658ba17597e635e2648b6c81ce4185cf6513dbf10aeddde87b5cb77fdb0ff22',
                    pending=pending, productionAdmission=False, maintenanceRequired=True)

        def validate(**changes):
            raw = json.dumps(dict(plan, **changes), separators=(',', ':')) + '\n'
            return validate_native_plan(CompletedProcess([], 0, raw.encode(), b''), target)

        self.assertEqual(validate(), dict(candidate=target, before=558, after=561, pending=pending,
                                          productionAdmission=False, maintenanceRequired=True))
        for changes in (dict(pending=pending[:-1]), dict(pending=pending[::-1]), dict(after='0'*64),
                        dict(productionAdmission=True), dict(maintenanceRequired=False)):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                validate(**changes)

    def test_native_return_query_requires_the_linked_receipt_and_replacement_schema(self):
        from erp_native_checkpoint import loadings_return_sql

        sql = loadings_return_sql()
        for required in ('20261230160000_multiple_loadings_per_admission',
                         '26447b978b3bde7c18a32882d07b2ca9feb54a240e10c23c66e97cae028c1213',
                         'measurementReceiptSha256', 'loadingsReceiptSha256', 'catalogDatabase',
                         'sales_dispatch_invoices_active_loading_trip', 'sales_dispatch_invoices_active_trip',
                         'guard_physical_exits_queueTurnId_idx', 'manual_outage_exits_queueTurnId_idx',
                         'logistics_loadings_visitTurnId_idx', 'logistics_loadings_visitTurnId_fkey',
                         'addingLoading', 'visitVersion', 'deliveryOrder', 'visitEvidence', 'guardDiscrepancy'):
            self.assertIn(required, sql)
