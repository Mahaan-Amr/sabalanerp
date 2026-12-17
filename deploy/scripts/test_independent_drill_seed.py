"""Offline boundary tests. No Docker daemon or database access."""
import hashlib
import json
import os
import sys
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import independent_drill_seed as drill


class Seed(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.inventory = self.root / "role-inventory.json"
        self.plan = dict(checkpointId="deploy-test", ciphertextSha256="a"*64, ciphertextSize=10,
                         snapshotSha256="c"*64, owner="Owner",
                         sourceDatabase=dict(name="source", oid="1", systemIdentifier="123"),
                         roles=[dict(name=name, login=name == "sabalan_application_runtime", connectionLimit=-1, validUntil=None)
                                for name in ("sabalan_allocation_controller", "sabalan_application_runtime",
                                             "sabalan_sepidar_opening_controller")])
        self.inventory.write_bytes(json.dumps(self.plan).encode())
        self.pin = hashlib.sha256(self.inventory.read_bytes()).hexdigest()
        self.target = dict(name="sabalan_drill", oid="42", owner="Owner", systemIdentifier="321")
        (self.root/"marker").write_bytes(b"b"*64)
        (self.root/"owner.password").write_bytes(b"d"*64)
        (self.root/"sabalan_application_runtime.password").write_bytes(b"e"*64)
        self.host = dict(machineUuidSha256="1"*64, kernelBootIdSha256="2"*64)

    def exercise(self, launch, work=None):
        with patch.object(drill, "observe_host", return_value=self.host), \
                patch.object(drill, "private_file", side_effect=lambda path, modes: path.stat().st_size), \
                patch("os.chown", create=True), patch("subprocess.run", side_effect=launch):
            return drill.seed(self.root, self.target, self.inventory, self.pin, work)

    @unittest.skipUnless(sys.platform == "linux", "Linux lock ownership")
    def test_restore_inherits_the_original_private_lock(self):
        self.exercise_handoff()

    @unittest.skipUnless(sys.platform == "linux", "Linux lock ownership")
    def test_unsafe_coordination_blocks_plan_without_transfer(self):
        for fault in ("busy", "extra", "content", "mode", "hardlink", "symlink", "owner"):
            with self.subTest(fault=fault):
                self.exercise_handoff(fault)

    def exercise_handoff(self, fault=None):
        import fcntl

        work = self.root/(fault or "work")
        work.mkdir(mode=0o700)
        directory = work/"coordination"
        lock = directory/"deployment-runtime-control.lock"
        owners = {}
        real_stat = os.fstat

        def launch(command, **options):
            lock.touch(mode=0o600)
            if fault == "busy":
                holder = lock.open()
                self.addCleanup(holder.close)
                fcntl.flock(holder, fcntl.LOCK_EX)
            elif fault == "extra":
                (directory/"extra").touch()
            elif fault == "content":
                lock.write_bytes(b"x")
            elif fault == "mode":
                lock.chmod(0o644)
            elif fault == "hardlink":
                os.link(lock, work/"alias")
            elif fault == "symlink":
                lock.rename(work/"other")
                lock.symlink_to(work/"other")
            owners.update({path.stat().st_ino: (70, 70) for path in (directory, lock)})
            if fault == "owner":
                owners[lock.stat().st_ino] = (70, 71)
            return subprocess.CompletedProcess(command, 0, stdout=b"verified\n")

        def metadata(fd):
            info = real_stat(fd)
            if info.st_ino not in owners:
                return info
            fields = list(info)
            fields[4:6] = owners[info.st_ino]
            return os.stat_result(fields)

        def transfer(fd, uid, gid):
            with lock.open() as contender, self.assertRaises(BlockingIOError):
                fcntl.flock(contender, fcntl.LOCK_EX | fcntl.LOCK_NB)
            owners[real_stat(fd).st_ino] = (uid, gid)

        with patch.object(drill, "Path", return_value=self.root), patch.object(drill, "private_directory"), \
                patch("os.fstat", side_effect=metadata), patch("os.fchown", side_effect=transfer) as chown:
            if fault:
                with self.assertRaises((ValueError, OSError)):
                    self.exercise(launch, work)
                chown.assert_not_called()
                self.assertFalse((self.root/"role-target.json").exists())
                return
            self.assertTrue(self.exercise(launch, work).is_file())
        self.assertEqual(owners, {path.stat().st_ino: (0, 0) for path in (directory, lock)})

    def test_rejects_wrong_target_before_launch(self):
        for key, value in (("owner", "other"), ("name", "source"), ("systemIdentifier", "123"),
                           ("oid", "0"), ("extra", "unexpected")):
            with self.subTest(key=key), patch.dict(self.target, {key: value}), self.assertRaises(ValueError):
                self.exercise(lambda *args, **kwargs: self.fail("unexpected launch"))

    def test_only_socket_and_fresh_coordination_reach_pinned_worker(self):
        def launch(command, **options):
            for flag in ("--network=none", "--read-only", "--cap-drop=ALL", "--pull=never",
                         "--security-opt=no-new-privileges", "--user=70:70",
                         "sha256:bf4a159946b004448a6e5b717ca1c3400e306178a3ea029133385c51c4c916e7"):
                self.assertIn(flag, command)
            self.assertEqual(command.count("--mount"), 2)
            self.assertIn(f"src={self.root/'socket'},dst=/mnt,readonly", " ".join(command))
            for secret in ("b"*64, "d"*64, "e"*64):
                self.assertNotIn(secret, str(command))
                self.assertIn(secret.encode(), options["input"])
            return subprocess.CompletedProcess(command, 0, stdout=b"verified\n")

        sealed = self.exercise(launch)
        self.assertEqual(json.loads(sealed.read_bytes()), {
            **{k: v for k, v in self.plan.items() if k not in ("roles", "owner")},
            "targetDatabase": self.target, "recoveryHost": self.host,
            "format": "sabalan-independent-role-drill-target/v1"})

    def test_worker_migrates_only_after_admission_and_checks_both_tables(self):
        for failure in ("marker", "occupied", "oid", "role", "schema"):
            with self.subTest(failure=failure), self.assertRaises(ValueError):
                self.run_worker(failure)
            self.assertFalse((self.root/"role-target.json").exists())
            (self.root/"coordination").rmdir()
        self.assertTrue(self.run_worker().is_file())

    def test_worker_enrolls_both_controllers_with_their_own_credentials(self):
        (self.root/"sabalan_allocation_controller.password").write_bytes(b"a"*64)
        (self.root/"sabalan_sepidar_opening_controller.password").write_bytes(b"c"*64)
        for role in self.plan["roles"]:
            role["login"] = True
        self.assertTrue(self.run_worker().is_file())

    def test_dormant_snapshot_needs_no_credentials(self):
        (self.root/"sabalan_application_runtime.password").unlink()
        self.plan["roles"][1]["login"] = False
        self.assertTrue(self.run_worker().is_file())

    def run_worker(self, failure=None):
        harness = r"""
const assert = require('node:assert/strict')
const input = JSON.parse(require('node:fs').readFileSync(0))
const {target, marker, roles} = input.request
let migrated = false, ready = false
const activated = new Set()
class Client {
  constructor(options) {
    assert.equal(options.host, '/mnt')
    this.db = options.database
  }
  async connect() {}
  async end() {}
  async query(sql) {
    if (this.db === 'postgres') {
      assert.match(sql, /deployment_drill_environment_marker/)
      return {rows:[{marker:input.failure==='marker'?'wrong':marker}]}
    }
    assert.equal(this.db, target.name)
    if (sql.includes('pg_control_system')) {
      return {rows:[{...target, oid:migrated && input.failure==='oid'?'43':target.oid}]}
    }
    if (sql.startsWith('ALTER ROLE')) {
      assert(migrated && ready)
      const [,name,salt,key] = sql.match(/^ALTER ROLE (\w+) LOGIN PASSWORD 'SCRAM-SHA-256\$4096:([^$]+)\$[^:]+:([^']+)'$/)
      assert(roles.some(role=>role.name===name && role.login) && !activated.has(name))
      const password = {sabalan_application_runtime:'e',sabalan_allocation_controller:'a',
        sabalan_sepidar_opening_controller:'c'}[name].repeat(64)
      const {pbkdf2Sync,createHmac} = require('node:crypto')
      const derived = pbkdf2Sync(password,Buffer.from(salt,'base64'),4096,32,'sha256')
      assert.equal(key,createHmac('sha256',derived).update('Server Key').digest('base64'))
      activated.add(name)
      return {}
    }
    if (sql.includes('pg_authid')) {
      if (activated.size && input.failure==='role') return {rows:[]}
      return {rows:roles.map(role=>({...role,login:activated.has(role.name)}))}
    }
    if (!migrated) {
      assert.match(sql, /pg_class/)
      return {rows:[{empty:input.failure!=='occupied'}]}
    }
    assert.match(sql, /performance_erasure_operations/)
    assert.match(sql, /recovery_operations/)
    ready = input.failure!=='schema'
    return {rows:[{ready}]}
  }
}
function execFileSync(file, args, opts) {
  assert.deepEqual([file,...args], ['sh','scripts/with-backend-control-ownership.sh',
    './node_modules/.bin/prisma','migrate','deploy'])
  const url = new URL(opts.env.DATABASE_URL)
  assert.equal(url.searchParams.get('host'), '/mnt')
  assert.equal(url.password, input.request.password)
  assert.equal(opts.env.NODE_ENV, 'test')
  assert.equal(opts.env.BACKEND_RUNTIME_ROLE, 'control')
  migrated = true
  console.error('migration')
}
const modules = {'pg':{Client},'node:child_process':{execFileSync},'node:fs':{
  readFileSync:file=>file===0?JSON.stringify(input.request):'362ee2fe330c54150a0a5aac7fcf2c8555959357'}}
new Function('require',input.script)(name=>modules[name] || require(name))
"""
        run = subprocess.run
        def launch(command, **options):
            data = dict(script=command[-1], request=json.loads(options["input"]), failure=failure)
            result = run(["node", "-e", harness], input=json.dumps(data).encode(), capture_output=True)
            self.assertEqual(b"migration" in result.stderr, failure not in ("marker", "occupied"))
            return result

        self.inventory.write_bytes(json.dumps(self.plan).encode())
        self.pin = hashlib.sha256(self.inventory.read_bytes()).hexdigest()
        return self.exercise(launch)
