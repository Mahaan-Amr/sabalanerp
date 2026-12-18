"""Private supervised Engine recovery evidence. No admission or live restore."""
from copy import deepcopy
import hashlib
import os
import re
import secrets
import time

from docker_engine_controller import require
from native_engine_bulk import bulk_digest
from native_engine_bundle import read_metadata, seal_pair
from native_engine_cold import _read_only, capture_cold, verify_cold
from native_engine_overlay import _ids, _sha, capture_writable, discover_writable, verify_writable
from native_engine_pack import _private, pack_cold
from native_engine_packages import NEW, OLD, _Linux, _install_phases, _validate
from native_engine_seal import METADATA_LIMIT, _canonical, verify_sealed
from native_engine_stage import stage_reverse
from native_engine_transfer import transfer_sealed


class NativeEngineRecovery:
    """Site supplies private scratch and live deadline/writer checks throughout.

    verify_remote must use an authenticated channel to the independent verifier.
    coverage verifies the independently protected bulk omitted from these archives.
    Neither callback is a user-provided receipt or command.
    """
    def __init__(self, journal, supervisor, *, directory, container_ids, public_pem, pin,
                 endpoint, guard, poll, verify_remote, coverage):
        self.journal = journal
        self.operation = journal.operation
        self.supervisor = supervisor
        self.directory = directory
        self.ids = _ids(container_ids)
        self.public_pem = public_pem
        self.pin = pin
        require(set(endpoint) == {'host', 'user', 'port', 'identity', 'known_hosts'})
        self.endpoint = deepcopy(endpoint)
        self.guard = guard
        self.poll = poll
        self.verify_remote = verify_remote
        self.coverage = coverage
        self.host = _Linux()
        self.rows = []
        self.digest = None

    def _begin(self, phase, version=NEW):
        phases = _install_phases(version)
        self.expected = phases[:phases.index(phase)]
        self._check()

    def _check(self):
        self._guard(full=True)

    def _guard(self, *, full=False):
        # The supervisor keeps both fences live between closure and journal
        # probes. A failed poll must survive even a swallowed callback error.
        try:
            require(not self.supervisor.stop.is_set() and self.poll() is not False)
            if full or time.monotonic() - self.checked >= 10:
                require(self.guard() is not False)
                rows = self.host.history(self.journal, self.supervisor)
                _validate(rows, self.expected, self.operation)
                require(rows[:len(self.rows)] == self.rows)
                require(not self.supervisor.stop.is_set() and self.poll() is not False)
                self.rows = rows
                self.checked = time.monotonic()
        except BaseException:
            self.supervisor.stop.set()
            raise

    def discover(self):
        require(not self.rows)
        self._begin('stop-engine-and-socket')
        self.inventory = discover_writable(guard=self._guard, container_ids=self.ids)
        require(self.inventory['ids'] == self.ids)
        self._check()
        return _sha([self.operation, self.rows, self.inventory])

    def capture(self):
        require(self.rows and self.digest is None)
        self._begin('cold-state-independent-recovery')
        self.host.cold(self.operation)
        options = dict(guard=self._guard, container_ids=self.ids)
        cold = capture_cold(self.directory, **options)
        writable = capture_writable(self.directory, inventory=self.inventory, **options)
        self.originals = dict(cold=cold, writable=writable)
        packed = {role: pack_cold(self.directory, evidence, name=role + '.tar', guard=self._guard)
                  for role, evidence in self.originals.items()}
        self.receipt = seal_pair(self.directory, operation=self.operation, inventory=self.inventory,
                                 public_pem=self.public_pem, pin=self.pin, **packed, **options)
        artifacts = self.receipt['artifacts']
        self.metadata = dict(**packed, inventory=self.inventory, container_ids=self.ids,
                             artifacts={role + '.enc': artifacts[role + '.enc'] for role in packed},
                             complete_recovery=False)
        stage = stage_reverse(self.directory, cold, writable, inventory=self.inventory, **options)
        require(stage['complete_recovery'] is False and stage['bulk'])
        self.bulk = stage['bulk']
        self.local_bulk = self._local_bulk()
        self.covered = self._coverage()
        self._check()
        sent = transfer_sealed(self.directory, operation=self.operation, artifacts=deepcopy(artifacts),
                               guard=self._guard, **self.endpoint)
        require(sent == dict(operation=self.operation, artifacts=artifacts, complete_recovery=False))
        proof = self._proof()
        require(verify_cold(self.directory, cold, **options) == cold)
        require(verify_writable(self.directory, writable, inventory=self.inventory, **options) == writable)
        self.host.cold(self.operation)
        self._check()
        self.state_pin = self._state()
        evidence = dict(operation=self.operation, state=self.state_pin, journal=_sha(self.rows),
                        receipt=self.receipt, pin=self.pin, local_bulk=self.local_bulk,
                        coverage=self.covered, proof=proof, complete_recovery=False)
        data = _canonical(evidence)
        path = self.directory / 'receipt.json'
        with os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'wb') as out:
            require(out.write(data) == len(data))
            out.flush()
            os.fsync(out.fileno())
        if os.name == 'posix':
            fd = os.open(self.directory, os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        self.receipt_pin = _private(path)
        require(path.read_bytes() == data)
        self._check()
        self.digest = hashlib.sha256(data).hexdigest()
        return self.digest

    def _state(self):
        return _sha([self.operation, self.ids, self.originals, self.inventory, self.bulk,
                     self.local_bulk, self.covered, self.pin, self.receipt])

    def _check_receipt(self):
        path = self.directory / 'receipt.json'
        require(_private(path) == self.receipt_pin
                and hashlib.sha256(path.read_bytes()).hexdigest() == self.digest
                and self._state() == self.state_pin)

    def _local_bulk(self):
        return bulk_digest(operation=self.operation, inventory=self.inventory,
                           bulk=self.bulk, guard=self._guard)

    def _coverage(self):
        value = self.coverage(operation=self.operation, bulk=deepcopy(self.bulk), guard=self._guard)
        require(isinstance(value, str) and re.fullmatch('[a-f0-9]{64}', value))
        return value

    def _proof(self):
        challenge = secrets.token_hex(32)
        result = self.verify_remote(operation=self.operation, pin=self.pin, challenge=challenge,
                                    receipt=deepcopy(self.receipt), guard=self._guard)
        require(result == _sha([challenge, self.operation, self.pin, self.metadata]))
        return dict(challenge=challenge, result=result)

    def verify(self):
        """Recheck the original offline archives, not the failed target's mutable state."""
        require(self.digest)
        self._begin('verify-cold-state-and-original-release', OLD)
        index = self.expected.index('cold-state-independent-recovery')
        require(self.rows[index]['sha256'] == self.digest)
        self.host.cold(self.operation)
        self._check_receipt()
        require(self._local_bulk() == self.local_bulk and self._coverage() == self.covered)
        proof = self._proof()
        for role, original in self.originals.items():
            path = self.directory / (role + '.tar')
            require(_private(path) == original['archive'])
            digest = hashlib.sha256()
            with _read_only(path) as source:
                while data := source.read(1024 * 1024):
                    self._guard()
                    digest.update(data)
            require(digest.hexdigest() == original['sha256'] and _private(path) == original['archive'])
        self.host.cold(self.operation)
        self._check()
        self.reverse_digest = _sha([self.rows, self.digest, proof])
        return self.reverse_digest


def verify_backup(directory, *, operation, receipt, pin, challenge, guard, private_pem):
    """Independent host only. Authenticate metadata and both compressed and raw streams."""
    guard()
    require(re.fullmatch('[a-f0-9]{64}', challenge))
    options = dict(operation=operation, private_pem=private_pem, pin=pin, guard=guard)
    with _read_only(directory / 'metadata.enc') as source:
        data = source.read(METADATA_LIMIT + 4096)
    require(len(data) == receipt['artifacts']['metadata.enc']['size'] < METADATA_LIMIT + 4096)
    metadata = read_metadata(data, receipt=receipt, **options)
    for role in ('cold', 'writable'):
        name = role + '.enc'
        evidence = metadata[role]
        require(evidence['name'] == role + '.tar' and evidence['compression'] == 'gzip')
        with _read_only(directory / name) as source:
            require(verify_sealed(source, evidence=evidence, **options) == metadata['artifacts'][name])
    guard()
    return _sha([challenge, operation, pin, metadata])
