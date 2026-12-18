"""Offline host and Docker boundary tests."""
from contextlib import ExitStack, nullcontext
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch, Mock

import independent_drill_restore as drill
import independent_drill_retire as retire


class Restore(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        self.work = root/"work"
        self.scratch = root/"scratch"
        for path in (self.work, self.scratch):
            path.mkdir()
        self.args = (root/"runtime.raw", root/"role-inventory.json", "pin", self.scratch, self.work)
        self.bootstrap = stack.enter_context(patch.object(drill, "bootstrap", return_value=nullcontext({"owner": "owner"})))
        stack.enter_context(patch.object(drill, "private_directory"))
        stack.enter_context(patch.object(drill, "ROOT", root))
        stack.enter_context(patch.object(drill, "SHM", root))
        self.usage = stack.enter_context(patch("shutil.disk_usage", return_value=Mock(free=100)))

    def test_refuse_insufficient_space_before_database_start(self):
        with self.assertRaises(ValueError):
            drill.run(*self.args)
        self.bootstrap.assert_not_called()

    def fixture(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        root = self.work.parent
        self.usage.return_value.free = 8192*1024**2
        (root/"meminfo").write_text("MemAvailable: 3145728 kB\n")
        (root/"key").write_bytes(b"test")
        (root/"env").write_text("PRODUCTION_DATABASE_URL=postgres://identity\nUNRELATED=discard\n" +
            "".join("PERSONNEL_PERFORMANCE_" + prefix + "ENCRYPTION_KEY_" + suffix + "=private\n"
                    for prefix in ("", "EXPORT_") for suffix in ("ID", "BASE64")))
        for key, value in dict(KEY=root/"key", KEY_PIN=hashlib.sha256(b"test").hexdigest(),
                               PRIVATE=root, ENV=root/"env", MEMINFO=root/"meminfo", STORE=root/"store", UID=0).items():
            stack.enter_context(patch.object(drill, key, value))
        self.archive = root/"store"/"r"/"deploy-r.sabrec"
        self.archive.parent.mkdir(parents=True)
        self.archive.write_bytes(b"archive")
        self.side = self.archive.with_suffix(".sabrec.json")
        self.meta = dict(id="deploy-r", deploymentId="deploy-r", releaseId="r", createdAt="2026-01-01T00:00:00.000Z",
                         sourceMachineUuidSha256="c"*64, sourceKernelBootIdSha256="d"*64, remoteVerified=True, remotePath="/app/deployment-remote/r/deploy-r.sabrec", size=7,
                         checksum=hashlib.sha256(b"archive").hexdigest(), sourceDatabase={"name":"source"},
                         manifest=dict(formatVersion=1, packageType="COMPLETE", components=[
                             dict(path=p, sha256="a"*64) for p in ("database/protected-role-acls.json","database/main.dump",
                                 "recovery-coordination/deployment-protected-catalog-source.json","inquiry/inquiry.db")]))
        self.side.write_bytes(json.dumps(self.meta).encode())
        self.original = self.side.read_bytes()
        plan = dict(checkpointId="deploy-r", ciphertextSha256=self.meta["checksum"], ciphertextSize=7,
                    sourceDatabase=self.meta["sourceDatabase"], snapshotSha256="a"*64, roles=[dict(login=False)]*3)
        stack.enter_context(patch.object(drill, "parse_inventory", return_value=plan))
        stack.enter_context(patch.object(drill, "private_file", side_effect=lambda p,m: p.stat().st_size))
        stack.enter_context(patch.object(drill, "observe_host", return_value={"machineUuidSha256":"a"*64,"kernelBootIdSha256":"b"*64}))
        def prepare(*args):
            for file in ("owner.password", "marker"):
                (self.scratch/file).write_bytes(b"d"*64)
            (self.scratch/"role-target.json").write_bytes(getattr(self, "seal", b"d"*64))
            return self.scratch/"role-target.json"
        self.args[1].write_bytes(b"{}")
        stack.enter_context(patch.object(drill, "seed", side_effect=prepare))
        self.chown = stack.enter_context(patch("os.chown", create=True))
        stack.enter_context(patch("time.time_ns", side_effect=[1767312000000000000, 1767312002000000000]))
        stack.enter_context(patch("os.fsync"))
        self.docker = stack.enter_context(patch("subprocess.run"))
        self.launch = stack.enter_context(patch("subprocess.Popen"))

    def test_running_sidecar_blocks_retry(self):
        self.fixture()
        self.side.write_bytes(json.dumps(dict(self.meta, lastDrill={"status":"RUNNING"})).encode())
        with self.assertRaises(ValueError):
            drill.run(*self.args)
        self.docker.assert_not_called()

    def process(self):
        def docker(command, **kwargs):
            if "create" in command:
                for flag in ("--network=none", "--read-only", "--pull=never", "--log-driver=none",
                             "--cap-drop=ALL", "--cap-add=DAC_OVERRIDE", drill.IMAGE):
                    self.assertIn(flag, command)
                for secret in ("d"*64, "private", "identity"):
                    self.assertNotIn(secret, str(command))
                self.assertIn(f"type=bind,src={self.archive},dst={self.meta['remotePath']},readonly", command)
                self.assertIn(f"type=bind,src={self.scratch/'socket'},dst=/mnt,readonly", command)
            output = b"exited 0 false" if "inspect" in command else b"f"*64
            return subprocess.CompletedProcess(command, 0, stdout=output)
        self.docker.side_effect = docker
        self.launch.return_value.returncode = 0

    def retirement(self, deployment="deploy-r"):
        self.extra = drill.STORE/"inquiry-retirement"/(deployment+".sqlite.encrypted")
        self.extra.parent.mkdir()
        self.extra.write_bytes(b"retired")
        receipt = dict(format="sabalan-retired-inquiry-archive/v1", deploymentId=deployment,
                       rollbackCheckpointSha256=self.meta["checksum"] if deployment=="deploy-r" else "b"*64, plaintextSqliteSha256="a"*64,
                       archiveSha256=hashlib.sha256(b"retired").hexdigest(), remoteFingerprint=dict(size=7,mtimeMs=1))
        self.meta["inquiryRetirementArchive"] = receipt
        if deployment != "deploy-r":
            manifest = self.meta["manifest"]
            manifest.update(formatVersion=2, applicationTopology="erp-only", inquiryRetirementArchive=receipt)
            manifest["components"].pop()
            manifest["components"][0]["path"] = "recovery-coordination/deployment-protected-dormant-acl.json"
        self.extra_side = self.extra.with_suffix(".encrypted.json")
        self.extra_side.write_bytes(json.dumps(receipt).encode())
        self.original = json.dumps(self.meta).encode()
        self.side.write_bytes(self.original)

    def record(self, mode):
        record = dict(format="sabalan-independent-checkpoint-drill/v1", releaseId="r", size=7,
                      sourceMachineUuidSha256="c"*64, sourceKernelBootIdSha256="d"*64,
                      startedAt="2026-01-02T00:00:00.000Z", completedAt="2026-01-02T00:00:01.000Z",
                      durationMs=1000, packageType="COMPLETE", promoted=True,
                      compatibility=dict(compatible=True, reasons=[]),
                      promotedFiles=dict(files=2, bytes=123), initialPromotedFiles=dict(files=2, bytes=123),
                      verifiedErasureReplay=dict(operations=0, erasedArtifacts=0),
                      liveFileReferences=dict(checkedColumns=1, readyPerformanceExports=0, dispatchArtifacts=0),
                      applicationPayloads=dict(vaultKeyId="private", exportKeyId="private", payloads=0),
                      businessData=dict(tables=1, records="2", sha256="f"*64),
                      stagedPostgresRestore=True, verifiedFiles=True, verifiedApplicationPayloads=True,
                      verifiedBusinessData=True, status="HEALTHY", phase="COMPLETE", operationId="drill-deploy-r-1767312000000",
                      checkpointId="deploy-r", checksum=self.meta["checksum"], stagedSqliteIntegrity=True,
                      verifiedDatabaseRoles=dict(snapshotSha256="a"*64, owner="owner",
                          targetSealSha256=hashlib.sha256(b"d"*64).hexdigest()),
                      verifiedProtectedCatalog={"sourceComponentSha256":"a"*64},
                      verifiedRetiredInquiry=dict(archiveSha256=hashlib.sha256(b"retired").hexdigest(),
                                                  plaintextSqliteSha256="a"*64),
                      recoveryMachineUuidSha256="a"*64, recoveryKernelBootIdSha256="b"*64)
        if mode == "erp-only":
            record.pop("stagedSqliteIntegrity")
            record["retiredInquiryExcluded"] = True
        return record

    def historical(self):
        self.fixture()
        self.retirement("deploy-retirement")
        self.meta["independentRestoreVerified"] = False
        self.original = json.dumps(self.meta).encode()
        self.side.write_bytes(self.original)
        self.process()
        self.publish(mode="erp-only")
        self.newer = []
        for i in (1, 2):
            release = "new" + str(i)
            checkpoint = "deploy-" + release
            data = release.encode()
            digest = drill.sha(data)
            archive = drill.STORE/release/(checkpoint+".sabrec")
            archive.parent.mkdir()
            archive.write_bytes(data)
            record = dict(self.record("erp-only"), checkpointId=checkpoint, releaseId=release,
                          operationId=f"drill-{checkpoint}-1767312000000", size=len(data), checksum=digest)
            meta = dict(self.meta, id=checkpoint, deploymentId=checkpoint, releaseId=release,
                        createdAt=f"2026-01-01T0{i}:00:00.000Z", checksum=digest, size=len(data),
                        remotePath=f"{drill.REMOTE}/{release}/{archive.name}",
                        independentRestoreVerified=True, lastDrill=record)
            side = archive.with_suffix(".sabrec.json")
            side.write_bytes(json.dumps(meta).encode())
            self.newer.append(side)
        self.pins = ("deploy-r", self.meta["checksum"], drill.sha(self.original))

    def test_historical(self):
        self.historical()
        with self.assertRaises(ValueError):
            drill.run(*self.args)
        before = [p.read_bytes() for p in self.newer]
        result = drill.run(*self.args, historical=self.pins)
        self.assertRegex(result["historicalCatalogSha256"], "^[a-f0-9]{64}$")
        self.assertEqual([p.read_bytes() for p in self.newer], before)
        self.assertTrue(result["ok"])

    def test_historical_rejects_conflicts_before_worker(self):
        self.historical()
        other = self.newer[0]
        saved = other.read_bytes()
        meta = json.loads(saved)
        for changes in (dict(incidentHold="open"), dict(active=True), dict(incidentOpen=True),
                        dict(lastDrill=dict(status="RUNNING")), dict(independentRestoreVerified=False),
                        dict(lastDrill=dict(meta["lastDrill"], verifiedBusinessData=False)),
                        dict(createdAt=self.meta["createdAt"]), dict(manifest=dict(meta["manifest"], formatVersion=1))):
            with self.subTest(fields=changes.keys()), self.assertRaises((ValueError, KeyError)):
                other.write_bytes(json.dumps(dict(meta, **changes)).encode())
                drill.run(*self.args, historical=self.pins)
        other.write_bytes(saved)
        for i in range(3):
            with self.subTest(pin=i), self.assertRaises(ValueError):
                pins = list(self.pins)
                pins[i] = "0"*64
                drill.run(*self.args, historical=tuple(pins))
        audit = drill.STORE/"retention-audit.jsonl"
        audit.write_text(json.dumps(dict(event="RETENTION_INTENT", id=self.meta["id"], checksum=self.meta["checksum"])))
        with self.assertRaises(ValueError):
            drill.run(*self.args, historical=self.pins)
        self.launch.assert_not_called()

    def test_historical_rejects_catalog_change_during_worker(self):
        self.historical()
        publish = self.launch.return_value.communicate.side_effect

        def changed(*args, **kwargs):
            publish(*args, **kwargs)
            self.newer[1].with_suffix("").write_bytes(b"evil")

        self.launch.return_value.communicate.side_effect = changed
        with self.assertRaises(ValueError):
            drill.run(*self.args, historical=self.pins)

    def test_retirement_rechecks_historical_catalog(self):
        self.historical()
        source = self.meta["sourceDatabase"]
        source.update(oid="88", systemIdentifier="777")
        self.original = json.dumps(self.meta).encode()
        self.side.write_bytes(self.original)
        host = drill.observe_host()
        target = dict(systemIdentifier="1234", name="sabalan_drill", oid="999", owner="owner")
        seal = json.dumps(dict(format="sabalan-independent-role-drill-target/v1",
            targetDatabase=target, recoveryHost=host, checkpointId="deploy-r", sourceDatabase=source,
            ciphertextSha256=self.meta["checksum"], ciphertextSize=7, snapshotSha256="a"*64)).encode()
        self.seal = seal
        result = drill.run(*self.args, historical=("deploy-r", self.meta["checksum"], drill.sha(self.original)))
        data = json.dumps(result).encode()
        (self.work.parent/"result").write_bytes(data)
        args = (self.work.parent, self.scratch, drill.sha(data), host)
        self.assertTrue(retire.evidence(*args)["ok"])
        self.newer[0].write_bytes(self.newer[0].read_bytes()+b" ")
        with self.assertRaises(ValueError):
            retire.evidence(*args)

    def publish(self, report=True, mode="legacy-inquiry", restored=None):
        def restore(input, timeout):
            request = json.loads(input)
            self.assertEqual(request["INQUIRY_RECOVERY_MODE"], mode)
            self.assertEqual(request["PATH"], "/usr/local/bin:/usr/bin:/bin")
            self.assertNotIn("discard", str(request))
            self.assertIn("host=/mnt", request["DATABASE_URL"])
            self.assertEqual(request["PRODUCTION_DATABASE_URL"], "postgres://identity")
            record = self.record(mode)
            record["verifiedDatabaseRoles"]["targetSealSha256"] = drill.sha((self.scratch/"role-target.json").read_bytes())
            if mode == "erp-only":
                (self.work/"coordination"/"inquiry-retirement.json").write_bytes(restored or self.extra_side.read_bytes())
            if report:
                (self.work/"reports"/"drill-deploy-r-1767312000000.json").write_bytes(
                    json.dumps(dict(metadata=self.meta, drill=record)).encode())
            self.side.write_bytes(json.dumps(dict(self.meta, independentRestoreVerified=True, lastDrill=record)).encode())
        self.launch.return_value.communicate.side_effect = restore

    def test_missing_report_after_publication_restores_owner_and_fails(self):
        self.fixture()
        self.retirement()
        self.process()
        self.publish(report=False)
        owner = self.side.stat()
        with self.assertRaises(FileNotFoundError):
            drill.run(*self.args)
        self.chown.assert_called_once()
        self.assertEqual(self.chown.call_args.args[1:], (owner.st_uid, owner.st_gid))

    def test_published_worker_failure_preserves_application_error(self):
        self.fixture()
        self.retirement()
        self.process()
        self.publish()
        self.launch.return_value.returncode = 1
        with self.assertRaisesRegex(drill.WorkerError, "^WORKER_FAILED$"):
            drill.run(*self.args)
        self.chown.assert_called_once()

    def test_post_publication_host_failure_preserves_error(self):
        self.fixture()
        self.retirement()
        self.process()
        self.publish()
        drill.observe_host.side_effect = [drill.observe_host.return_value, OSError("host read failed")]
        with self.assertRaisesRegex(OSError, "host read failed"):
            drill.run(*self.args)
        self.chown.assert_called_once()

    def test_unrecognized_publication_never_changes_owner(self):
        self.fixture()
        self.retirement()
        self.process()
        self.publish(report=False)
        publish = self.launch.return_value.communicate.side_effect

        def substitute(input, timeout):
            publish(input, timeout)
            meta = json.loads(self.side.read_bytes())
            meta["lastDrill"]["verifiedDatabaseRoles"]["targetSealSha256"] = "0"*64
            self.side.write_bytes(json.dumps(meta).encode())

        self.launch.return_value.communicate.side_effect = substitute
        with self.assertRaises(ValueError):
            drill.run(*self.args)
        self.chown.assert_not_called()

    def test_erp_only_restores_dormant_snapshot_and_original_retirement_archive(self):
        self.fixture()
        self.retirement("deploy-retirement")
        self.process()
        self.publish(mode="erp-only")
        self.verify_restore()

    def test_erp_only_rejects_substituted_restored_receipt(self):
        self.fixture()
        self.retirement("deploy-retirement")
        self.process()
        self.publish(mode="erp-only", restored=b"{}")
        with self.assertRaises(ValueError):
            drill.run(*self.args)
        self.chown.assert_called_once()

    def test_isolated_worker_receives_only_selected_secrets_and_verifies_report(self):
        self.fixture()
        self.retirement()
        self.process()
        self.publish()
        self.verify_restore()

    def verify_restore(self):
        result = drill.run(*self.args)
        for path in (self.extra, self.extra_side):
            self.assertIn(f"type=bind,src={path},dst=/app/deployment-remote/inquiry-retirement/{path.name},readonly",
                          self.docker.call_args_list[0].args[0])
        self.assertTrue(result["ok"] and result["stopped"])
        self.assertEqual(result["sidecarSha256"], hashlib.sha256(self.side.read_bytes()).hexdigest())
        self.assertEqual((self.work/"original.json").read_bytes(), self.original)


    def test_transient_inspect_failure_preserves_success_after_confirmed_exit(self):
        self.fixture()
        self.retirement()
        self.process()
        self.publish()
        docker = self.docker.side_effect
        attempts = 0

        def transient(command, **kwargs):
            nonlocal attempts
            if "inspect" in command:
                attempts += 1
                if attempts == 1:
                    raise subprocess.TimeoutExpired("docker", 60)
            return docker(command, **kwargs)

        self.docker.side_effect = transient
        with patch("time.sleep"):
            self.assertTrue(drill.run(*self.args)["ok"])
        self.assertEqual(attempts, 2)
        self.assertFalse(any("kill" in call.args[0] for call in self.docker.call_args_list))

    def test_capacity_loss_stops_only_exact_worker_and_resolves_exit(self):
        self.fixture()
        self.process()
        def pressure(input, timeout):
            self.usage.return_value.free = 128
            raise subprocess.TimeoutExpired("docker", 2)
        self.launch.return_value.communicate.side_effect = pressure
        with self.assertRaises(ValueError):
            drill.run(*self.args)
        actions = [call.args[0][2:] for call in self.docker.call_args_list]
        self.assertIn(["kill", "f"*64], actions)
        self.assertTrue(any(args[0]=="inspect" for args in actions))
        self.assertEqual(self.side.read_bytes(), self.original)

    def test_interrupted_restore_preserves_running_record_and_original_owner(self):
        self.fixture()
        self.process()
        record = dict(format="sabalan-independent-checkpoint-drill/v1", status="RUNNING", phase="RESTORING",
                      operationId="drill-deploy-r-1767312000000", checkpointId="deploy-r", releaseId="r",
                      checksum=self.meta["checksum"], size=7, startedAt="2026-01-02T00:00:00.000Z")
        failed = json.dumps(dict(self.meta, independentRestoreVerified=False, lastDrill=record)).encode()
        def restore(input, timeout):
            self.side.write_bytes(failed)
        self.launch.return_value.communicate.side_effect = restore
        self.launch.return_value.returncode = 1
        with patch("os.chown") as chown, self.assertRaises(ValueError):
            drill.run(*self.args)
        chown.assert_called_once()
        self.assertEqual(self.side.read_bytes(), failed)

    def test_only_application_code_survives_failed_worker(self):
        self.fixture()
        self.process()
        self.launch.return_value.returncode = 1
        self.launch.return_value.communicate.return_value = (b"DEPLOYMENT_DRILL_INCOMPATIBLE", None)
        with self.assertRaisesRegex(ValueError, "^DEPLOYMENT_DRILL_INCOMPATIBLE$"):
            drill.run(*self.args)

    def test_erp_only_rejects_mixed_scope_or_unbound_receipts_before_seed(self):
        self.fixture()
        self.retirement("deploy-retirement")
        manifest = self.meta["manifest"]
        for change in (dict(applicationTopology="legacy-inquiry"),
                       dict(components=manifest["components"]+[dict(path="inquiry/inquiry.db", sha256="a"*64)]),
                       dict(components=manifest["components"]+[dict(path="database/protected-role-acls.json", sha256="a"*64)]),
                       dict(inquiryRetirementArchive=dict(self.meta["inquiryRetirementArchive"], remoteFingerprint=dict(size=7,mtimeMs=True)))):
            with self.subTest(change=change):
                self.side.write_bytes(json.dumps(dict(self.meta, manifest=dict(manifest, **change))).encode())
                with self.assertRaises(ValueError):
                    drill.run(*self.args)
                self.docker.assert_not_called()

    def test_receipt_must_match_independent_copy(self):
        self.fixture()
        self.retirement()
        self.extra_side.write_bytes(b"{}")
        with self.assertRaises(ValueError):
            drill.run(*self.args)
        self.docker.assert_not_called()

    def test_same_size_retired_archive_substitution_stops_before_seed(self):
        self.fixture()
        self.retirement()
        self.extra.write_bytes(b"changed")
        with self.assertRaises(ValueError):
            drill.run(*self.args)
        self.docker.assert_not_called()
