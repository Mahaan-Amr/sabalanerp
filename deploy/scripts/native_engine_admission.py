"""Read-only Engine preconditions. Never acquires a lease or enables a factory."""
import asyncio
import base64
import hashlib
import io
from ipaddress import IPv4Address
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tarfile

from docker_engine_controller import Blocked, require
from native_engine_packages import OLD, NEW, ENV, NAMES, _deb, _trusted


RUNTIME = Path('/etc/sabalan-runtime')
OBSERVER = Path('/etc/sabalan-observer')
ROOT = Path('/var/lib/sabalan-engine')
PACKAGES = ROOT / 'packages'


def _digest(data):
    return hashlib.sha256(data).hexdigest()


def _read(path, limit=16384, private=True):
    info = _trusted(path)
    require(0 < info.st_size <= limit and
            (not private or (info.st_gid == 0 and stat.S_IMODE(info.st_mode) == 0o600)))
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        require(os.path.samestat(info, os.fstat(fd)))
        data = stream.read(info.st_size + 1)
        for after in (os.fstat(fd), _trusted(path)):
            require(os.path.samestat(info, after) and len(data) == info.st_size == after.st_size
                    and info.st_ctime_ns == after.st_ctime_ns and info.st_mtime_ns == after.st_mtime_ns)
    return data


