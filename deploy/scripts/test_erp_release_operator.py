import unittest

from erp_release_operator import successor_receipt


class Release(unittest.TestCase):
    def test_retirement_keeps_return_bound_to_current_publication(self):
        from erp_release_operator import next_action, transition_heads
        rows=[('initial','blue',False),('after','green',False),('retired','green',True)]
        history=transition_heads(rows,'green')
        self.assertEqual(next_action('return',history,'initial','retired'),'rollback')
        self.assertEqual(next_action('retire',history,'initial','retired'),'retire-slot')
        self.assertEqual(next_action('return',transition_heads(rows+[('back','blue',False)],'green'),
                                     'initial','retired'),'observe-rollback')
        for bad in [rows+[('unexpected','green',False)],rows[:2]+[('bad','blue',True)]]:
            with self.assertRaises(ValueError):
                transition_heads(bad,'green')

    def test_return_without_ack_requires_identical_prepublication_arm(self):
        from erp_release_operator import return_anchor
        prior = dict(release=dict(erpEdge=dict(head='before'), operation='worker'),fleet=dict(api='exact'))
        observed = dict(prior, release=dict(prior['release'],erpEdge=dict(head='after')))
        self.assertEqual(return_anchor(observed,['before','after']),prior)
        self.assertEqual(observed['release']['erpEdge']['head'],'after')
        with self.assertRaises(ValueError):
            return_anchor(observed,['before','wrong'])

    def test_rollback_gate_report_must_bind_exact_same_build_and_checkpoint(self):
        import runpy
        from pathlib import Path
        host = runpy.run_path(str(Path(__file__).with_name('same-release-host.py')))
        verify = host['verify_rollback_report']
        row = dict(id='deploy-x',release='x',checksum='a'*64)
        names = host['REQUIRED_GATES'] - {'migration-history','contract-financial-evidence','shipment-statement-runtime-state'}
        report = dict(format='sabalan-deployment-report', version=2, applicationTopology='erp-only',
                      mode='ROLLBACK',deploymentId='deploy-x',releaseId='x',targetCommit='f'*40,
                      gates=[dict(name=n,passed=True,details=dict(checksum='a'*64,remoteReadBack=True,releaseId='x')) for n in names])
        verify(row,report,'f'*40)
        for change in (dict(mode='RELEASE'),dict(targetCommit='1'*40),dict(gates=report['gates'][1:]),
                       dict(gates=[dict(g,passed=False) for g in report['gates']])):
            with self.assertRaises(RuntimeError):
                verify(row,dict(report,**change),'f'*40)
        with self.assertRaises(RuntimeError):
            verify(dict(row,checksum='b'*64),report,'f'*40)

    def test_only_reviewed_unknown_set_can_follow_same_worker_and_database(self):
        digest = '2'*64
        previous = dict(operation='deploy-a', release='a', commit='a'*40, system='77', oid='123',
                        backendImage='sha256:'+'1'*64, heldBuyerSms=dict(count=3, sha256=digest),
                        native={'enrollmentSha256': '3'*64})
        observed = dict(previous, operation='deploy-b', release='b')
        approved = dict(previous, format='sabalan-buyer-sms-hold/v1',
                        unknownExcludedFromWorkerAndDirectSend=True, preserveForReconciliation=True)
        self.assertEqual(successor_receipt(approved, observed, digest), dict(approved, operation='deploy-b', release='b'))
        for change in (dict(backendImage='sha256:'+'4'*64), dict(heldBuyerSms=dict(count=3, sha256='4'*64)),
                       dict(oid='234'), dict(system='99'), dict(heldBuyerSms=dict(count=2, sha256=digest))):
            with self.assertRaises(ValueError):
                successor_receipt(approved, dict(observed, **change), digest)

    def test_disconnect_after_publication_or_automatic_return_never_replays_promotion(self):
        from erp_release_operator import next_action
        self.assertEqual(next_action('release', ['before'], 'before', None), 'promote')
        self.assertEqual(next_action('release', ['before','after'], 'before', None), 'observe')
        self.assertEqual(next_action('release', ['before','after','back'], 'before', None), 'observe-rollback')
        self.assertEqual(next_action('return', ['before','after'], 'before', 'after'), 'rollback')
        self.assertEqual(next_action('return', ['before','after','back'], 'before', 'after'), 'observe-rollback')
        for action, heads, expected in [('return',['before','after'],'wrong'), ('release',['unknown'],None),
                                        ('observe',['before','after'],'before')]:
            with self.assertRaises(ValueError):
                next_action(action, heads, 'before', expected)

    def test_policy_binds_only_reviewed_mount_and_retains_original_approvals(self):
        from erp_release_operator import successor_policy
        prior = dict(format='sabalan-erp-edge-recovery/v1', operations='a'*40, observerTreeSha256='1'*64,
                     bootstrap='2'*64, promote='3'*64)
        plan = dict(operations='b'*40, treeSha256='4'*64, qualification='5'*64)
        paired = dict(plan,format='sabalan-erp-edge-refresh-review/v2',candidate='c'*40)
        split = successor_policy(prior,paired,plan['operations'])
        self.assertEqual(split['qualifications'],{'c'*40:plan['qualification']})
        self.assertEqual(split['observer'],plan['operations'])
        self.assertEqual(split['mounted'],plan['operations'])
        for bad in [dict(paired,candidate=plan['operations']),dict(paired,candidate='bad'),
                    dict(paired,format='sabalan-erp-edge-refresh-review/v1')]:
            with self.assertRaises(ValueError):
                successor_policy(prior,bad,plan['operations'])
        policy = successor_policy(prior, plan, plan['operations'])
        self.assertEqual(policy, dict(prior, format='sabalan-erp-edge-recovery/v2', observer='b'*40,
                                      observerSha256='4'*64, mounted='b'*40, mountedSha256='4'*64,
                                      qualifications={'b'*40: '5'*64}))
        follow = dict(plan,operations='d'*40,qualification='6'*64)
        promoted = successor_policy(policy,follow,policy['mounted'])
        self.assertEqual(promoted,dict(policy,qualifications={'b'*40:'5'*64,'d'*40:'6'*64}))
        for invalid in [dict(follow,treeSha256='7'*64),dict(follow,operations='b'*40)]:
            with self.assertRaises(ValueError):
                successor_policy(policy,invalid,policy['mounted'])
        self.assertEqual(successor_policy(prior, plan, prior['operations'])['mounted'], prior['operations'])
        with self.assertRaises(ValueError):
            successor_policy(prior, plan, 'c'*40)
