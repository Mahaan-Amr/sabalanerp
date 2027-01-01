from io import BytesIO
from pathlib import Path
import sys
import unittest
from unittest.mock import Mock, patch

import erp_sms_stage_channel as primary
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts'))
try:
    import erp_sms_workstation_owner as workstation
finally:
    sys.path.pop(0)


class Transfer(unittest.TestCase):
    def test_long_lived_observers_keep_original_transport_and_distinguish_ssh_loss(self):
        relay = workstation.relay
        for module, method, unit, expected in [
                ('erp_sms_stage_channel', '_watch', None, 9),
                ('erp_release_operator', '_supervise_sms', 'a'*64, 9),
                ('erp_sms_source_peer', '_read_pipe', None, 2)]:
            argv = relay._ssh_bootstrap('/root/test', {}, module, method, (), False, unit=unit)
            self.assertIn('-oServerAliveInterval=10',argv)
            self.assertIn('-oServerAliveCountMax='+str(expected),argv)
            self.assertIn('-oStrictHostKeyChecking=yes',argv)
            self.assertIn('-oControlPath=none',argv)
            carriers = [a for a in argv if a.startswith('-oProxyCommand=')]
            self.assertEqual(len(carriers), int(expected == 9))
            if carriers:
                self.assertIn(' -ISB ', carriers[0])
                self.assertIn('erp_observer_transport.py', carriers[0])
                self.assertEqual(argv[-2], 'sabalan-prod')
        for stage, service, expired, result in [
                (255, None, False, 'ERP_SMS_STAGE_SSH_LOST'),
                (1, 255, True, 'ERP_SMS_UNIT_SSH_LOST'),
                (0, None, False, 'ERP_SMS_WORKSTATION_HOLD'),
                (1, None, True, 'ERP_SMS_WORKSTATION_TIMEOUT')]:
            self.assertEqual(workstation._channel_failure(stage,service,expired),result)

    def test_fragmented_input_and_exact_length(self):
        for size in (1, 200, 4096):
            with self.subTest(size=size):
                data = bytearray(b'x' * size)
                pipe = BytesIO()
                workstation._send_pc03(pipe, data)
                self.assertEqual(data, bytes(size))
                self.assertEqual(len(pipe.getvalue()), 4098)
                self.assertEqual(self.receive(pipe.getvalue()), b'x' * size)

    def test_malformed_lengths_padding_and_extra_input(self):
        for msg in (bytes(4098), b'\x10\x01' + bytes(4096), b'\x00\x01xY' + bytes(4094),
                    b'\x00\x01x' + bytes(4094), b'\x00\x01x' + bytes(4096)):
            with self.assertRaises(ValueError):
                self.receive(msg)

    def receive(self, msg):
        pipe = BytesIO(msg)
        poll = Mock()
        poll.poll.side_effect = lambda _: [(0, 1)] if pipe.tell() < len(msg) else []
        sent = []
        def send(frame):
            sent.append(bytes(frame))
            return len(frame)
        stream = Mock()
        stream.send.side_effect = send
        def read(fd, views):
            return pipe.readinto(views[0][:333])
        with patch.object(primary, 'select', Mock(POLLIN=1, poll=Mock(return_value=poll))), patch.object(
                primary, 'os', Mock(readv=read, write=Mock(return_value=5))) as system:
            primary._send_private_frame(stream, Mock())
            system.write.assert_called_once_with(1, b'PC03\n')
        self.assertEqual(len(sent), 1)
        return sent[0]

    def test_digest_precedes_custody_and_rejects_other_frames(self):
        valid = b'BOUND ' + b'a'*64 + b'\n'
        self.assertTrue(primary._matches_stage(valid, primary._STAGES[0]))
        self.assertEqual(workstation._binding(BytesIO(valid)), 'a'*64)
        for frame in (valid.upper(), valid[:-1], valid[:-2]+b'\n', b'BEFORE\n', valid[:-1]+b'0\n'):
            self.assertFalse(primary._matches_stage(frame, primary._STAGES[0]))
            with self.assertRaises((ValueError, RuntimeError)):
                workstation._binding(BytesIO(frame))

