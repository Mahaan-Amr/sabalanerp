"""Private controller adapter. There is deliberately no site provisioning or admission here."""
from copy import deepcopy
from functools import partial
import time

from docker_engine_controller import Blocked, require
import native_engine_fleet as fleet
import native_engine_drain as drain
from native_engine_masks import NativeEngineMasks
from native_engine_packages import NEW, OLD
from native_engine_recovery import NativeEngineRecovery
from native_engine_verifier import verify_remote
from native_lease import NativeLease


def _recovery_custody(operation):
    # Requires private scratch, trusted encryption and SSH pins, an operation
    # deadline and independently recoverable bulk before any service stop.
    raise Blocked('Native Engine recovery custody unavailable')


def _independent_coverage(*, operation, bulk, guard):
    # native_engine_bulk.bulk_digest only compares the local filesystem.
    raise Blocked('Independent volume and snapshot coverage unavailable')


class NativeEngineSite:
    def __init__(self, lease, *, enrollment, public_address, observer_address, package_directory):
        require(type(lease) is NativeLease)
        self.lease = lease
        self.enrollment = deepcopy(enrollment)
        self.public_address = public_address
        self.observer_address = observer_address
        self.package_directory = package_directory
        self.closed = False
        self.drain = None
        self.recovery = None
        self.original = fleet.NativeEngineFleet(lease._advisory, lease._operation,
                                                lease._sql._release, lease._sql._commit, self.enrollment)

    def bind_masks(self, masks):
        require(not self.closed and self.drain is None and type(masks) is NativeEngineMasks
                and masks.supervisor.renew is self.lease)
        self.drain = drain.NativeEngineDrain(masks, self.original)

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
            custody = _recovery_custody(self.lease._operation)
            require(self.drain is not None and self.drain.masks.version == NEW)
            masks = self.drain.masks
            self.deadline = custody.deadline
            self._guard()
            self.recovery = NativeEngineRecovery(
                masks.journal, masks.supervisor, directory=custody.directory,
                container_ids=self.drain.service.ids, public_pem=custody.public_pem,
                pin=custody.pin, endpoint=custody.transfer, guard=self._guard, poll=self._poll,
                verify_remote=partial(verify_remote, **custody.verifier),
                coverage=_independent_coverage)
            # Docker must still be available to discover the original writable layers.
            self.recovery.discover()
        else:
            require(self.drain.masks.version == OLD and self.recovery.digest)
        self._guard()
        return self.drain.service.stop()

    def _verify_original_release(self):
        # The Engine is offline. Cold archives alone cannot prove the original
        # immutable serving release remains available and authentic.
        raise Blocked('Original release verification unavailable offline')

    def evidence(self, operation, gate):
        require(not self.closed and operation == self.lease._operation)
        if gate in fleet.GATES:
            return self.original.evidence(operation, gate)
        if gate in drain.GATES:
            require(self.drain is not None)
            return self.drain.evidence(operation, gate)
        if gate in ('fresh-encrypted-checkpoint', 'local-decrypt-and-readiness',
                    'independent-full-readback-manifest-archive-sidecars',
                    'checkpoint-still-valid-and-no-later-writes'):
            # native_checkpoint.Checkpoint requires DockerSource, not this NativeLease.
            raise Blocked('Native checkpoint capture and readback unavailable')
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
            self._verify_original_release()
            return digest
        if gate == 'restore-compatible-cold-state-and-configuration':
            self._verify_original_release()
            require(self.recovery is not None and self.drain.masks.version == OLD)
            self._guard()
            from native_engine_restore import restore_compatible
            return restore_compatible(self.recovery, self.drain.masks)
        raise Blocked('Native Engine evidence not qualified')

    def unchanged_release(self, version):
        raise Blocked('Protected application startup and release verification unavailable')

    def reopen(self, **request):
        raise Blocked('Atomic terminal transfer unavailable')
