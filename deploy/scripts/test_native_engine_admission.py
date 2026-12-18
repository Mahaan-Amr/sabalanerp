import hashlib
import json
import unittest
from unittest.mock import patch

from docker_engine_controller import Blocked
import native_engine_admission as admission


def encode(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


class AdmissionTest(unittest.TestCase):
    def setUp(self):
        enrolled = encode(dict(format='sabalan-native-recovery/v1', postgresPinSha256='a'*64,
                               nginxBinarySha256='b'*64, nginxUnitSha256='c'*64,
                               nginxConfigSha256='d'*64, policySha256='e'*64))
        self.files = {'native-recovery.json': enrolled, 'key': b'private',
                      'known_hosts': b'1.1.1.1 ssh-ed25519 '
                                     b'AAAAC3NzaC1lZDI1NTE5AAAAIGFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFh\n'}
        self.decision = dict(format='sabalan-engine-admission/v1', operation='op',
                             release='current', commit='a'*40, source='29.2.1', target='29.10.2',
                             outage='authorized', public='8.8.8.8', observer='1.1.1.1',
                             enrollment=digest(enrolled), key=digest(b'private'),
                             knownHosts=digest(self.files['known_hosts']))
        self.enterContext(patch.object(admission, '_read', side_effect=self.read))
        self.site = admission.NativeEngineAdmission('op', 'current', 'a'*40)

    def read(self, path, *args):
        return encode(self.decision) if path.name == 'engine-admission.json' else self.files[path.name]

    def test_settings_are_bound_to_operation_and_immutable_across_reads(self):
        settings = self.site.settings()
        self.assertEqual(settings['public_address'], '8.8.8.8')
        settings['enrollment'].clear()
        self.assertEqual(self.site.settings()['enrollment']['format'], 'sabalan-native-recovery/v1')
        for field, value in [('operation', 'other'), ('observer', '8.8.8.8'), ('public', '8.8.4.4'),
                             ('commit', 'b'*40), ('key', 'c'*64), ('outage', 'pending')]:
            with self.subTest(field=field), patch.dict(self.decision, {field: value}), self.assertRaises(Blocked):
                self.site.settings()

    def chain(self):
        records = []
        for name in ('docker-ce', 'docker-ce-cli', 'docker-ce-rootless-extras'):
            for version in ('29.2.1', '29.10.2'):
                pin = f'{version}-1~ubuntu.24.04~noble'
                file = f'{name}_{pin}_amd64.deb'
                data = self.files[file] = file.encode()
                records.append(f'Package: {name}\nArchitecture: amd64\nVersion: 5:{pin}\n'
                               f'SHA256: {digest(data)}\nSize: {len(data)}')
        index = self.files['Packages'] = '\n\n'.join(records).encode()
        self.files.update(InRelease=b'signed', **{'docker.gpg': b'keyring'})
        self.metadata = (b'Architectures: amd64 arm64 armhf s390x ppc64el\n'
                         b'Components: stable edge test nightly\n'
                         b'Label: Docker CE\nOrigin: Docker\nSuite: noble\n')
        payload = (f'SHA256:\n {digest(index)} {len(index)} '
                   'stable/binary-amd64/Packages\n').encode()
        self.signature = b'[GNUPG:] VALIDSIG ' + b'A'*40 + b' 2026 1 0 4 0 1 8 01 9DC858229FC7DD38854AE2D88D81803C0EBFCD88'
        def run(args, **kwargs):
            from subprocess import CompletedProcess
            if args[0] == '/usr/bin/dpkg-deb':
                return CompletedProcess(args, 0, next(self.archives))
            if args[0] == '/usr/bin/gpgv':
                return CompletedProcess(args, 0, self.metadata + payload, self.signature)
            return CompletedProcess(args, 0, encode(dict(packageCount=6, totalBytes=89614864, mutationAllowed=False)))
        self.enterContext(patch('subprocess.run', side_effect=run))

    def test_signed_chain_requires_docker_primary_and_every_archive(self):
        self.chain()
        gate = 'signed-package-chain'
        self.assertRegex(self.site.evidence('op', gate), '^[0-9a-f]{64}$')
        for file in ('Packages', 'docker-ce-cli_29.2.1-1~ubuntu.24.04~noble_amd64.deb'):
            with patch.dict(self.files, {file:b'other'}), self.assertRaises(Blocked):
                self.site.evidence('op', gate)
        self.signature = self.signature[:-1] + b'0'
        with self.assertRaises(Blocked):
            self.site.evidence('op', gate)

    def test_signed_chain_requires_unambiguous_docker_noble_metadata(self):
        self.chain()
        gate = 'signed-package-chain'
        original = self.metadata
        self.metadata += b'Codename: noble\n'
        self.assertRegex(self.site.evidence('op', gate), '^[0-9a-f]{64}$')
        for line in self.metadata.splitlines(keepends=True):
            for replacement in (line + line, line + line.lower(), line.split(b':')[0] + b': other\n',
                                line + b' conflict\n', b''):
                if not replacement and line.startswith(b'Codename:'):
                    continue
                with self.subTest(line=line, replacement=replacement), self.assertRaises(Blocked):
                    self.metadata = (original + b'Codename: noble\n').replace(line, replacement)
                    self.site.evidence('op', gate)

    def test_require_the_reviewed_buildkit_transition_and_original_daemon(self):
        self.chain()
        dep = b'\ndep\tgithub.com/moby/buildkit\t'
        original = b'github.com/moby/buildkit/solver/llbsolver.filterHistoryEvents'
        target = b'github.com/moby/buildkit/solver/llbsolver/history.filterHistoryEvents'
        old = b'\x7fELF' + (dep + b'v0.27.1\th1:old\n')*2 + (b'\0' + original + b'\0')*2
        new = b'\x7fELF' + (dep + b'v0.35.2\th1:new\n')*2 + (b'\0' + target + b'\0')*2
        self.files['dockerd'] = old
        gate = 'owner-outage-and-vendor-coverage'
        import io
        import tarfile
        def archive(data):
            output = io.BytesIO()
            with tarfile.open(fileobj=output, mode='w') as stream:
                info = tarfile.TarInfo('./usr/bin/dockerd')
                info.size = len(data)
                stream.addfile(info, io.BytesIO(data))
            return output.getvalue()
        def evidence(source, destination):
            self.archives = iter([archive(source), archive(destination)])
            return self.site.evidence('op', gate)

        pins = {old: '659c85d251c0780e79daf2e77ec1a702d160b479243afa177ec6dad22cab911f',
                new: 'd96378a79a07464dd168b54ab15a97285e32e5f93ad13bee58d568508bae3395'}
        self.enterContext(patch.object(admission, '_digest', side_effect=lambda raw: pins.get(raw, digest(raw))))
        for source, destination in ((old, new+b'changed'), (old+b'changed', new)):
            with patch.dict(self.files, dockerd=source), self.assertRaises(Blocked):
                evidence(source, destination)
        self.assertRegex(evidence(old, new), '^[0-9a-f]{64}$')
        # Preserve the expected digest to exercise marker checks independently.
        for invalid in (new.replace(target, b'', 1), new[4:], new.replace(target, original), new.replace(target, target+b'.func1'),
                        new+b'\0'+original+b'\0', new.replace(b'v0.35.2', b'v0.27.1', 1),
                        new.replace(dep, b'', 1), new+dep+b'v0.35.2\th1:new\n',
                        new.replace(b'h1:new', b'h1:other', 1)):
            with self.subTest(invalid=invalid), patch.dict(pins, {invalid: pins[new]}), self.assertRaises(Blocked):
                evidence(old, invalid)
        self.files['dockerd'] += b'changed'
        with self.assertRaises(Blocked):
            evidence(old, new)

    def test_require_exact_public_routes_and_two_observed_origins(self):
        gate = 'observer-readiness'
        routes = [['8.8.8.8'], ['8.8.8.8']]
        response = dict(readiness=[['sabalanerp.com', '8.8.8.8', 301, 200, 'a'*64],
                                   ['inquiry.sabalanerp.com', '8.8.8.8', 301, 410, 'a'*64]])
        from subprocess import CompletedProcess
        def run(args, **kwargs):
            payload = routes if args[0] == '/usr/bin/python3' else [{'addr_info':[{'local':'127.0.0.1'}]}]
            return CompletedProcess(args, 0, encode(payload))
        with patch('subprocess.run', side_effect=run), \
                patch('native_boundary._leaf_digest', return_value='a'*64), \
                patch('native_boundary._external', return_value=response):
            self.assertRegex(self.site.evidence('op', gate), '^[0-9a-f]{64}$')
            routes[0].append('::1')
            with self.assertRaises(Blocked):
                self.site.evidence('op', gate)
            routes[0].pop()
            response['readiness'].pop()
            with self.assertRaises(Blocked):
                self.site.evidence('op', gate)

    def test_digest_alone_cannot_qualify_an_incomplete_enrollment_or_malformed_key(self):
        for name, field, invalid in [('native-recovery.json', 'enrollment',
                                      encode(dict(format='sabalan-native-recovery/v1'))),
                                     ('known_hosts', 'knownHosts', b'1.1.1.1 ssh-ed25519 AAAA\n')]:
            with self.subTest(name=name), patch.dict(self.files, {name:invalid}), \
                    patch.dict(self.decision, {field:digest(invalid)}), self.assertRaises(Blocked):
                self.site.settings()