def _encode(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()


def _address(value):
    ip = IPv4Address(value)
    require(value == str(ip) and ip.is_global and not ip.is_multicast)
    return value


class NativeEngineAdmission:
    def __init__(self, operation, release, commit):
        require(operation != 'readiness' and re.fullmatch('[a-zA-Z0-9_-]{1,50}', operation)
                and re.fullmatch('[a-zA-Z0-9_-]{1,160}', release) and re.fullmatch('[a-f0-9]{40}', commit))
        self.binding = (operation, release, commit)
        self.pin = None

    def settings(self):
        try:
            raw = _read(RUNTIME / 'engine-admission.json')
            decision = json.loads(raw)
            public, observer = map(_address, (decision['public'], decision['observer']))
            enrolled = _read(RUNTIME / 'native-recovery.json')
            enrollment = json.loads(enrolled)
            hosts = _read(OBSERVER / 'known_hosts')
            fields = {'postgresPinSha256', 'nginxBinarySha256', 'nginxUnitSha256',
                      'nginxConfigSha256', 'policySha256'}
            require(set(enrollment) == fields | {'format'} and
                    all(re.fullmatch('[a-f0-9]{64}', enrollment[field]) for field in fields))
            require(public != observer and enrollment.get('format') == 'sabalan-native-recovery/v1'
                    and _encode(enrollment) == enrolled and re.fullmatch(
                        re.escape(observer) + r' ssh-ed25519 [A-Za-z0-9+/]+=*\n', hosts.decode('ascii')))
            key = base64.b64decode(hosts.split()[2], validate=True)
            require(len(key) == 51 and key.startswith(b'\0\0\0\x0bssh-ed25519\0\0\0\x20'))
            operation, release, commit = self.binding
            require(raw == _encode(dict(
                format='sabalan-engine-admission/v1', operation=operation, release=release,
                commit=commit, source=OLD, target=NEW, outage='authorized', public=public,
                observer=observer, enrollment=_digest(enrolled), key=_digest(_read(OBSERVER / 'key')),
                knownHosts=_digest(hosts))))
            require(self.pin is None or self.pin == _digest(raw))
            self.pin = _digest(raw)
            return dict(public_address=public, observer_address=observer,
                        package_directory=PACKAGES, enrollment=enrollment)
        except Exception:
            raise Blocked('Engine site pins unproven') from None

    def evidence(self, operation, gate):
        try:
            require(operation == self.binding[0])
            settings = self.settings()
            if gate == 'owner-outage-and-vendor-coverage':
                proof = _vendor()
            elif gate == 'signed-package-chain':
                proof = _chain()
            elif gate == 'observer-readiness':
                proof = _observer(settings['public_address'], settings['observer_address'])
            else:
                raise Blocked()
            self.settings()
            return _digest(_encode([self.pin, gate, proof]))
        except Exception:
            raise Blocked('Engine admission evidence unproven') from None


DOCKER_PRIMARY = b'9DC858229FC7DD38854AE2D88D81803C0EBFCD88'


def _chain():
    key = ROOT / 'docker.gpg'
    _read(key, 1024*1024)
    signed = _read(ROOT / 'InRelease', 1024*1024)
    result = subprocess.run(
        ['/usr/bin/gpgv', '--keyring', str(key), '--status-fd', '2', '--output', '-', '-'],
        input=signed, capture_output=True, timeout=15, check=True, env=ENV)
    signatures = [line.split() for line in result.stderr.splitlines()
                  if line.startswith(b'[GNUPG:] VALIDSIG ')]
    require(len(signatures) == 1 and len(signatures[0]) == 12
            and signatures[0][-1] == DOCKER_PRIMARY and signatures[0][-3] in (b'8', b'9', b'10'))
    lines = result.stdout.decode().splitlines()
    headers = {}
    field = None
    for line in lines:
        if line.startswith((' ', '\t')):
            require(field in ('MD5Sum', 'SHA1', 'SHA256', 'SHA512'))
            continue
        field, separator, value = line.partition(':')
        require(separator and re.fullmatch(r'[A-Za-z0-9-]+', field) and field.lower() not in headers)
        headers[field.lower()] = line
    # Docker identifies Noble by Suite alone. A supplied Codename must agree.
    for field, value in (('Origin', 'Docker'), ('Label', 'Docker CE'), ('Suite', 'noble')):
        require(headers.get(field.lower()) == f'{field}: {value}')
    require(headers.get('codename', 'Codename: noble') == 'Codename: noble')
    for field, token in (('Components', 'stable'), ('Architectures', 'amd64')):
        header = headers.get(field.lower(), '')
        require(header.startswith(field + ': ') and header.split()[1:].count(token) == 1)
    index = _read(ROOT / 'Packages', 32*1024*1024)
    require(lines.count('SHA256:') == 1)
    target = 'stable/binary-amd64/Packages'
    entries = []
    for line in lines[lines.index('SHA256:') + 1:]:
        if not line.startswith(' '):
            break
        if line.split()[-1:] == [target]:
            entries.append(line.split())
    require(entries == [[_digest(index), str(len(index)), target]])

    archives = {(name, f'5:{version}-1~ubuntu.24.04~noble'): _deb(PACKAGES, name, version)
                for name in NAMES for version in (OLD, NEW)}
    seen = {}
    for paragraph in index.decode().split('\n\n'):
        fields = {}
        for line in paragraph.splitlines():
            if not line.startswith((' ', '\t')):
                field, _, value = line.partition(': ')
                require(field not in fields)
                fields[field] = value
        pair = fields.get('Package'), fields.get('Version')
        if pair in archives:
            path = archives[pair]
            require(path.name not in seen and fields['Architecture'] == 'amd64')
            data = _read(path, 32*1024*1024, False)
            seen[path.name] = _digest(data)
            require(fields['Size'] == str(len(data)) and fields['SHA256'] == seen[path.name])
    require(len(seen) == 6)
    # Independent reviewed byte pins, including the complete reverse set.
    checker = Path(__file__).with_name('docker-engine-preflight.mjs')
    report = subprocess.run(['/usr/bin/node', checker, 'packages', PACKAGES], env=ENV, check=True,
                            timeout=20, capture_output=True, stdin=subprocess.DEVNULL)
    require(json.loads(report.stdout) == dict(packageCount=6, totalBytes=89614864, mutationAllowed=False))
    return dict(release=_digest(signed), index=_digest(index), archives=seen)


def _daemon(version):
    data = subprocess.run(['/usr/bin/dpkg-deb', '--fsys-tarfile', _deb(PACKAGES, 'docker-ce', version)],
                          env=ENV, check=True, timeout=30, stdin=subprocess.DEVNULL,
                          capture_output=True).stdout
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:') as archive:
        matches = [item for item in archive if item.name.removeprefix('./') == 'usr/bin/dockerd']
        require(len(matches) == 1 and matches[0].isfile())
        return archive.extractfile(matches[0]).read()


def _vendor():
    # reports/qa/native-controller-20261216.md, Moby #52257 closed via #52230.
    # Check the reviewed binary transition without ever executing either archive.
    chain = _chain()
    old = _daemon(OLD)
    require(old == _read(Path('/usr/bin/dockerd'), 256*1024*1024, False))
    new = _daemon(NEW)
    source_hash, target_hash = _digest(old), _digest(new)
    require(source_hash == '659c85d251c0780e79daf2e77ec1a702d160b479243afa177ec6dad22cab911f'
            and target_hash == 'd96378a79a07464dd168b54ab15a97285e32e5f93ad13bee58d568508bae3395')
    original = b'\0github.com/moby/buildkit/solver/llbsolver.filterHistoryEvents\0'
    target = b'\0github.com/moby/buildkit/solver/llbsolver/history.filterHistoryEvents\0'
    for binary, expected, present, absent in ((old, b'v0.27.1', original, target),
                                              (new, b'v0.35.2', target, original)):
        prefix = b'\ndep\tgithub.com/moby/buildkit\t'
        require(binary.startswith(b'\x7fELF') and binary.count(prefix) == 2)
        entries = re.findall(re.escape(prefix) + rb'([^\n]*)(?=\n)', binary)
        require(len(entries) == 2 and entries[0] == entries[1]
                and entries[0].startswith(expected + b'\t')
                and binary.count(present) == 2 and absent not in binary)
    return dict(chain=chain, original=source_hash, target=target_hash, issue=52257, fix=52230)


def _observer(public, observer):
    from native_boundary import _external, _leaf_digest

    def query(*args):
        return json.loads(subprocess.run(args, check=True, timeout=8, env=ENV,
                                         stdin=subprocess.DEVNULL, capture_output=True).stdout)

    interfaces = query('/usr/sbin/ip', '-j', 'address', 'show')
    addresses = {address['local'] for interface in interfaces for address in interface['addr_info']}
    require(addresses and observer not in addresses)
    # Bound resolver latency and include AAAA records even on IPv4-only hosts.
    routes = query('/usr/bin/python3', '-I', '-S', '-c',
                   'import json,socket,sys\n'
                   'print(json.dumps([sorted({r[4][0] for r in socket.getaddrinfo(name,443)}) '
                   'for name in sys.argv[1:]]))', 'sabalanerp.com', 'inquiry.sabalanerp.com')
    require(routes == [[public], [public]])
    leaf = _leaf_digest()
    observed = asyncio.run(_external(observer, 'readiness'))
    require(observed == {'readiness': [['sabalanerp.com', public, 301, 200, leaf],
                                       ['inquiry.sabalanerp.com', public, 301, 410, leaf]]})
    return observed
