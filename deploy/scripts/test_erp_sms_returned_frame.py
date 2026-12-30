import json
import unittest

from erp_sms_checkpoint_owner import _returned_carriers


class CarrierFrame(unittest.TestCase):
    def setUp(self):
        self.session = dict(deploymentId='deploy-op', releaseId='op', targetCommit='a'*40, phase='RELEASE_STARTED')
        self.reply = dict(self.session, format='sabalan-enrolled-rollback-carriers/v1',
                          inventorySha256='1'*64, recoveryReference='2'*64, journalAnchor='3'*64, carriers=[])
        for i, service in enumerate(('backend', 'backend-api-'+'0'*48)):
            cid, image = str(i+4)*64, 'sha256:'+str(i+6)*64
            row = [cid, image, '/container', 'sabalanerp', service, 'False', 'created', 0, 0,
                   False, False, False, False, False, '', 't', 't', 0]
            self.reply['carriers'].append(dict(service=service, originalId=str(i+8)*64, id=cid, image=image, row=row))

    def test_exact_stopped_pair_only(self):
        encode = lambda x: json.dumps(x, separators=(',', ':')).encode()
        raw = encode(self.reply)
        self.assertEqual(_returned_carriers(raw, self.session), self.reply)
        for key in self.session:
            with self.assertRaises(ValueError):
                _returned_carriers(encode(dict(self.reply, **{key:'other'})), self.session)
        for changed in [raw.replace(b'"carriers":', b'"carriers":[],"carriers":'),
                        raw.replace(b'"created"', b'"running"'), raw.replace(b'false', b'0'),
                        raw.replace(b'4'*64,b'9'*64),raw+b'\n',encode(dict(self.reply, secret='unexpected'))]:
            with self.assertRaises((ValueError,RuntimeError)):
                _returned_carriers(changed, self.session)
