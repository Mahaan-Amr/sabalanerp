"""Exercise the pending SQL contract without starting a guest or database."""
import ast
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import Mock


def require(condition):
    if not condition:
        raise ValueError('rejected')


class PaperPlanTests(unittest.TestCase):
    def setUp(self):
        # The host module imports Linux-only lock helpers at load time.
        source = Path(__file__).resolve().parents[2] / 'deploy/scripts/synthetic_maintenance.py'
        tree = ast.parse(source.read_bytes())
        stage = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == 'Stage')
        constants = [node for node in tree.body if isinstance(node, ast.Assign)
                     and node.targets[0].id in ('DAY', 'PAPER', 'SETS')]
        self.write = Mock()
        context = dict(require=require, archive=SimpleNamespace(_parse=json.loads), _write=self.write)
        exec(compile(ast.Module(constants + [stage], []), str(source), 'exec'), context)
        self.stage = object.__new__(context['Stage'])
        self.stage.check = Mock()
        self.stage.directory = Path('mock')
        self.stage.operation = 'mock-operation'
        self.stage.paper_blue = True
        self.day, self.paper = context['DAY'], context['PAPER']

    def configure(self, stage, count, pending):
        obj = self.stage
        obj.stage = stage
        obj.observe = Mock(return_value={'count': count})
        raw = json.dumps(dict(protectedMigrationPlanVerified=True, pending=pending)).encode()
        obj.control = Mock(return_value=raw)
        obj.blue_plan = Mock(return_value=raw)

    def test_exact_suffix_and_verifier(self):
        for stage, count, pending in [('reader', 556, [self.day, self.paper]),
                                      ('day', 557, [self.paper]), ('paper', 558, []), ('runtime', 558, [])]:
            with self.subTest(stage=stage):
                self.configure(stage, count, pending)
                self.stage.frozen_plan()
                self.assertEqual(self.write.call_args.args[2], 0o400)
                if stage == 'reader':
                    self.stage.control.assert_called_once_with('synthetic-migrations', '--verify-plan')
                    self.stage.blue_plan.assert_not_called()
                else:
                    self.stage.control.assert_not_called()
                    self.stage.blue_plan.assert_called_once_with()

    def test_drift_never_writes(self):
        for stage, count, pending in [('reader', 556, [self.paper, self.day]), ('day', 557, []),
                                      ('runtime', 557, []), ('runtime', 558, [self.paper]), ('paper', 557, []), ('paper', 558, [self.paper])]:
            self.configure(stage, count, pending)
            with self.assertRaises(ValueError):
                self.stage.frozen_plan()
        self.write.assert_not_called()

    def test_historical_reader(self):
        self.configure('reader', 556, [])
        self.stage.paper_blue = False
        self.stage.frozen_plan()
        self.stage.blue_plan.assert_called_once_with()
        self.stage.control.assert_not_called()


if __name__ == '__main__':
    unittest.main()
