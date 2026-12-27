import hashlib
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest

from erp_first_modules import delivery_modules


def pack(entries, mode):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode=mode) as tar:
        for name, body in entries:
            member = tarfile.TarInfo(name)
            member.size = len(body)
            tar.addfile(member, io.BytesIO(body))
    return data.getvalue()


def sample(folder, extra):
    blobs = []

    def store(value):
        raw = value if isinstance(value, bytes) else json.dumps(value).encode()
        digest = hashlib.sha256(raw).hexdigest()
        blobs.append(('blobs/sha256/' + digest, raw))
        return 'sha256:' + digest

    prefix = 'app/dist/services/'
    names = ['contractCancellationNotice', 'contractCancellationNoticePolicy', 'smsSubmission']
    layer = store(pack([(prefix + n + '.js', n.encode()) for n in names] + extra, 'w:gz'))
    config = store({'config': {'Labels': {'io.sabalan.performance.source-commit': 'source',
                                          'io.sabalan.performance.source-hash': 'pin'}},
                    'rootfs': {'diff_ids': ['diff']}})
    manifest = store({'config': {'digest': config}, 'layers': [{'digest': layer}]})
    index = store({'manifests': [{'digest': manifest, 'platform': {'os': 'linux', 'architecture': 'amd64'}}]})
    raw = pack(blobs, 'w:')
    archive = Path(folder) / 'backend.tar'
    archive.write_bytes(raw)
    return archive, dict(commit='source', source='pin', graph=dict(archiveSha256=hashlib.sha256(raw).hexdigest(),
        index=index, platform=manifest, config=config, rootfsDiffIds=['diff']))


class WorkerImage(unittest.TestCase):
    def test_reads_only_three_compiled_modules_and_rejects_changed_pin(self):
        with tempfile.TemporaryDirectory() as folder:
            file, request = sample(folder, [('other.js', b'ignored')])
            self.assertEqual(delivery_modules(file, request), dict(notice='contractCancellationNotice',
                policy='contractCancellationNoticePolicy', submission='smsSubmission'))
            with self.assertRaises(ValueError):
                delivery_modules(file, dict(request, source='drift'))

    def test_rejects_replaced_or_ambiguous_worker(self):
        for path in ('app/dist/services/smsSubmission.js', 'app/dist/services/.wh.smsSubmission.js',
                     'app/dist/./services/smsSubmission.js', 'app//dist/services/smsSubmission.js',
                     'app/dist/.wh.services', 'app/.wh..wh..opq', 'app/dist/services'):
            with self.subTest(path=path), tempfile.TemporaryDirectory() as folder:
                with self.assertRaises(ValueError):
                    delivery_modules(*sample(folder, [(path, b'changed')]))


if __name__ == '__main__':
    unittest.main()
