"""Offline CLI checks with synthetic backup-host files and OS observations."""
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import independent_drill_retire as retire


class Retirement(unittest.TestCase):
    def test_only_exact_ids_and_pins(self):
        for args in (["../other", "abcdefgh", "a"*64], ["abcdef12", "abcdefgh", "pin"]):
            with self.assertRaises(ValueError):
                retire.main(args)

    def setup_run(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        base = Path(temp.name).resolve()
        run = self.run_dir = base/"continuity.abcdefgh"
        work = self.work = run/"work"
        scratch = self.scratch = base/"drill-restore.12345678"
        side = self.side = base/"store"/"r"/"deploy-r.sabrec.json"
        for path in [side.parent, scratch/"data"/"global", scratch/"socket",
                     *(work/name for name in ("reports", "coordination", "storage", "uploads", "inquiry"))]:
            path.mkdir(parents=True)
        for obj, values in [(retire.restore, dict(ROOT=base, SHM=base, STORE=base/"store",
                UID=base.stat().st_uid)), (retire, dict(PG_UID=base.stat().st_uid,
                ROOT_UID=base.stat().st_uid, PROC=base/"proc"))]:
            for key, value in values.items():
                self.enterContext(patch.object(obj, key, value))
        host = dict(machineUuidSha256="a"*64, kernelBootIdSha256="b"*64)
        self.enterContext(patch.object(retire.restore, "observe_host", return_value=host))
        self.enterContext(patch.object(retire.bootstrap, "hold_locks"))
        self.enterContext(patch.object(retire.bootstrap, "private_directory"))
        self.enterContext(patch.object(retire.bootstrap, "private_file", return_value=64))
        self.enterContext(patch.object(retire, "sync_directory"))
        self.system = self.enterContext(patch("subprocess.check_output"))
        self.system.side_effect = lambda cmd, **kw: ("ActiveState=inactive\nLoadState=not-found\nMainPID=0\nSubState=dead\n"
            if "systemctl" in cmd[0] else '{"UNIT":"sabalan-recovery-check-abcdefgh.service","_PID":"1","MESSAGE":"sabalan-recovery-check-abcdefgh.service: Deactivated successfully."}\n')
        (base/"proc"/"self").mkdir(parents=True)
        (base/"proc"/"self"/"mountinfo").write_text("1 2 3:4 / / rw - ext4 /dev/x rw\n")
        (work/"storage"/"artifact").write_bytes(b"example")
        (work/"coordination"/"state.json").write_text('{"mode":"NORMAL"}')
        (work/"coordination"/"deployment-runtime-control.lock").touch()
        (scratch/"data"/"PG_VERSION").write_bytes(b"15\n")
        (scratch/"data"/"global"/"pg_control").write_bytes(
            (1234).to_bytes(8,"little")+bytes(8)+b"\x01"+bytes(8192-17))
        for name in ("marker", "owner.password"):
            (scratch/name).write_bytes(b"a"*64)
        def write(path, obj):
            data = json.dumps(obj).encode()
            path.write_bytes(data)
            return hashlib.sha256(data).hexdigest()

        source = dict(systemIdentifier="777", name="source", oid="88")
        target = dict(systemIdentifier="1234", name="sabalan_drill", oid="999", owner="owner")
        seal = write(scratch/"role-target.json", dict(format="sabalan-independent-role-drill-target/v1",
            targetDatabase=target, recoveryHost=host, checkpointId="deploy-r", sourceDatabase=source,
            ciphertextSha256="c"*64, ciphertextSize=7, snapshotSha256="d"*64))
        operation = "drill-deploy-r-1767312000000"
        meta = dict(id="deploy-r", deploymentId="deploy-r", releaseId="r", sourceDatabase=source,
                    checksum="c"*64, size=7, remoteVerified=True, remotePath="/app/deployment-remote/r/deploy-r.sabrec")
        write(work/"original.json", meta)
        record = dict(operationId=operation, status="HEALTHY", phase="COMPLETE", checkpointId="deploy-r",
            checksum="c"*64, size=7, releaseId="r", verifiedDatabaseRoles=dict(owner="owner",
                snapshotSha256="d"*64, targetSealSha256=seal), recoveryMachineUuidSha256="a"*64,
            recoveryKernelBootIdSha256="b"*64)
        self.archive = side.with_suffix("")
        self.archive.write_bytes(b"archive")
        self.report = work/"reports"/(operation+".json")
        pin = write(run/"result", dict(ok=True, stopped=True, operationId=operation,
            reportSha256=write(self.report, dict(metadata=meta, drill=record)),
            sidecarSha256=write(side, dict(meta, lastDrill=record, independentRestoreVerified=True))))
        self.args = ["abcdefgh","12345678",pin]

    def test_preview_then_audited_retirement_preserves_proofs(self):
        self.setup_run()
        self.assertEqual(retire.main(self.args)["status"], "PREVIEW")
        self.assertTrue((self.work/"storage"/"artifact").exists())
        self.assertEqual(retire.main(self.args+["--apply"])["status"], "RETIRED")
        self.assertEqual({p.name for p in self.scratch.iterdir()}, {"role-target.json","socket"})
        self.assertEqual({p.name for p in self.work.iterdir()}, {"coordination","reports","original.json"})
        self.assertEqual(self.archive.read_bytes(), b"archive")
        for path in (self.side,self.report,self.run_dir/"retire-before.json",self.run_dir/"retire-after.json"):
            self.assertTrue(path.is_file())

    def test_refuse_live_unit(self):
        self.setup_run()
        self.system.side_effect = None
        self.system.return_value = "ActiveState=active\n"
        with self.assertRaises(ValueError):
            retire.main(self.args+["--apply"])
        self.assertTrue((self.scratch/"marker").exists())

    def test_refuse_bind_mount_or_mapped_artifact(self):
        self.setup_run()
        info = retire.PROC/"self"/"mountinfo"
        original = info.read_text()
        info.write_text(original+f"2 1 3:4 / {self.work}/storage rw - ext4 /dev/x rw\n")
        with self.assertRaises(ValueError):
            retire.main(self.args)
        info.write_text(original)
        pid = retire.PROC/"123"
        (pid/"fd").mkdir(parents=True)
        (pid/"mountinfo").write_text(original)
        (pid/"maps").write_text(f"001-002 r--p 000 00:01 123 {self.work}/storage/artifact\n")
        with self.assertRaises(ValueError):
            retire.main(self.args)


    def test_refuse_non_directory_storage(self):
        self.setup_run()
        (self.work/"storage"/"artifact").unlink()
        (self.work/"storage").rmdir()
        (self.work/"storage").touch()
        with self.assertRaises(ValueError):
            retire.main(self.args)

    def test_refuse_unresolved_or_changed_run(self):
        self.setup_run()
        for path in (self.work/"coordination"/"pending-restore.json", self.scratch/"socket"/"active",
                     self.scratch/"data"/"postmaster.pid", self.run_dir/"retire-before.json"):
            path.touch()
            with self.assertRaises(ValueError):
                retire.main(self.args+["--apply"])
            path.unlink()
        for path in (self.side, self.report, self.scratch/"role-target.json", self.run_dir/"result",
                     self.scratch/"data"/"global"/"pg_control"):
            original = path.read_bytes()
            path.write_bytes(original+b" ")
            with self.assertRaises(ValueError):
                retire.main(self.args+["--apply"])
            path.write_bytes(original)
        (self.work/"uploads"/"alias").hardlink_to(self.archive)
        with self.assertRaises(ValueError):
            retire.main(self.args+["--apply"])
        self.assertTrue((self.scratch/"marker").exists())
        self.assertFalse((self.run_dir/"retire-before.json").exists())
