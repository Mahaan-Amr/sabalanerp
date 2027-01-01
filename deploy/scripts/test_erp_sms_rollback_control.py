import unittest
from unittest.mock import patch
from types import SimpleNamespace
import erp_sms_checkpoint_control as c
t = c.transport
sha = 'a' * 64
image = 'sha256:' + sha
release = '20261230T010200Z-abcdef1234567890-release'
app = 'b' * 40
plan = dict(
    uploadPolicy='no-malware-scan',
    applicationCommit=app,
    target=dict(composeFile='docker-compose.prod.yml', qaPlanSha256=None), inquirySourceCommit=None,
    images=dict(backend=dict(image=image)))
session = dict(
    owner='test', leaseToken=sha, bootstrap=False,
    controlImage=image, releaseId=release, deploymentId='deploy-' + release,
    targetCommit=app,
    rollbackReleaseSet=dict.fromkeys(('backend', 'postgres', 'frontend', 'nginx'), 'sha256:' + '1' * 64),
    previousApplicationTopology='erp-only', targetApplicationTopology='erp-only',
    maintenanceImages=dict(format='sabalan-maintenance-image-binding/v2', planSha256=sha, content=plan))
env = dict(
    SABALAN_DATABASE_TRANSPORT=t.TRANSPORT, BACKEND_RUNTIME_ROLE='control',
    DEPLOYMENT_CHECKPOINT_RUNTIME_USER=t.RUNTIME,
    RECOVERY_COORDINATION_DIR='/app/recovery-coordination',
    DEPLOYMENT_LOCAL_ROLLBACK_KEY_FILE='/run/deployment-secrets/local-rollback-key',
    DEPLOYMENT_REMOTE_RECOVERY_PUBLIC_KEY_FILE='/run/deployment-secrets/remote-recovery-public.pem',
    DEPLOYMENT_REMOTE_MOUNT='/app/deployment-remote',
    DEPLOYMENT_REPORT_DIR='/app/deployment-reports', DATABASE_URL='fixture')
volumes = [dict(type='bind',
    target=k, source=v, read_only=k.startswith('/run')) for k, v in [('/run/sabalan-postgres', '/run/sabalan-postgres'),
            ('/run/deployment-secrets', '/private'),
            ('/app/deployment-remote', '/mnt/sabalanerp-independent-recovery'),
            ('/app/deployment-reports', '/opt/sabalanerp/reports/deploy')]]
graph = dict(
    name='sabalanerp', services=dict(deployment=dict(volumes=volumes, environment=env, group_add=['123'])))
identity = dict(
    socketGid=123, auth='scram', socketDirectory='/run/sabalan-postgres',
    database='sabalanerp', peerRole='owner', operator='owner')
control = dict(
    Id=image,
    Config=dict(WorkingDir='/app', Labels={'io.sabalan.performance.source-commit': app}, Env=[]))


