"""Exercise the protected shell's CAPTURE boundary without a deployment host."""
from pathlib import Path
import subprocess
import unittest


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


if __name__ == '__main__':
    unittest.main()
