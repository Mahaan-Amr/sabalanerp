"""Private controller adapter. The production factory remains disabled."""
from functools import partial
import time

from docker_engine_controller import Blocked, require
import native_engine_checkpoint as checkpoint
import native_engine_drain as drain
import native_engine_fleet as fleet
import native_engine_original as original
from native_engine_admission import NativeEngineAdmission
from native_engine_coverage import NativeEngineCoverage
from native_engine_custody import NativeEngineCustody
from native_engine_storage import NativeEngineStorage
from native_engine_masks import NativeEngineMasks
from native_engine_packages import NEW, OLD
from native_engine_producer import NativeEngineProducer
from native_engine_recovery import NativeEngineRecovery
from native_engine_verifier import verify_remote
from native_lease import NativeLease


def _continuity(*, operation, guard):
    # The filesystem watch alone cannot establish uninterrupted database and file exclusion.
    raise Blocked('Full write exclusion unproven')


class NativeEnginePreflight:
    """Prepare once under inherited fd 9 while the deployment is still idle."""
    def __init__(self, operation, release, commit):
        self.admission = NativeEngineAdmission(operation, release, commit)
        self.custody = NativeEngineCustody(self.admission)
        self.storage = NativeEngineStorage(operation, transfer=self.custody.transfer, custody=self.custody)
        self.storage.preflight()
        self.custody.check()
        self.bound = False


class NativeEngineSite:
    def __init__(self, lease, prepared):
        require(type(lease) is NativeLease and type(prepared) is NativeEnginePreflight
                and not prepared.bound and prepared.admission.binding ==
                (lease._operation, lease._sql._release, lease._sql._commit))
        prepared.bound = True
        self.lease = lease
        self.admission = prepared.admission
        self.custody = prepared.custody
        self.storage = prepared.storage
        self.custody.check()
        self.backup_host = self.storage.backup_host
        require(self.backup_host == self.custody.transfer['host'])
        settings = self.admission.settings()
        self.enrollment = settings['enrollment']
        self.public_address = settings['public_address']
        self.observer_address = settings['observer_address']
        self.package_directory = settings['package_directory']
        self.closed = False
        self.drain = None
        self.checkpoint = None
        self.recovery = None
        self.original = fleet.NativeEngineFleet(lease._advisory, lease._operation,
                                                lease._sql._release, lease._sql._commit, self.enrollment)

    def bind_masks(self, masks):
        require(not self.closed and self.drain is None and type(masks) is NativeEngineMasks
                and masks.supervisor.renew is self.lease)
        drained = drain.NativeEngineDrain(masks, self.original)
        self.checkpoint = checkpoint.NativeEngineCheckpoint(
            drained, backup_host=self.backup_host, capture=NativeEngineProducer(drained),
            continuity=_continuity)
        self.drain = drained

    def start_engine(self):
        require(not self.closed and self.drain is not None)
        return self.drain.service.start()

    def close(self):
        if not self.closed and self.drain is not None:
            self.drain.close()
        self.closed = True

    def _poll(self):
        supervisor = self.drain.masks.supervisor
        now = time.monotonic()
        require(not self.closed and not self.drain.failed and now < self.deadline
                and supervisor.renew is self.lease and not supervisor.transferred
                and supervisor.thread.is_alive() and not supervisor.stop.is_set()
                and now - supervisor.last < 35)

    def _guard(self):
        self._poll()
        self.drain.assert_closed()
        self._poll()

    def _stop(self):
        if self.recovery is None:
            require(self.drain is not None and self.drain.masks.version == NEW)
            custody = self.custody.open(self.lease._operation)
            masks = self.drain.masks
            self.deadline = custody.deadline
            self._guard()
            self.recovery = NativeEngineRecovery(
                masks.journal, masks.supervisor, directory=custody.directory,
                container_ids=self.drain.service.ids, public_pem=custody.public_pem,
                pin=custody.pin, endpoint=dict(custody.transfer), guard=self._guard, poll=self._poll,
                verify_remote=partial(verify_remote, **custody.verifier),
                coverage=NativeEngineCoverage(custody, self.checkpoint, self.storage))
            # Docker must still be available to discover the original writable layers.
            self.recovery.discover()
        else:
            require(self.drain.masks.version == OLD and self.recovery.digest)
        self._guard()
        self.custody.check()
        require(self.storage.writable_digest == self.recovery.inventory['sha256'])
        return self.drain.service.stop()

    def evidence(self, operation, gate):
        require(not self.closed and operation == self.lease._operation)
        if gate in ('owner-outage-and-vendor-coverage', 'signed-package-chain', 'observer-readiness'):
            return self.admission.evidence(operation, gate)
        if gate == 'both-storage-hosts':
            self.custody.check()
            digest = self.storage.evidence(operation, gate, recovery=self.recovery)
            self.custody.check()
            return digest
        if gate in fleet.GATES:
            return self.original.evidence(operation, gate)
        if gate in drain.GATES:
            require(self.drain is not None)
            return self.drain.evidence(operation, gate)
        if gate in checkpoint.GATES:
            if self.checkpoint is None:
                raise Blocked('Native checkpoint requires a bound drain')
            return self.checkpoint.evidence(operation, gate)
        if gate == 'stop-engine-and-socket':
            return self._stop()
        if gate == 'cold-state-independent-recovery':
            require(self.recovery is not None)
            self._guard()
            return self.recovery.capture()
        if gate == 'verify-cold-state-and-original-release':
            require(self.recovery is not None)
            self._guard()
            digest = self.recovery.verify()
            require(digest == self.recovery.reverse_digest)
            original.verify_original_release(self.original, self.recovery, self.drain.masks)
            return digest
        if gate == 'restore-compatible-cold-state-and-configuration':
            if self.recovery is None or self.drain is None or self.drain.masks.version != OLD:
                raise Blocked('Original release recovery unavailable')
            self._guard()
            from native_engine_restore import restore_compatible
            original.verify_original_release(self.original, self.recovery, self.drain.masks,
                                             before_restore=True)
            return restore_compatible(self.recovery, self.drain.masks)
        raise Blocked('Native Engine evidence not qualified')

    def unchanged_release(self, version):
        raise Blocked('Protected application startup and release verification unavailable')

    def reopen(self, **request):
        raise Blocked('Atomic terminal transfer unavailable')
