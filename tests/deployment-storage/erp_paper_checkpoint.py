from pathlib import Path
import ast
import hashlib
import unittest
from types import SimpleNamespace
import subprocess

ROOT = Path(__file__).resolve().parents[2]
BASE = 'c7cc8358d2a742f1d1623508d14060eabdbc0585'
GREEN = '0607764cfee13baed3ee7638acd966e5e711daaf'

def query(online, target=BASE):
    src = ast.parse((ROOT/'deploy/scripts/erp_native_checkpoint.py').read_bytes())
    src.body = [n for n in src.body if isinstance(n, (ast.Assign, ast.FunctionDef))]
    import re
    identity = dict(database='sabalanerp', auth='scram', operator='reader', peerRole='reader',
                    databaseOid='1', systemIdentifier='2')
    sql = []
    def capture(args):
        sql.append(args[-1])
        return identity.copy()
    def require(ok, message):
        if not ok:
            raise ValueError(message)
    pg = SimpleNamespace(verify=lambda: identity, bounded_query=capture, require=require,
                         SOCKET='socket', BASE='base', PSQL='psql')
    scope = dict(pg=pg, _lock=lambda: 1, re=re, hashlib=hashlib)
    exec(compile(src, 'checkpoint', 'exec'), scope)
    authority = dict(deploymentId='deploy-offline', releaseId='offline', targetCommit=target)
    if online:
        authority['holder']='sabalan-lock-edge-'+'a'*32
    else:
        authority['leaseToken']='offline'
    scope['read_checkpoint'](authority)
    return sql[0], scope

class ReceiptBinding(unittest.TestCase):
    def test_receipt_subqueries_have_no_out_of_scope_alias(self):
        for online in (True,False):
            sql, env = query(online)
            projection = sql.split('FROM public.deployment_operations d CROSS JOIN')[0]
            self.assertNotIn('required.name',projection)
            for name in ('READER','PAPER'):
                self.assertIn("migration_name='"+env[name]+"'",projection)
            self.assertIn('BEGIN READ ONLY',sql)
            self.assertIn('dispatch_delivery_paper_confirmation_evidence',sql)
            self.assertIn('dispatch_delivery_receipt_admission_block',sql)
            self.assertIn('pg_get_expr(k.conbin',sql)
            self.assertIn('count(DISTINCT migration_name) = 558',sql)
    def test_no_checkpoint_authority_for_predecessor_or_uninstalled_green(self):
        for target in ('d641446529dbdae284727b0f813492dc1ef17e1b', GREEN):
            for online in (False, True):
                with self.assertRaisesRegex(ValueError, 'wrong paper base'):
                    query(online, target)

    def test_both_published_trees_match_the_pinned_ledger(self):
        sql, env = query(True)
        def git(*args):
            return subprocess.check_output(['git','--no-replace-objects',*args],cwd=ROOT)
        for commit in (BASE,GREEN):
            self.assertEqual(git('rev-parse',commit+':backend/prisma/migrations').strip(),
                             b'd1a3acc81eb383cfee766828322105fbe403368a')
        self.assertIn(env['LEDGER_SHA256'],sql)
        self.assertEqual(env['LEDGER_SHA256'],'10c11e96e950fe14640bbadd075ac51dfb1c261cf2bc2d4c01d74766df9b69d6')
        raw=git('show',BASE+':backend/prisma/migrations/'+env['PAPER']+'/migration.sql')
        self.assertEqual(hashlib.sha256(raw).hexdigest(),env['PAPER_SHA256'])
        self.assertIn(env['PAPER_SHA256'],sql)

if __name__ == '__main__':
    unittest.main()
