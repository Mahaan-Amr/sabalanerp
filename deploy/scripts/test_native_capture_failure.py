"""Exercise the protected shell's CAPTURE boundary without a deployment host."""
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

import native_private_session as session
import native_source_fence as fence
from docker_engine_controller import Blocked


class CaptureFailure(unittest.TestCase):
    def run_capture(self, overrides=''):
        script = Path(__file__).with_name('deploy.sh').read_text()
        start = script.index('if [ "$NATIVE_TRANSFER" -eq 1 ]; then', script.index('SESSION_PREPARED=1\n\nif ! try_acquire_advisory'))
        end = script.index('run_backend node dist/scripts/deployment-notify.js retry-blocker', start)
        harness = """
set -eu
NATIVE_TRANSFER=1 SESSION_PREPARED=1 ADVISORY_PID=$$
DEPLOYMENT_ID=op DEPLOYMENT_RELEASE_ID=release DEPLOYMENT_TARGET_COMMIT=commit
DB_LEASE_ACQUIRED=0 DRAINED_EARLY=0 MUTATION_STARTED=0 MAINTENANCE_ACTIVE=0
PUBLIC_TRAFFIC_OPEN=0 NATIVE_STARTED=0 CONFIGURATION_ACTIVE=0 ERP_EDGE_TRANSITION=NONE
child_exit=1
native_preflight_proof() { return 0; }
control() { echo "$1"; }
cleanup_locks() { echo cleanup; }
trap 'echo recovery' EXIT
exec 7>/dev/null 8</dev/null
""" + overrides + """
(exit "$child_exit") &
native_pid=$!
"""
        return subprocess.run(['sh', '-c', harness + script[start:end]], capture_output=True, text=True)

    def test_child_failure_with_intact_preflight_aborts_without_maintenance(self):
        result = self.run_capture()
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(result.stdout.splitlines(), ['cancel-preflight', 'cleanup'], result.stderr)

    def test_ambiguous_or_protected_failure_still_enters_recovery(self):
        for change in ('child_exit=0', 'child_exit=127', 'DB_LEASE_ACQUIRED=1', 'DRAINED_EARLY=1',
                       'DEPLOYMENT_PREMUTATION_MAINTENANCE_HANDOFF_SHA256=present',
                       'MAINTENANCE_ACTIVE=1', 'MUTATION_STARTED=1', 'PUBLIC_TRAFFIC_OPEN=1',
                       'native_preflight_proof() { return 1; }', 'control() { return 1; }'):
            with self.subTest(change=change):
                result = self.run_capture(change)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertEqual(result.stdout.splitlines(), ['recovery'], result.stderr)


class PreflightProof(unittest.TestCase):
    def setUp(self):
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(fence, 'DIRECTORY', directory))
        self.path = directory / 'session.json'
        self.path.write_text(json.dumps(dict(deploymentId='op', releaseId='new',
            targetCommit='b'*40, phase='PREFLIGHT', bootstrap=False)))
        self.entry = dict(deploymentId='op', phase='PREFLIGHT', event='deployment-prepared',
                          at='2026-12-18T12:00:00Z')
        self.states = {'state.json': dict(mode='NORMAL', updatedAt='2026-12-18T10:00:00Z'),
                       'deployment-runtime-native.json': dict(runtime='live')}

        def read_state(path):
            value = self.states.get(path.name)
            return (value, json.dumps(value).encode()) if value is not None else (None, None)

        self.enterContext(patch.object(fence.owner, 'read_state', side_effect=read_state))
        self.enterContext(patch.object(fence.owner, 'verify_standalone'))
        fleet = {name: dict(container=name, image='image-' + name)
                 for name in ('backend', 'frontend', 'nginx', 'postgres')}
        arm = dict(release=dict(release='old', commit='a'*40, system='10', oid='20'), fleet=fleet,
                   activeSha256=hashlib.sha256(b'{"runtime": "live"}').hexdigest())
        self.enterContext(patch.object(session, '_armed_release', return_value=arm))
        self.bridge = Mock(pin=dict(systemIdentifier='10', databaseOid='20'),
                           containers={k: (k, v['image']) for k, v in fleet.items()},
                           _snapshot=(None, {k: '2026-12-18T11:00:00Z' for k in fleet}))
        self.enterContext(patch.object(session.native_owner_bridge, 'capture', return_value=self.bridge))
        self.sql = self.enterContext(patch('native_source._direct', return_value=b't\n'))

    def prove(self):
        with patch('sys.stdin', io.StringIO(json.dumps(dict(ok=True, entries=[self.entry])))):
            session._preflight_proof(self.path.parent / 'arm', 'sha', self.path, 'op', 'new', 'b'*40)

    def test_normal_state_requires_quiescent_auxiliary_owners(self):
        self.prove()
        for name, fmt in [('deployment-bootstrap-native.json', 'sabalan-bootstrap-native/v1'),
                          ('deployment-file-adoption-native.json', 'sabalan-protected-file-adoption-native/v1')]:
            quiet = dict(format=fmt, phase='QUIESCENT', nativeReaped=True, databaseQuiet=True)
            for change in (dict(phase='ACTIVE'), dict(nativeReaped=False), dict(databaseQuiet=False),
                           dict(format='other'), dict(databaseQuiet=1)):
                with self.subTest(name=name, change=change), self.assertRaises(Blocked):
                    self.states[name] = {**quiet, **change}
                    self.prove()
            self.states[name] = dict(format=fmt, phase="QUIESCENT")
            with self.assertRaises(Blocked):
                self.prove()
            self.states[name] = quiet
            self.prove()

    def test_active_lease_or_restarted_ingress_cannot_cancel(self):
        self.sql.return_value = b'f\n'
        with self.assertRaises(Blocked):
            self.prove()
        self.sql.return_value = b't\n'
        self.bridge._snapshot[1]['nginx'] = '2026-12-18T12:00:01Z'
        with self.assertRaises(Blocked):
            self.prove()


if __name__ == '__main__':
    unittest.main()
