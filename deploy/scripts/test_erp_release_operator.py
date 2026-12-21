import unittest

from erp_release_operator import successor_receipt


class Release(unittest.TestCase):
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
        policy = successor_policy(prior, plan, plan['operations'])
        self.assertEqual(policy, dict(prior, format='sabalan-erp-edge-recovery/v2', observer='b'*40,
                                      observerSha256='4'*64, mounted='b'*40, mountedSha256='4'*64,
                                      qualifications={'b'*40: '5'*64}))
        self.assertEqual(successor_policy(prior, plan, prior['operations'])['mounted'], prior['operations'])
        with self.assertRaises(ValueError):
            successor_policy(prior, plan, 'c'*40)
