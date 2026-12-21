import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('archive', Path(__file__).resolve().parents[2] /
                                              'deploy/scripts/qualified-erp-archive.py')
archive = importlib.util.module_from_spec(spec)
spec.loader.exec_module(archive)


class Prefix(unittest.TestCase):
    def config(self, ref):
        operations = ['base'] * 4 + ['WORKDIR /app', 'COPY /app/package*.json ./ # buildkit',
                      'COPY /app/node_modules ./node_modules # buildkit', 'COPY /packages/contract-product-graph /packages/contract-product-graph # buildkit',
                      'COPY /app/.next-build ./.next-build # buildkit']
        return dict(history=[dict(created_by=name) for name in operations],
                    rootfs=dict(diff_ids=['base']*4 + [ref]*5), os='linux', architecture='amd64')

    def test_only_dependencies_reused(self):
        old, fresh = self.config('old'), self.config('new')
        count = archive.dependency_prefix('frontend', old, fresh)
        self.assertEqual(count, 7)
        self.assertEqual(fresh['rootfs']['diff_ids'][4:], ['old']*3 + ['new']*2)

    def test_rejects_base_and_layout_changes(self):
        for key in ('base', 'operation'):
            old, fresh = self.config('old'), self.config('new')
            if key == 'base':
                fresh['rootfs']['diff_ids'][1] = 'other'
            else:
                fresh['history'][6]['created_by'] = 'COPY /app/.next-build ./.next-build # buildkit'
            with self.assertRaises(AssertionError):
                archive.dependency_prefix('frontend', old, fresh)


if __name__ == '__main__':
    unittest.main()
