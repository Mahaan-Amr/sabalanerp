"""Native Engine boundary. Only an already protected caller can supply ownership."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from ipaddress import IPv4Address
import hashlib
import ssl
import json
import re
from pathlib import Path

import native_fence

from docker_engine_controller import Blocked, Journal, _replace_engine, require
from native_advisory import NativeAdvisory
from native_lease import NativeLease


STATE = Path('/opt/sabalanerp/.deploy-state')


def _protected_site(advisory, operation, release, commit):
    raise Blocked("Native Engine site adapter not provisioned")


def _leaf_digest():
    chain = Path('/etc/letsencrypt/live/sabalanerp.com/fullchain.pem').read_text('ascii')
    leaf, end, _ = chain.partition('-----END CERTIFICATE-----')
    return hashlib.sha256(ssl.PEM_cert_to_DER_cert(leaf + end)).hexdigest()


class _Boundary:
    def __init__(self, site, lease):
        self.site = site
        self.ownership = lease
        self.evidence = site.evidence
        self.install = site.install
        self.unchanged_release = site.unchanged_release
        self.reopen = site.reopen

    def activate(self, journal, supervisor):
        self.address = str(IPv4Address(self.site.public_address))
        require(IPv4Address(self.address).is_global and not IPv4Address(self.address).is_multicast)
        observer = IPv4Address(self.site.observer_address)
        require(observer.is_global and not observer.is_multicast and str(observer) != self.address)
        self.observer = str(observer)
        self.operation = journal.operation
        require(self.operation != 'readiness')
        digest = _leaf_digest()
        require(asyncio.run(_external(self.observer, 'readiness')) == {'readiness': [
            ['sabalanerp.com', self.address, 301, 200, digest],
            ['inquiry.sabalanerp.com', self.address, 301, 410, digest]]})
        journal.record("NATIVE_FENCE_INTENT")
        self.local = native_fence.activate(supervisor, self.operation, self.site.enrollment)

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
    site = _protected_site(advisory, operation, release, commit)
    with Journal(STATE, operation) as journal:
        boundary = _Boundary(site, lease)
        return _replace_engine(journal, boundary, boundary.activate)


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
