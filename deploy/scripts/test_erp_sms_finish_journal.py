"""Exercise the finish observer against a simulated host and chained journal."""
from contextlib import nullcontext
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import stat
import time
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

import erp_sms_reclose_journal as reclose
import erp_sms_finish_journal as journal
import erp_sms_pre_stage_history as history


class Lock:
    fd = 9

    def check(self):
        return 17


def encoded(value):
    return json.dumps(value, separators=(',', ':')).encode()


def digest(value):
    return hashlib.sha256(encoded(value)).hexdigest()


class RollbackJournal(unittest.TestCase):
    def setUp(self):
        self.raw = b''
        self.sequence, self.previous = 0, None
        self.finished = False
        self.inode = 21
        self.now = datetime.now(timezone.utc)
        self.at = self.iso(self.now - timedelta(seconds=2))
        self.expiry = self.iso(self.now + timedelta(seconds=1198))
        release = '20261230T100000Z-' + 'a'*16 + '-release'
        operation = 'deploy-' + release
        image = 'sha256:' + 'b'*64
        roles = dict.fromkeys(('backend', 'frontend', 'nginx', 'postgres'), image)
        self.api = 'backend-api-'+'e'*48
        candidate = 'sha256:'+'f'*64
        content = dict(applicationCommit='a'*40, images=dict(backend=dict(image=candidate)),
                       target=dict(composeFile='docker-compose.prod.yml', qaPlanSha256=None))
        images = dict(format='sabalan-maintenance-image-binding/v2', planSha256='c'*64, content=content)
        self.session = dict(deploymentId=operation, releaseId=release, phase='MUTATION_STARTED', bootstrap=False,
                            leaseToken='d'*64, targetCommit='a'*40, previousApplicationTopology='erp-only',
                            targetApplicationTopology='erp-only', maintenanceImages=images,
                            customerChequeQualification={}, rollbackReleaseSet=roles, controlImage=candidate)
        self.append('PREFLIGHT', 'deployment-prepared', dict(maintenanceImages=images, customerChequeQualification={}))
        self.append('LEASE_ACQUIRED', 'database-lease-acquired')
        self.append('MAINTENANCE_REQUESTED')
        self.beat('MAINTENANCE_REQUESTED')
        self.append('MAINTENANCE_REQUESTED', 'maintenance-activated')
        self.append('TRAFFIC_BLOCKED')
        self.beat('TRAFFIC_BLOCKED')
        inventory = dict(format='sabalan-biometric-reader-inventory/v1', deploymentId=operation, releaseId=release,
                         targetCommit='a'*40, heartbeat=self.previous, maintenanceSha256='c'*64,
                         rollbackReleaseSetSha256=digest(list(roles.items())), candidateBackend=candidate,
                         previousBackend=image, carriers=[dict(id='1'*64, service='backend', image=image,
                            mountsSha256='7'*64), dict(id='2'*64, service=self.api,
                            image='sha256:'+'c'*64, mountsSha256='8'*64)])
        self.append('TRAFFIC_BLOCKED', 'biometric-reader-inventory', dict(inventory=inventory,
                    inventorySha256=digest(inventory), rollbackInventory='e'*64, independentReadback='1'*64))
        self.beat('TRAFFIC_BLOCKED')
        self.append('TRAFFIC_BLOCKED', 'biometric-readers-drained', dict(heartbeat=self.previous,
                    inventorySha256=digest(inventory), rollbackInventory='e'*64, terminalClaims=['2'*64,'3'*64],
                    descendantClosureSha256='3'*64, sqlQuietSha256='4'*64, independentReadback='5'*64))
        self.append('SERVICES_DRAINED')
        self.append('LOCAL_CHECKPOINT_VERIFIED')
        self.append('REMOTE_CHECKPOINT_VERIFIED')
        self.beat('REMOTE_CHECKPOINT_VERIFIED')
        self.append('REMOTE_CHECKPOINT_VERIFIED', 'biometric-installation-prepared',
                    dict(format='sabalan-biometric-installation/v1', releaseId=release, targetCommit='a'*40,
                         legacyCheckpoint='6'*64, rollbackInventory='e'*64, independentReadback='7'*64))
        self.append('MUTATION_STARTED')
        self.beat('MUTATION_STARTED')
        self.lock = Lock()
        self.current = self.session
        self.stamp = ((1, 2), b'active')

        def named(path):
            if path == reclose._DIRECTORY:
                return self.info()
            if path.name != (operation + '.journal.jsonl' if self.finished else 'active-deployment.jsonl'):
                raise FileNotFoundError
            return self.info()

        host_os = Mock(getpid=lambda: 23, geteuid=lambda: 0, getegid=lambda: 0, O_RDONLY=0, O_NOFOLLOW=1,
                       O_NONBLOCK=2, pread=lambda *_: self.raw, fstat=lambda _: self.info())
        host_os.path.samestat.side_effect = lambda a, b: a.st_ino == b.st_ino
        def stream(*args):
            result = Mock(read=lambda *_: self.raw, fileno=lambda: 5)
            return nullcontext(result)
        host_os.fdopen.side_effect = stream
        self.enterContext(patch.object(Path, 'lstat', named))
        for module in (history, journal):
            self.enterContext(patch.multiple(module, ROOT=Path.cwd(), InheritedHost=Lock, observer=Mock(),
                              os=host_os, _private=lambda *_: (self.current, self.stamp)))

    def info(self):
        return SimpleNamespace(st_mode=stat.S_IFREG | 0o600, st_uid=0, st_nlink=1, st_size=len(self.raw),
                               st_dev=1, st_ino=self.inode, st_ctime_ns=self.sequence, st_mtime_ns=self.sequence)

    @staticmethod
    def iso(value):
        return value.isoformat(timespec='milliseconds').replace('+00:00', 'Z')

    def append(self, phase, event='phase-transition', details=None):
        self.sequence += 1
        row = dict(sequence=self.sequence, at=self.at, deploymentId=self.session['deploymentId'],
                   phase=phase, event=event, previousHash=self.previous)
        if details is not None:
            row['details'] = details
        self.previous = row['hash'] = digest(row)
        self.raw += encoded(row) + b'\n'

    def beat(self, phase):
        self.append(phase, 'lease-heartbeat', dict(leaseExpiresAt=self.expiry))

    def observe(self):
        check = history._pre_stage_history(lock=self.lock, session=self.session)
        self.current = dict(self.session, phase='ROLLBACK_STARTED')
        self.stamp = ((1, 3), b'rollback')
        self.append('ROLLBACK_STARTED')
        cut = check('ROLLBACK_STARTED')
        return journal._rollback_finish_journal(lock=self.lock, rollback_cut=cut,
                                                guard=lambda: None, deadline=time.monotonic()+300)

    def append_legacy(self, inventory, states, corrupt=False):
        phase = 'MUTATION_STARTED'
        facts, readers, events = [], [], []
        common = dict(decision='a'*64, reference='b'*64, inventorySha256=digest(inventory))
        for index, state in enumerate(states):
            old = inventory['carriers'][index]
            cid = str(3+index)*64 if state == 'created' else None
            if state == 'exited':
                facts.append([old['service'],old['id'],False,self.at])
                continue
            if cid:
                facts.append([old['service'],cid,True,'0001-01-01T00:00:00Z'])
            readers.append(dict(service=old['service'],previousId=old['id'],image=old['image'],
                            mountsSha256=old['mountsSha256'],state=state,observedId=cid,configHash='d'*64))
            events.append(dict(common, service=old['service'], previousId=old['id'],id=str(5+index)*64,configHash='d'*64))
        reason = ('API_CENSUS_GAP' if states[1]=='census-gap' else 'WORKER_CENSUS_GAP' if states[0]=='census-gap'
                  else 'API_CREATED_PEER_EXITED' if states[0]=='exited' else 'PAIR_CREATED')
        prior = dict(common,definitionSha256='c'*64,facts=facts,reason='BIOMETRIC_ENROLLMENT_'+reason+'_HOLD')
        plan = dict(inventorySha256=digest(inventory),decision=common['decision'],reference=common['reference'],readers=readers)
        self.append(phase,'biometric-legacy-restore-prepared',dict(prior=prior,planSha256=digest(plan)))
        for event in events:
            if corrupt:
                event['id'] = '4'*64
            self.append(phase,'biometric-legacy-reader-created',event)

    def test_early_return_checks_the_same_prefix_through_terminal_rollback(self):
        guard = history._pre_stage_history(lock=self.lock, session=self.session)
        inventory, accept = guard.early(lambda: self.beat('MUTATION_STARTED') or True)
        self.append_legacy(inventory, ('created','created'))
        suffix, check = accept()
        self.assertEqual(len(suffix), 3)
        check('MUTATION_STARTED')
        self.assertRaises(ValueError,accept)
        self.current = dict(self.session, phase='ROLLBACK_STARTED')
        self.stamp = ((1, 3), b'rollback')
        self.append('ROLLBACK_STARTED')
        cut = check('ROLLBACK_STARTED')
        with journal._rollback_finish_journal(lock=self.lock, rollback_cut=cut, guard=lambda: None,
                deadline=time.monotonic()+300) as (off, before, after, expiry):
            self.assertEqual(expiry(), self.expiry)
            self.at = self.iso(datetime.now(timezone.utc))
            self.append('ROLLBACK_STARTED','maintenance-deactivation-requested')
            off()
            before('ROLLED_BACK')
            self.at = self.iso(datetime.now(timezone.utc))
            self.append('ROLLED_BACK','deployment-finished')
            self.finished = True
            self.assertEqual(after(self.fail)[0],'ROLLED_BACK')

    def test_early_return_requires_fresh_heartbeat(self):
        guard = history._pre_stage_history(lock=self.lock, session=self.session)
        with self.assertRaises((ValueError,RuntimeError)):
            guard.early(lambda: True)

    def test_early_return_refuses_completion_before_renewing(self):
        guard = history._pre_stage_history(lock=self.lock, session=self.session)
        self.append('MUTATION_STARTED','biometric-installation-completed',dict(generation=1))
        self.beat('MUTATION_STARTED')
        renew = Mock()
        self.assertRaises(ValueError,guard.early,renew)
        renew.assert_not_called()

    def test_early_return_rejects_reuse_of_staged_id(self):
        guard = history._pre_stage_history(lock=self.lock, session=self.session)
        inventory, accept = guard.early(lambda: self.beat('MUTATION_STARTED') or True)
        self.append_legacy(inventory, ('exited','created'), corrupt=True)
        self.assertRaises(ValueError,accept)

    def test_legacy_journal_covers_api_first_gaps(self):
        for states in [('exited','census-gap'),('exited','created'),('census-gap','created')]:
            with self.subTest(states=states):
                baseline = self.raw,self.sequence,self.previous
                guard = history._pre_stage_history(lock=self.lock, session=self.session)
                inventory, accept = guard.early(lambda: self.beat('MUTATION_STARTED') or True)
                self.append_legacy(inventory,states)
                suffix, check = accept()
                self.assertEqual(len(suffix),3-states.count('exited'))
                check('MUTATION_STARTED')
                self.raw,self.sequence,self.previous = baseline

    def test_prior_publication_is_not_erased_by_another_mutation_heartbeat(self):
        guard = history._pre_stage_history(lock=self.lock, session=self.session)
        records = [json.loads(row) for row in self.raw.splitlines()]
        self.append('MUTATION_STARTED', 'biometric-installation-completed',
                    dict(installation=records[-3]['hash'], generation=1, operationId='9'*64, recoveryReference='8'*64))
        self.append('MUTATION_STARTED', 'maintenance-deactivation-requested')
        self.beat('MUTATION_STARTED')
        with self.assertRaises(ValueError):
            guard.enrolled('MUTATION_STARTED')

    def test_closed_enrollment_journal_retains_original_lease_until_rollback(self):
        self.closed_enrollment(('MIGRATIONS_APPLIED', 'RELEASE_STARTED'))

    def test_closed_gated_return_retains_renewal_before_any_publication(self):
        self.closed_enrollment(('MIGRATIONS_APPLIED','RELEASE_STARTED','GATES_PASSED'))

    def closed_enrollment(self, phases):
        guard = history._pre_stage_history(lock=self.lock, session=self.session)
        records = [json.loads(row) for row in self.raw.splitlines()]
        prepared = records[-3]['hash']
        self.append('MUTATION_STARTED', 'biometric-installation-completed',
                    dict(installation=prepared, generation=1, operationId='9'*64, recoveryReference='8'*64))
        self.beat('MUTATION_STARTED')
        for phase in phases:
            self.append(phase)
            self.beat(phase)
        self.current = dict(self.session, phase=phase)
        self.stamp = ((1, 4), b'released')
        inventory, reference, operation, accept = guard.enrolled(phase)
        self.assertEqual((reference, operation), ('8'*64, '9'*64))
        self.assertEqual(inventory, records[7]['details']['inventorySha256'])
        common = dict(inventorySha256=inventory, recoveryReference=reference, decisionSha256='7'*64)
        self.append(phase, 'biometric-enrolled-return-prepared', dict(common, stagedIds=['1'*64, '2'*64]))
        for role, cid, original in [('backend', '3'*64, '5'*64), ('backend-api-'+'e'*48, '4'*64, '6'*64)]:
            self.append(phase, 'biometric-enrolled-reader-created', dict(service=role, originalId=original,
                        id=cid, image=self.session['rollbackReleaseSet']['backend']))
        self.append(phase, 'biometric-enrolled-return-completed', dict(common, createdIds=['3'*64, '4'*64]))
        suffix, check = accept()
        self.assertEqual(len(suffix), 4)
        check(phase)
        self.current = dict(self.session, phase='ROLLBACK_STARTED')
        self.stamp = ((1, 5), b'rollback')
        self.append('ROLLBACK_STARTED')
        cut = check('ROLLBACK_STARTED')
        self.assertEqual(cut[0], self.current)
        with journal._rollback_finish_journal(lock=self.lock, rollback_cut=cut, guard=lambda: None,
                deadline=time.monotonic()+300) as (off, before, after, expiry):
            self.assertEqual(expiry(), self.expiry)
            self.at = self.iso(datetime.now(timezone.utc))
            self.append('ROLLBACK_STARTED', 'maintenance-deactivation-requested')
            off()
            before('ROLLED_BACK')
            self.at = self.iso(datetime.now(timezone.utc))
            self.append('ROLLED_BACK', 'deployment-finished')
            self.finished = True
            self.assertEqual(after(self.fail)[0], 'ROLLED_BACK')
        with self.assertRaises((ValueError, RuntimeError)):
            check('ROLLBACK_STARTED')

    def test_original_owner_observes_single_deactivation_and_renamed_rollback(self):
        with self.observe() as (off, before, after, lease):
            self.assertEqual(lease(), self.expiry)
            self.at = self.iso(datetime.now(timezone.utc))
            self.append('ROLLBACK_STARTED', 'maintenance-deactivation-requested')
            self.assertEqual(off()[:2], (self.current, self.stamp))
            self.assertEqual(lease(), self.expiry)
            before('ROLLED_BACK')
            self.at = self.iso(datetime.now(timezone.utc))
            self.append('ROLLED_BACK', 'deployment-finished')
            self.finished = True
            result, pin, checksum = after(self.fail)
            self.assertEqual(result, 'ROLLED_BACK')
            self.assertEqual(pin[:3], (1, 21, len(self.raw)))
            self.assertEqual(checksum, hashlib.sha256(self.raw).hexdigest())

    def test_marker_replacement_invalidates_final_sql_guard(self):
        with self.assertRaisesRegex(RuntimeError, 'FINISH_JOURNAL_HOLD'):
            self.recover(replace_marker=True)

    def test_reclosure_requires_marker_and_append_before_recovery_finish(self):
        self.recover()

    def test_recovery_after_undispatched_finish_uses_same_descriptor(self):
        self.recover(selected=True)

    def recover(self, replace_marker=False, selected=False):
        with self.observe() as (off, before, after, lease):
            self.at = self.iso(datetime.now(timezone.utc))
            self.append('ROLLBACK_STARTED', 'maintenance-deactivation-requested')
            cut = off()
            if selected:
                before('ROLLED_BACK')
            marker = {}
            pin = 'marker-pin'

            def private(host, path, *args):
                if path.name == 'deployment-maintenance.json':
                    return marker, pin
                return self.current, self.stamp

            host_os = journal.os
            host_os.O_DIRECTORY = 4
            def marker_stat(*args, **kwargs):
                if not marker:
                    raise FileNotFoundError
            host_os.stat.side_effect = marker_stat
            self.enterContext(patch.object(journal, '_private', private))
            self.enterContext(patch.multiple(reclose, ROOT=Path.cwd(), InheritedHost=Lock,
                              observer=Mock(), os=host_os, _private=private))
            with reclose._rollback_reclose_journal(lock=self.lock, off_cut=cut, guard=lambda: None,
                                                    deadline=time.monotonic()+300) as read:
                self.at = self.iso(datetime.now(timezone.utc))
                marker.update(deploymentId=self.current['deploymentId'], releaseId=self.current['releaseId'],
                              message='سامانه در حال به‌روزرسانی امن است.', activatedAt=self.at)
                self.append('ROLLBACK_STARTED', 'maintenance-activated')
                reclosed = read()
            self.assertEqual(reclosed[3], 'marker-pin')
            before('RECOVERY_REQUIRED', reclosed)
            if replace_marker:
                pin = 'replaced'
            self.assertEqual(lease(), self.expiry)
            self.at = self.iso(datetime.now(timezone.utc))
            self.append('RECOVERY_REQUIRED', 'deployment-finished')
            self.finished = True
            self.assertEqual(after(self.fail)[0], 'RECOVERY_REQUIRED')

    def test_pending_notice_binds_rollback_and_original_lease(self):
        with self.observe() as (off, before, after, lease):
            self.assertEqual(lease(), self.expiry)
            requested = self.at = self.iso(datetime.now(timezone.utc))
            self.append('ROLLBACK_STARTED', 'maintenance-deactivation-requested')
            off()
            failure = 'COMPLETED_WITH_NOTIFICATION_FAILURE'
            before(failure)
            self.at = self.iso(datetime.now(timezone.utc))
            self.append(failure, 'deployment-finished', dict(originalResult='ROLLED_BACK'))
            self.finished = True
            notice = Mock(return_value='DEPLOYMENT_NOTIFICATION_PENDING')
            self.assertEqual(after(notice)[0], failure)
            notice.assert_called_once_with(requested, self.at, self.expiry)

    def test_rollback_rejects_missing_pending_notice_confirmation(self):
        with self.assertRaisesRegex(RuntimeError, 'FINISH_JOURNAL_HOLD'), self.observe() as (off, before, after, _):
            self.at = self.iso(datetime.now(timezone.utc))
            self.append('ROLLBACK_STARTED', 'maintenance-deactivation-requested')
            off()
            failure = 'COMPLETED_WITH_NOTIFICATION_FAILURE'
            before(failure)
            self.at = self.iso(datetime.now(timezone.utc))
            self.append(failure, 'deployment-finished', dict(originalResult='ROLLED_BACK'))
            self.finished = True
            after(lambda *_: None)
            self.fail('accepted an unconfirmed pending notice')

    def test_same_bytes_rewritten_during_notification_invalidate_the_off_observation(self):
        with self.assertRaisesRegex(RuntimeError, 'FINISH_JOURNAL_HOLD'), self.observe() as (off, before, _, _):
            self.at = self.iso(datetime.now(timezone.utc))
            self.append('ROLLBACK_STARTED', 'maintenance-deactivation-requested')
            off()
            self.sequence += 1  # advance simulated ctime/mtime without changing bytes
            before('ROLLED_BACK')
            self.fail('accepted a rewritten journal')

    def test_rollback_without_final_mutation_heartbeat_cannot_enter_observer(self):
        rows = self.raw.splitlines(keepends=True)
        self.raw = b''.join(rows[:-1])
        self.previous = json.loads(rows[-2])['hash']
        self.sequence -= 1
        self.current = dict(self.session, phase='ROLLBACK_STARTED')
        self.append('ROLLBACK_STARTED')
        info = self.info()
        cut = self.current, self.stamp, (1, 21, info.st_size, self.sequence, self.sequence)
        with self.assertRaisesRegex(RuntimeError, 'FINISH_JOURNAL_HOLD'), journal._rollback_finish_journal(
                lock=self.lock, rollback_cut=cut, guard=lambda: None, deadline=time.monotonic()+300):
            self.fail('accepted rollback without mutation heartbeat')

    def test_lease_observer_rejects_rewritten_journal_before_notification(self):
        with self.assertRaisesRegex(RuntimeError, 'FINISH_JOURNAL_HOLD'), self.observe() as (off, _, _, lease):
            self.at = self.iso(datetime.now(timezone.utc))
            self.append('ROLLBACK_STARTED', 'maintenance-deactivation-requested')
            off()
            self.sequence += 1
            lease()
            self.fail('accepted a changed journal after deactivation')

    def test_intervening_renewal_invalidates_original_cut(self):
        scope = self.observe()
        self.beat('ROLLBACK_STARTED')
        with self.assertRaisesRegex(RuntimeError, 'FINISH_JOURNAL_HOLD'), scope:
            self.fail('accepted a different lease cut')

    def test_rollback_cannot_record_forward_completion(self):
        with self.assertRaisesRegex(RuntimeError, 'FINISH_JOURNAL_HOLD'), self.observe() as (off, before, _, _):
            self.at = self.iso(datetime.now(timezone.utc))
            self.append('ROLLBACK_STARTED', 'maintenance-deactivation-requested')
            off()
            before('COMPLETED')
            self.fail('accepted a forward completion')

    def test_pending_forward_result_does_not_trigger_rollback_notice(self):
        notice = Mock()
        with self.assertRaisesRegex(RuntimeError, 'FINISH_JOURNAL_HOLD'), self.observe() as (off, before, after, _):
            self.at = self.iso(datetime.now(timezone.utc))
            self.append('ROLLBACK_STARTED', 'maintenance-deactivation-requested')
            off()
            failure = 'COMPLETED_WITH_NOTIFICATION_FAILURE'
            before(failure)
            self.at = self.iso(datetime.now(timezone.utc))
            self.append(failure, 'deployment-finished', dict(originalResult='COMPLETED'))
            self.finished = True
            after(notice)
            self.fail('accepted a forward result')
        notice.assert_not_called()

    def test_traffic_observer_still_accepts_normal_completion(self):
        self.append('MIGRATIONS_APPLIED')
        self.append('RELEASE_STARTED')
        self.append('GATES_PASSED')
        self.beat('GATES_PASSED')
        self.append('TRAFFIC_OPENED')
        self.beat('TRAFFIC_OPENED')
        self.current = dict(self.session, phase='TRAFFIC_OPENED')
        cut = self.current, self.stamp, (1, 21, len(self.raw), self.sequence, self.sequence)
        with journal._finish_journal(lock=self.lock, traffic_cut=cut, guard=lambda: None,
                                     deadline=time.monotonic()+300) as (off, before, after):
            self.at = self.iso(datetime.now(timezone.utc))
            self.append('TRAFFIC_OPENED', 'maintenance-deactivation-requested')
            off()
            before('COMPLETED')
            self.at = self.iso(datetime.now(timezone.utc))
            self.append('COMPLETED', 'deployment-finished')
            self.finished = True
            self.assertEqual(after(self.fail)[0], 'COMPLETED')

    def test_expiring_lease_blocks_deactivation_even_before_monotonic_deadline(self):
        scope = self.observe()
        with patch.object(journal, 'datetime', wraps=datetime) as clock:
            clock.now.return_value = self.now + timedelta(seconds=1170)
            with self.assertRaisesRegex(RuntimeError, 'FINISH_JOURNAL_HOLD'), scope:
                self.fail('accepted less than 30 seconds remaining on the original lease')

    def test_extra_append_during_deactivation_cannot_be_ignored(self):
        with self.assertRaisesRegex(RuntimeError, 'FINISH_JOURNAL_HOLD'), self.observe() as (off, _, _, _):
            self.at = self.iso(datetime.now(timezone.utc))
            self.beat('ROLLBACK_STARTED')
            self.append('ROLLBACK_STARTED', 'maintenance-deactivation-requested')
            off()
            self.fail('accepted an additional journal append')
