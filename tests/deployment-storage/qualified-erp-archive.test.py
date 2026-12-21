"""Verify the archive boundary using a BuildKit-shaped export without Docker."""
import gzip
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest

root = Path(__file__).resolve().parents[2]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('qualified_erp_archive', root / 'deploy/scripts/qualified-erp-archive.py')
reader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)


def tar(entries):
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode='w') as archive:
        for name, value in entries.items():
            member = tarfile.TarInfo(name)
            member.size = len(value)
            archive.addfile(member, io.BytesIO(value))
    return output.getvalue()


def descriptor(media_type, value):
    return {'mediaType': media_type, 'digest': f'sha256:{hashlib.sha256(value).hexdigest()}', 'size': len(value)}


class QualifiedArchiveTests(unittest.TestCase):
    def test_exact_expanded_bytes_and_browser_are_observed_with_the_same_config_and_diff_id(self):
        browser_id = 'erp_' + 'a' * 32
        layer = tar({'app/.next-build/BUILD_ID': browser_id.encode(),
                     'app/.next-build/browser-build-identity.json': json.dumps({
                         'format': 'sabalan-browser-build/v1', 'browserBuildId': browser_id, 'nativeBuildId': browser_id,
                     }).encode()})
        compressed = gzip.compress(layer)
        layer_descriptor = descriptor('application/vnd.oci.image.layer.v1.tar+gzip', compressed)
        diff_id = 'sha256:' + hashlib.sha256(layer).hexdigest()
        config = json.dumps({'os': 'linux', 'architecture': 'amd64', 'rootfs': {'type': 'layers', 'diff_ids': [diff_id]},
                             'config': {'Labels': {'io.sabalan.browser.build-id': browser_id}}}).encode()
        config_descriptor = descriptor('application/vnd.oci.image.config.v1+json', config)
        platform = json.dumps({'schemaVersion': 2, 'config': config_descriptor, 'layers': [layer_descriptor]}).encode()
        platform_descriptor = descriptor('application/vnd.oci.image.manifest.v1+json', platform)
        with tempfile.TemporaryDirectory() as directory:
            local = Path(directory).resolve()
            raw, candidate = local / 'buildkit.tar', local / 'frontend.tar'
            raw.write_bytes(tar({
                'index.json': json.dumps({'schemaVersion': 2, 'manifests': [platform_descriptor]}).encode(),
                reader.blob(platform_descriptor['digest']): platform,
                reader.blob(config_descriptor['digest']): config,
                reader.blob(layer_descriptor['digest']): compressed,
            }))
            index = reader.package_archive(raw, candidate, 'frontend', browser_id)
            layers = []
            observed = reader.qualify(candidate, index, 'frontend', browser_id, layer_sizes=layers)
            self.assertEqual(layers, [{'diffId': diff_id, 'bytes': len(layer), 'digest': layer_descriptor['digest'], 'compressed': len(compressed)}])
            self.assertEqual(observed['archiveGraph']['config'], config_descriptor['digest'])
            self.assertEqual(observed['archiveGraph']['rootfsDiffIds'], [diff_id])
            self.assertEqual(observed['uncompressedBytes'], len(layer))
            self.assertEqual(observed['browser']['id'], browser_id)
            with self.assertRaises(AssertionError):
                reader.qualify(candidate, index, 'frontend', 'erp_' + 'b' * 32)


if __name__ == '__main__':
    unittest.main()
