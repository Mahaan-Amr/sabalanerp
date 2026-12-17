"""Offline archive CLI with synthetic custody and Linux process observations."""
import gzip
import hashlib
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

import independent_drill_code_archive as archive


class CodeArchive(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name).resolve()
        self.root = base/"private"
        self.proc = base/"proc"
        store = base/"store"/"checkpoints"
        for folder in (self.root, store, self.proc/"self", self.proc/"123"/"fd"):
            folder.mkdir(parents=True)
        for pid in ("self", "123"):
            (self.proc/pid/"mountinfo").write_text("1 0 8:1 / / rw - ext4 root rw\n")
        (self.proc/"123"/"maps").write_text("")
        usage = self.enterContext(patch("shutil.disk_usage"))
        usage.return_value.free = 8 * 1024**3
        self.files = {}
        for name in archive.PINS:
            path = self.root/name
            with tarfile.open(path, "w") as stream:
                for folder in ("dist", "prisma"):
                    entry = tarfile.TarInfo(folder+"/"+name)
                    entry.size = 3
                    stream.addfile(entry, io.BytesIO(b"abc"))
            self.files[path] = path.read_bytes()
        self.pins = {p.name: hashlib.sha256(data).hexdigest() for p, data in self.files.items()}
        self.enterContext(patch.multiple(archive, PRIVATE=self.root, STORE=store,
                                         PROC=self.proc, PINS=self.pins))
        self.enterContext(patch.object(archive.seed, "observe_host", return_value={"boot": "one"}))
        self.enterContext(patch.object(archive.bootstrap, "hold_locks"))
        self.enterContext(patch.object(archive.bootstrap, "private_directory"))
        self.enterContext(patch.object(archive.bootstrap, "private_file"))
        self.enterContext(patch.object(archive, "sync_directory"))

    def test_preview_binds_exact_files_without_writing(self):
        pin = archive.main([])["previewSha256"]
        self.assertRegex(pin, "^[0-9a-f]{64}$")
        self.assertEqual(set(self.root.iterdir()), set(self.files))
        next(iter(self.files)).write_bytes(b"changed")
        with self.assertRaises(ValueError):
            archive.main([])

    @patch("os.getpid", return_value=456)
    @patch("os.major", return_value=8, create=True)
    @patch("os.minor", return_value=1, create=True)
    def test_preview_accepts_only_another_process_systemd_root_mask(self, minor, major, pid):
        mask = "2 1 0:26 /systemd/inaccessible/dir /root ro - tmpfs tmpfs rw"
        other = self.proc/"123"/"mountinfo"
        other.write_text(mask)
        self.assertIn("previewSha256", archive.main([]))
        major.return_value, minor.return_value = 0, 26
        with self.assertRaises(ValueError):
            archive.main([])
        major.return_value, minor.return_value = 8, 1
        pid.return_value = 123
        with self.assertRaises(ValueError):
            archive.main([])
        pid.return_value = 456
        for invalid in (mask.replace("0:26", "8:1"), mask.replace("0:26", "?"),
                        mask.replace("tmpfs", "ext4"), mask.replace("dir", "directory"),
                        mask.replace(" - ", " ? "), mask + "\n3 1 8:1 /root /alias rw - ext4 root rw"):
            with self.subTest(line=invalid), self.assertRaises(ValueError):
                other.write_text(invalid)
                archive.main([])
        other.write_text(mask)
        (self.proc/"self"/"mountinfo").write_text(mask)
        with self.assertRaises(ValueError):
            archive.main([])

    def test_apply_requires_pin_and_preserves_every_byte(self):
        pin = archive.main([])["previewSha256"]
        with self.assertRaises(ValueError):
            archive.main(["--apply", "0"*64])
        result = archive.main(["--apply", pin])
        for path, data in self.files.items():
            self.assertFalse(path.exists())
            self.assertEqual(gzip.decompress(path.with_suffix(".tar.gz").read_bytes()), data)
            self.assertIn("mtimeNs", result["files"][path.name])
        self.assertIn("diskAvailableBytesBefore", result)
        self.assertIn("diskAvailableBytesAfter", result)
        self.assertEqual(json.loads((self.root/"drill-code-20261014.receipt.json").read_text()), result)

    def test_insufficient_peak_space_blocks_apply_before_writing(self):
        pin = archive.main([])["previewSha256"]
        required = 6 * 1024**3 + 2 * sum(map(len, self.files.values()))
        with patch("shutil.disk_usage") as usage:
            usage.return_value.free = required - 1
            with self.assertRaises(ValueError):
                archive.main(["--apply", pin])
        self.assertEqual(set(self.root.iterdir()), set(self.files))
        for path, data in self.files.items():
            self.assertEqual(path.read_bytes(), data)

    def test_activity_after_preview_blocks_apply(self):
        pin = archive.main([])["previewSha256"]
        path = next(iter(self.files))
        for marker, content in (
            (self.root/".incident-hold", ""),
            (self.root/(path.name+".hold"), ""),
            (self.proc/"123"/"maps", str(path)),
            (self.proc/"123"/"mountinfo", f"2 1 8:1 /{path.name} /other rw - ext4 root rw"),
        ):
            with self.subTest(marker=marker):
                previous = marker.read_bytes() if marker.exists() else None
                marker.write_text(content)
                with self.assertRaises(ValueError):
                    archive.main(["--apply", pin])
                if previous is None:
                    marker.unlink()
                else:
                    marker.write_bytes(previous)
                self.assertEqual(set(self.root.iterdir()), set(self.files))

    def test_loss_of_manifest_before_unlink_keeps_all_originals(self):
        pin = archive.main([])["previewSha256"]
        manifest = self.root/"drill-code-20261014.manifest.json"

        def observe():
            if manifest.exists():
                manifest.write_bytes(b"corrupt")
            return {"boot": "one"}

        archive.seed.observe_host.side_effect = observe
        with self.assertRaises(ValueError):
            archive.main(["--apply", pin])
        for path, data in self.files.items():
            self.assertEqual(path.read_bytes(), data)

    def test_bad_final_gzip_readback_preserves_all_originals(self):
        pin = archive.main([])["previewSha256"]
        real_open = gzip.open

        def damaged(path, mode):
            if path.name == list(self.files)[-1].name+".gz":
                return io.BytesIO(b"wrong decompressed bytes")
            return real_open(path, mode)

        with patch("gzip.open", side_effect=damaged), self.assertRaises(ValueError):
            archive.main(["--apply", pin])
        for path, data in self.files.items():
            self.assertEqual(path.read_bytes(), data)
        self.assertFalse((self.root/"drill-code-20261014.manifest.json").exists())

    def test_existing_destination_never_overwritten(self):
        pin = archive.main([])["previewSha256"]
        existing = list(self.files)[-1].with_suffix(".tar.gz")
        existing.write_bytes(b"reserved")
        with self.assertRaises(ValueError):
            archive.main(["--apply", pin])
        self.assertEqual(existing.read_bytes(), b"reserved")
        self.assertEqual(set(self.root.iterdir()), set(self.files) | {existing})

    def test_open_descriptor_and_out_of_scope_member_block_preview(self):
        path = next(iter(self.files))
        (self.proc/"123"/"fd"/"4").touch()
        with patch("os.readlink", return_value=str(path)), self.assertRaises(ValueError):
            archive.main([])
        (self.proc/"123"/"fd"/"4").unlink()
        with tarfile.open(path, "a") as stream:
            stream.addfile(tarfile.TarInfo("dist/../secret"))
        self.pins[path.name] = hashlib.sha256(path.read_bytes()).hexdigest()
        with self.assertRaises(ValueError):
            archive.main([])
