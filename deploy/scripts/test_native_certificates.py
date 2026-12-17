import configparser
from pathlib import Path
import os
import subprocess
import tempfile
import unittest

import native_certificates


class MountContract(unittest.TestCase):
    def test_only_read_only_views_of_existing_certbot_volumes(self):
        for suffix, destination in [('conf', '/etc/letsencrypt'), ('www', '/var/www/certbot')]:
            unit = Path(__file__).parents[1] / 'host-ingress' / (
                destination.strip('/').replace('/', '-') + '.mount')
            config = configparser.ConfigParser()
            config.read_string(unit.read_text())
            self.assertEqual(config['Mount']['What'],
                             f'/var/lib/docker/volumes/sabalanerp_certbot_{suffix}/_data')
            self.assertEqual(config['Mount']['Where'], destination)
            self.assertEqual(set(config['Mount']['Options'].split(',')),
                             {'bind', 'ro', 'nodev', 'nosuid', 'noexec'})
            self.assertIn('nginx.service', config['Unit']['Before'].split())



@unittest.skipUnless(hasattr(os, 'geteuid') and os.geteuid() == 0, 'Linux root fixture')
class CertificatePreflight(unittest.TestCase):
    def setUp(self):
        fixture = tempfile.TemporaryDirectory()
        self.addCleanup(fixture.cleanup)
        self.root = Path(fixture.name)
        volumes = self.root / 'var/lib/docker/volumes'
        self.conf = volumes / 'sabalanerp_certbot_conf/_data'
        self.www = volumes / 'sabalanerp_certbot_www/_data'
        self.www.mkdir(parents=True)
        (self.root / 'etc').mkdir()
        self.live = self.conf / 'live/sabalanerp.com'
        self.archive = self.conf / 'archive/sabalanerp.com'
        self.live.mkdir(parents=True)
        self.archive.mkdir(parents=True)
        self.key = self.archive / 'privkey3.pem'
        self.issue('sabalanerp.com,inquiry.sabalanerp.com')
        for name in ('fullchain', 'privkey'):
            (self.live / f'{name}.pem').symlink_to(
                f'../../archive/sabalanerp.com/{name}3.pem')

    def issue(self, names, days=30):
        subprocess.run(['openssl', 'req', '-new', '-x509', '-nodes', '-days', str(days),
                        '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
                        '-subj', '/CN=sabalanerp.com', '-addext',
                        'subjectAltName=DNS:' + names.replace(',', ',DNS:'),
                        '-keyout', self.key, '-out', self.archive / 'fullchain3.pem'],
                       check=True, capture_output=True)

    def test_existing_sources_and_absent_destinations_are_left_untouched(self):
        challenge = self.www / 'token'
        challenge.write_bytes(b'original')
        native_certificates.check_sources(self.root)
        self.assertEqual(challenge.read_bytes(), b'original')
        self.assertFalse((self.root / 'etc/letsencrypt').exists())
        self.assertFalse((self.root / 'var/www/certbot').exists())

    def test_refuses_redirected_or_exposed_key(self):
        link = self.live / 'privkey.pem'
        link.unlink()
        link.symlink_to(self.key)
        with self.assertRaises(ValueError):
            native_certificates.check_sources(self.root)
        link.unlink()
        link.symlink_to('../../archive/sabalanerp.com/privkey3.pem')
        self.key.chmod(0o644)
        with self.assertRaises(ValueError):
            native_certificates.check_sources(self.root)

    def test_requires_both_names_and_matching_key(self):
        self.issue('sabalanerp.com')
        with self.assertRaises(ValueError):
            native_certificates.check_sources(self.root)
        self.key.rename(self.archive / 'other')
        self.issue('sabalanerp.com,inquiry.sabalanerp.com')
        (self.archive / 'other').replace(self.key)
        with self.assertRaises(ValueError):
            native_certificates.check_sources(self.root)

    def test_requires_exclusive_flock_on_original_named_file(self):
        import fcntl
        lock = self.root / 'opt/sabalanerp/.deploy-state/deployment.lock'
        lock.parent.mkdir(parents=True)
        with lock.open('xb') as stream:
            fd = stream.fileno()
            with self.assertRaises(ValueError):
                native_certificates.preflight(self.root, fd)
            fcntl.flock(fd, fcntl.LOCK_EX)
            native_certificates.preflight(self.root, fd)
            lock.unlink()
            lock.touch()
            with self.assertRaises(ValueError):
                native_certificates.preflight(self.root, fd)

    def test_expired_leaf_is_rejected(self):
        leaf = self.archive / 'fullchain3.pem'
        expired = subprocess.run(['openssl', 'x509', '-in', leaf, '-signkey', self.key,
                                  '-days', '-1'], check=True, capture_output=True)
        leaf.write_bytes(expired.stdout)
        with self.assertRaises(ValueError):
            native_certificates.check_sources(self.root)

    def test_refuses_dangling_destination_or_substituted_source(self):
        dest = self.root / 'etc/letsencrypt'
        dest.symlink_to(self.root / 'missing')
        with self.assertRaises(ValueError):
            native_certificates.check_sources(self.root)
        dest.unlink()
        self.www.rename(self.root / 'replacement')
        self.www.symlink_to(self.root / 'replacement')
        with self.assertRaises(ValueError):
            native_certificates.check_sources(self.root)