class IssuerRelay(unittest.TestCase):
    def test_two_fresh_challenges_only(self):
        import json
        operation = 'a'*64
        selector = (operation, 'installation-preflight','installation-gate')
        encode = lambda x: (json.dumps(x, separators=(',', ':'))+'\n').encode()
        frames = [encode(dict(format='sabalan-biometric-observe/v1',operationId=operation,
                              command=selector[1],kind=selector[2],nonce=n*64)) for n in 'bc']
        replies = [b'{"source":{}}\n', b'{"source":{"fresh":true}}\n']
        response = b''.join(len(x).to_bytes(4,'big')+x for x in replies)
        primary, backup = Mock(), Mock()
        primary.stdin, backup.stdin = BytesIO(), BytesIO()
        primary.stdout, backup.stdout = BytesIO(response), BytesIO(b''.join(frames))
        workstation._forward_reviews(primary, backup, selector, lambda:None)
        self.assertEqual(primary.stdin.getvalue(), b''.join(frames))
        self.assertEqual(backup.stdin.getvalue(), b''.join(replies))
        primary.stdout, backup.stdout = BytesIO(response), BytesIO(frames[0]*2)
        with self.assertRaises(RuntimeError):
            workstation._forward_reviews(primary, backup, selector, lambda:None)


class IntegratedRegistration(unittest.TestCase):
    scope = dict(operator_commit='a'*40, operation='deploy-20261231T100000Z-'+'b'*16+'-release',
                 target='c'*40, manifest_digest='d'*64, registry_digest='e'*64, maintenance='f'*64,
                 comparison='1'*64, installation_approval='2'*64)

    def test_same_installer_and_bound_digest_survive_preflight_only_until_registration(self):
        source = bytearray(b'installer')
        frames = []
        def launch(**kw):
            frames.append(kw['pc03'])
            workstation._send_pc03(BytesIO(), kw['pc03'])
            return workstation._binding(BytesIO(b'BOUND '+b'3'*64+b'\n'))

        def register(**kw):
            frames.append(kw.pop('pc03'))
            self.assertEqual(frames[-1], b'installer')
            self.assertEqual(kw, dict(binding='3'*64, **{k:self.scope[k] for k in
                ('operator_commit', 'operation', 'target', 'maintenance')}))
            return 'deploy-pc03-'+'4'*32

        with patch.object(workstation, '_launch_reviewed', launch), patch.object(
                workstation, '_register_after_release', register):
            result = workstation._run_reviewed_release_and_register_pc03(**self.scope, pc03=source)
        self.assertEqual(result, 'deploy-pc03-'+'4'*32)
        self.assertEqual([source, *frames], [bytes(9)]*3)

    def test_rollback_or_missing_binding_never_starts_registration(self):
        for failure in (RuntimeError('ERP_SMS_RELEASE_ROLLED_BACK'), TimeoutError(), None, 'a'*63):
            with self.subTest(failure=failure):
                source = bytearray(b'installer')
                def launch(**kw):
                    if isinstance(failure, Exception):
                        raise failure
                    return failure
                with patch.object(workstation, '_launch_reviewed', launch), patch.object(
                        workstation, '_register_after_release') as register:
                    with self.assertRaises((RuntimeError, TimeoutError)):
                        workstation._run_reviewed_release_and_register_pc03(**self.scope, pc03=source)
                    register.assert_not_called()
                self.assertEqual(source, bytes(9))

    def test_ambiguous_completed_origin_blocks_mandate_and_is_not_retried(self):
        from unittest.mock import MagicMock
        source = bytearray(b'installer')
        require = workstation.relay._require
        child = MagicMock()
        child.stdout = BytesIO(b'{"archiveSha256":"' + b'0'*64 +
                               b'","databaseOid":"24","systemIdentifier":"16"}\nextra')
        child.wait.return_value = 0
        with patch.object(workstation, '_launch_reviewed', return_value='3'*64), patch.object(
                workstation, '_issuer_command'), patch.object(workstation, 'relay') as relay, patch.object(
                workstation, 'subprocess') as process:
            relay._require.side_effect = require
            relay._ssh_bootstrap.side_effect = lambda root,pins,module,method,args,backup: method
            process.Popen.return_value.__enter__.return_value = child
            with self.assertRaisesRegex(RuntimeError, '^ERP_PC03_REGISTRATION_HOLD$'):
                workstation._run_reviewed_release_and_register_pc03(**self.scope, pc03=source)
            self.assertEqual([call.args[0] for call in process.Popen.call_args_list], ['completed_origin'])
        self.assertEqual(source, bytes(9))

    def test_lost_registration_response_clears_all_frames_without_retry(self):
        source = bytearray(b'installer')
        with patch.object(workstation, '_launch_reviewed', return_value='3'*64) as release, patch.object(
                workstation, '_register_after_release', side_effect=TimeoutError()) as registration:
            with self.assertRaisesRegex(RuntimeError, '^ERP_PC03_REGISTRATION_HOLD$'):
                workstation._run_reviewed_release_and_register_pc03(**self.scope, pc03=source)
        release.assert_called_once()
        registration.assert_called_once()
        self.assertEqual(source, bytes(9))
        self.assertEqual(registration.call_args.kwargs['pc03'], bytes(9))
