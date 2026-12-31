from pathlib import Path
import re
import unittest
from subprocess import CompletedProcess

from erp_sms_checkpoint_owner import _reader_closure_exit


class ReaderClosureDiagnostics(unittest.TestCase):
    def test_only_empty_success(self):
        _reader_closure_exit(CompletedProcess([], 0, b'', b''))
        for code,out,err in [(0,b'unexpected',b''),(0,b'',b'unexpected'),(-9,b'',b''),(1,b'',b'')]:
            with self.assertRaises(Exception):
                _reader_closure_exit(CompletedProcess([],code,out,err))

    def test_each_fixed_failure_has_a_private_code_location(self):
        source=Path(__file__).with_name('protected-configuration.mjs').read_text(encoding='utf8')
        stages=set(re.findall(r"closureLocation = '([A-Z_]+)'",source))
        self.assertEqual(stages,{'OPEN','SESSION','ISSUER','HANDOFF','CENSUS','INTENT','DECISION','RECHECK','APPEND','RETURN'})
        def location(stderr):
            try:
                _reader_closure_exit(CompletedProcess([],1,b'',stderr))
            except Exception as e:
                self.assertNotIn('sensitive',str(e))
                frame=e.__traceback__
                while frame and frame.tb_frame.f_code.co_name!='_reader_closure_exit':frame=frame.tb_next
                self.assertIsNotNone(frame)
                return frame.tb_lineno
            self.fail('failed child accepted')
        def message(stage):
            return ('BIOMETRIC_CLOSURE_'+stage+'\nProtected configuration requires the original verified operations files and deployment lock.\n').encode()
        locations={location(message(stage)) for stage in stages}
        self.assertEqual(len(locations),len(stages))
        self.assertNotIn(location(message('INTENT')+b'sensitive'),locations)
        self.assertNotIn(location(message('sensitive')),locations)