class Terminal(unittest.TestCase):
    @patch.object(t, 'verify_fleet_graph')
    @patch.object(t.owner, 'database_transport', return_value=(SimpleNamespace(username='owner'), None, None))
    def test_cancel_unactivated_maintenance_cannot_open_traffic(self, *mocks):
        def render(phase, **values):
            return c._drained_command(session=dict(session, phase=phase, **values), action='abort-requested',
                                      graph=graph, identity=identity, image_inspect=control)
        args, environment = render('MAINTENANCE_REQUESTED')
        self.assertEqual(args[-3:], ['node', 'dist/scripts/deployment-control.js', 'finish'])
        self.assertEqual(environment['DEPLOYMENT_PHASE'], 'ABORTED')
        self.assertNotIn('DEPLOYMENT_GATE_MODE', environment)
        for phase in ['PREFLIGHT','LEASE_ACQUIRED','TRAFFIC_BLOCKED','SERVICES_DRAINED',
                      'MUTATION_STARTED','ROLLBACK_STARTED','GATES_PASSED','TRAFFIC_OPENED']:
            self.assertRaises(ValueError, render, phase)
        self.assertRaises(ValueError, render, 'MAINTENANCE_REQUESTED', purpose='biometric-pc03')


    @patch.object(t, 'verify_fleet_graph')
    @patch.object(t.owner, 'database_transport', return_value=(SimpleNamespace(username='owner'), None, None))
    def test_pre_mutation_return_is_not_a_release_or_rollback(self, *mocks):
        for action, executable in [('previous-gates','dist/scripts/deployment-gates.js'),
                                   ('previous-off','maintenance-off'),('previous-reclose','maintenance-on'),
                                   ('finish-aborted','finish')]:
            def render(phase, **kwargs):
                return c._drained_command(session=dict(session, phase=phase, **kwargs), action=action,
                                          graph=graph, identity=identity, image_inspect=control)
            args, environment = render('TRAFFIC_BLOCKED')
            self.assertEqual(args[-1], executable)
            self.assertEqual(environment['DEPLOYMENT_PHASE'], 'ABORTED' if action=='finish-aborted' else 'TRAFFIC_BLOCKED')
            self.assertEqual(environment.get('DEPLOYMENT_GATE_MODE'), 'PREVIOUS_UNCHANGED' if action=='previous-gates' else None)
            for phase in ['LEASE_ACQUIRED','SERVICES_DRAINED','MUTATION_STARTED','ROLLBACK_STARTED','GATES_PASSED','TRAFFIC_OPENED']:
                self.assertRaises(ValueError, render, phase)
            self.assertRaises(ValueError, render, 'TRAFFIC_BLOCKED', purpose='biometric-pc03')

    @patch.object(t, 'verify_fleet_graph')
    @patch.object(t.owner, 'database_transport', return_value=(SimpleNamespace(username='owner'), None, None))
    def test_selectors(self, *mocks):
        for selector, command, phase in (('rollback-off', 'maintenance-off', 'ROLLBACK_STARTED'),
            ('rollback-reclose', 'maintenance-on', 'ROLLBACK_STARTED'),
            ('finish-rollback-recovery', 'finish', 'RECOVERY_REQUIRED'),
            ('notify-rollback', 'dist/scripts/deployment-notify.js', 'ROLLBACK_STARTED'),
            ('finish-rollback', 'finish', 'ROLLED_BACK'),
            ('finish-rollback-notice-failure', 'finish', 'COMPLETED_WITH_NOTIFICATION_FAILURE')):
            with self.subTest(selector=selector):

                def render(source='ROLLBACK_STARTED', after=True,
                    action=selector):
                    return c._drained_command(session=dict(session, phase=source),
                    action=action,
                    after_retention=after,
                    retention_sha256=sha, graph=graph, identity=identity,
                    image_inspect=control)
                for source in ('TRAFFIC_OPENED', 'MUTATION_STARTED', 'GATES_PASSED', 'RELEASE_STARTED'):
                    self.assertRaises(ValueError, render, source)
                self.assertRaises(ValueError, render, after=False)
                for action in ('finish-success', 'maintenance-off', 'notify-success', 'finish-notice-failure'):
                    self.assertRaises(ValueError, render,
                    action=action)
                argv, env = render()
                self.assertEqual(argv[-1], command)
                self.assertEqual(env['DEPLOYMENT_PHASE'], phase)
                if selector not in ('rollback-off', 'rollback-reclose'):
                    self.assertEqual(env['DEPLOYMENT_RESULT'], 'RECOVERY_REQUIRED' if phase == 'RECOVERY_REQUIRED' else 'ROLLED_BACK')
                    self.assertEqual(env['DEPLOYMENT_ORIGINAL_RESULT'], 'ROLLED_BACK' if phase == 'COMPLETED_WITH_NOTIFICATION_FAILURE' else '')

    @patch.object(t, 'verify_fleet_graph')
    @patch.object(t.owner, 'database_transport', return_value=(SimpleNamespace(username='owner'), None, None))
    def test_return_from_stopped_enrollment_only(self, *mocks):
        def render(phase, retained=True, report=None):
            return c._drained_command(session=dict(session, phase=phase), action='begin-rollback-558',
                return_report=report, after_retention=retained, retention_sha256=sha, graph=graph, identity=identity, image_inspect=control)
        for phase in ('MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED'):
            argv, env = render(phase)
            self.assertEqual((argv[-1], env['DEPLOYMENT_PHASE']), ('transition', 'ROLLBACK_STARTED'))
            self.assertRaises(ValueError, render, phase, False)
        report = dict(checkpoint='a'*64,started='2026-01-02T00:00:00.123456Z',paper='b'*64,
                      receipt=None,digest='c'*64,size=4096)
        argv, env = render('GATES_PASSED',report=report)
        self.assertEqual((argv[-1],env['DEPLOYMENT_PHASE']),('transition','ROLLBACK_STARTED'))
        self.assertRaises(ValueError, render, 'GATES_PASSED', report=dict(report,digest='invalid'))
        self.assertRaises(ValueError, render, 'GATES_PASSED', False, report)
        self.assertRaises(ValueError, render, 'RELEASE_STARTED', report=report)
        self.assertRaises(ValueError, render, 'TRAFFIC_OPENED', report=report)
        for phase in ('TRAFFIC_OPENED', 'RECOVERY_REQUIRED', 'GATES_PASSED', 'ROLLBACK_STARTED'):
            self.assertRaises(ValueError, render, phase)
