import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from native_boot_inspect import inspect_host


def save(path, value):
    raw = (json.dumps(value, sort_keys=True, separators=(',', ':')) + '\n').encode()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(raw)
    path.chmod(0o600)
    return hashlib.sha256(raw).hexdigest()


class BootInspection(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.boot = self.root / 'proc/sys/kernel/random/boot_id'
        self.boot.parent.mkdir(parents=True)
        self.boot.write_text('127eff84-4b6c-4c80-a412-a98c5aa18281\n')
        directory = self.root / 'var/lib/docker/volumes/sabalanerp_recovery_coordination/_data'
        self.claim = directory / 'deployment-runtime-native.json'
        self.active = save(self.claim, dict(format='sabalan-runtime-native/v1',
            phase='ACTIVE', role='standalone', guardian=dict(bootId='bb940c13-ea16-4557-b396-f083a471dc45')))
        self.arm = self.root / 'opt/sabalanerp/.deploy-state' / ('runtime-' + self.active + '.json')
        self.digest = save(self.arm, dict(activeSha256=self.active, release=dict(native={'private': 'SECRET'})))

    def report(self):
        return inspect_host(self.root, self.active, self.digest, lambda name: 'inactive')

    def test_prior_active_survived_reboot_without_admission(self):
        report = self.report()
        self.assertEqual(report['boot'], 'changed')
        self.assertEqual(report['paths']['/run/sabalan-policy/admitted'], 'missing')
        self.assertEqual(report['units']['sabalan-runtime.socket'], 'inactive')
        self.assertNotIn('SECRET', json.dumps(report))
        self.assertFalse((self.root / 'run').exists())

    def test_malformed_guardian_cannot_imply_reboot(self):
        claim = json.loads(self.claim.read_bytes())
        claim['guardian']['bootId'] = 'SECRET'
        self.active = save(self.claim, claim)
        self.digest = save(self.arm.with_name('runtime-' + self.active + '.json'),
                           dict(activeSha256=self.active, release=dict(native={'private': 'SECRET'})))
        report = self.report()
        self.assertEqual(report['boot'], 'unknown')
        self.assertNotIn('SECRET', json.dumps(report))

    def test_stale_arm_or_replaced_claim_cannot_confirm_prior_boot(self):
        for file in (self.arm, self.claim):
            with self.subTest(file=file.name):
                original = file.read_bytes()
                file.write_bytes(original + b' ')
                report = self.report()
                self.assertEqual(report['boot'], 'unknown')
                self.assertEqual(report['activeDigest'], 'mismatch' if file == self.claim else 'match')
                self.assertEqual(report['armDigest'], 'mismatch' if file == self.arm else 'match')
                file.write_bytes(original)

    def test_redirected_parent_cannot_supply_arm_or_admission(self):
        actual = self.arm.parent.rename(self.arm.parent.with_name('other'))
        self.arm.parent.symlink_to(actual)
        (self.root / 'run').mkdir()
        (self.root / 'run/sabalan-policy').symlink_to(actual)
        save(actual / 'admitted', {'token': 'SECRET'})
        report = self.report()
        self.assertEqual(report['boot'], 'unknown')
        self.assertEqual(report['paths']['/run/sabalan-policy/admitted'], 'unsafe')
        self.assertNotIn('SECRET', json.dumps(report))


if __name__ == '__main__':
    unittest.main()
