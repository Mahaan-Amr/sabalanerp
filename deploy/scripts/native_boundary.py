"""Native Engine boundary. Only an already protected caller can supply ownership."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from ipaddress import IPv4Address
import hashlib
import importlib.util
import stat
import ssl
import json
import re
from pathlib import Path

import native_postgres
import native_fence
import native_engine_packages as packages
import native_engine_masks as masks

from docker_engine_controller import Blocked, Journal, _replace_engine, require
from native_advisory import NativeAdvisory
from native_lease import NativeLease
from native_engine_fence import durable_fence


STATE = Path('/opt/sabalanerp/.deploy-state')


def _load_recovery():
    spec = importlib.util.spec_from_file_location('recovery', Path(__file__).with_name('same-release-host.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _enrollment(advisory, operation, site):
    """Authenticate the same enrollment used by same-release recovery before journal creation."""
    owner = advisory.binding(operation)
    recovery = _load_recovery()
    path = recovery.SCRIPTS / 'native-recovery.json'
    try:
        info = packages._trusted(path)
        require(info.st_gid == 0 and stat.S_IMODE(info.st_mode) == 0o600)
        enrolled, raw = recovery.owner.read_state(path)
        require(enrolled and enrolled == site.enrollment and recovery.owner.encode(enrolled) == raw)
        require(recovery.ingress_evidence(raw) == enrolled)
        require(native_postgres.preflight()[0] == owner[2])
        require(advisory.binding(operation) == owner)
        return enrolled
    except Exception:
        raise Blocked('Native recovery enrollment unproven') from None


def _protected_site(lease):
    # Admission pins alone cannot provision storage, continuous write exclusion,
    # recovery custody, startup verification or atomic terminal transfer.
    raise Blocked("Native Engine site incomplete")


def _leaf_digest():
    chain = Path('/etc/letsencrypt/live/sabalanerp.com/fullchain.pem').read_text('ascii')
    leaf, end, _ = chain.partition('-----END CERTIFICATE-----')
    return hashlib.sha256(ssl.PEM_cert_to_DER_cert(leaf + end)).hexdigest()


class _Boundary:
    def __init__(self, site, lease, enrollment):
        self.enrollment = enrollment
        self.site = site
        self.ownership = lease
        self.operation = lease._operation
        self.reopen = site.reopen

    def evidence(self, operation, gate):
        require(operation == self.operation)
        if gate == 'independent-fence':
            probe, observations = self.supervisor.fence
            require(probe == self.verify_fence and self.supervisor.renew is self.ownership)
            self.supervisor.check()
            proof = [operation, self.review, self.enrollment, observations, self.boot]
            return hashlib.sha256(json.dumps(proof, sort_keys=True).encode()).hexdigest()
        if gate == 'mask-units-and-package-hooks':
            return self.masks.apply()
        if gate == 'reverify-six-and-roundtrip':
            require(self.packages.preflight(packages.NEW) == self.review)
            return self.review
        if gate == 'reverify-six-and-installed-target-reverse':
            return self.packages.preflight(packages.OLD)
        return self.site.evidence(operation, gate)

    def install(self, version):
        self.packages.install(version)

    def unchanged_release(self, version):
        # The boot permit exists only during synchronous protected startup.
        self.masks.remove(version, self.start_engine)
        return self.site.unchanged_release(version)

    def activate(self, journal, supervisor):
        self.address = str(IPv4Address(self.site.public_address))
        require(IPv4Address(self.address).is_global and not IPv4Address(self.address).is_multicast)
        observer = IPv4Address(self.site.observer_address)
        require(observer.is_global and not observer.is_multicast and str(observer) != self.address)
        self.observer = str(observer)
        require(journal.operation == self.operation and supervisor.renew is self.ownership)
        self.supervisor = supervisor
        self.start_engine = self.site.start_engine
        require(callable(self.start_engine))
        self.packages = packages.NativeEnginePackages(journal, supervisor, self.site.package_directory)
        self.masks = masks.NativeEngineMasks(journal, supervisor)
        self.site.bind_masks(self.masks)
        require(self.operation != 'readiness')
        self.review = self.packages.preflight(packages.NEW)
        require(re.fullmatch('[a-f0-9]{64}', self.review))
        digest = _leaf_digest()
        require(asyncio.run(_external(self.observer, 'readiness')) == {'readiness': [
            ['sabalanerp.com', self.address, 301, 200, digest],
            ['inquiry.sabalanerp.com', self.address, 301, 410, digest]]})
        supervisor.check()
        journal.record("NATIVE_FENCE_INTENT")
        monitor = native_fence.activate(supervisor, self.operation, self.enrollment)
        self.boot = durable_fence(self.operation, self.enrollment, monitor()[0][-1])

        def local():
            rows = monitor()
            require(_leaf_digest() == digest and all(row[4] == digest for row in rows))
            require(durable_fence(self.operation, self.enrollment, rows[0][-1]) == self.boot)
            return rows

        self.local = local

    def verify_fence(self):
        with ThreadPoolExecutor(max_workers=1) as pool:
            remote = pool.submit(asyncio.run, _external(self.observer, self.operation))
            local = self.local()
            external = remote.result()
        expected = []
        for name, row in zip(('sabalanerp.com', 'inquiry.sabalanerp.com'), local, strict=True):
            require(row[:4] == (name, self.operation, '127.0.0.1', (80, 443))
                    and len(row) == 6 and re.fullmatch('[a-f0-9]{64}', row[4])
                    and re.fullmatch('[a-f0-9]{32}', row[5]) and row[5] == local[0][5])
            expected.append([name, self.operation, self.address, [80, 443], row[4], row[5]])
        require(external == expected)
        return local, (self.observer, self.address)


def replace_native_engine(advisory, operation, token, release, commit):
    """Borrow the original owner. Neither reacquire nor close the caller's locks."""
    require(type(advisory) is NativeAdvisory)
    advisory.binding(operation)
    require(advisory._host.path == STATE / 'deployment.lock')
    lease = NativeLease(advisory, operation, token, release, commit)
    site = _protected_site(lease)
    enrollment = _enrollment(advisory, operation, site)
    with Journal(STATE, operation) as journal:
        boundary = _Boundary(site, lease, enrollment)
        try:
            return _replace_engine(journal, boundary, boundary.activate)
        finally:
            site.close()


async def _external(observer, operation):
    # A dedicated forced-command account with its own host pin and identity.
    async with asyncio.timeout(9):
        process = await asyncio.create_subprocess_exec(
            '/usr/bin/ssh', '-F', '/dev/null', '-T', '-oBatchMode=yes',
            '-oStrictHostKeyChecking=yes', '-oGlobalKnownHostsFile=/dev/null',
            '-oUserKnownHostsFile=/etc/sabalan-observer/known_hosts',
            '-oIdentitiesOnly=yes', '-oIdentityAgent=none', '-oConnectTimeout=3',
            '-i', '/etc/sabalan-observer/key', 'observe@' + observer, operation,
            stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL, env={}, limit=2048)
        try:
            try:
                await process.stdout.readexactly(2049)
            except asyncio.IncompleteReadError as eof:
                require(await process.wait() == 0)
                return json.loads(eof.partial)
            raise Blocked("Oversize observer response")
        finally:
            if process.returncode is None:
                process.kill()
                await asyncio.wait_for(process.wait(), 2)
