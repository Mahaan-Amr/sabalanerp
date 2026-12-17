"""Offline boundary tests. No Docker daemon or database access."""
import hashlib
import json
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

    def exercise(self, launch):
        with patch.object(drill, "observe_host", return_value=self.host), \
                patch.object(drill, "private_file", side_effect=lambda path, modes: path.stat().st_size), \
                patch("os.chown", create=True), patch("subprocess.run", side_effect=launch):
            return drill.seed(self.root, self.target, self.inventory, self.pin)

    def test_only_socket_and_fresh_coordination_reach_pinned_worker(self):
        def launch(command, **options):
            for flag in ("--network=none", "--read-only", "--cap-drop=ALL", "--pull=never",
                         "--security-opt=no-new-privileges", "--user=70:70",
                         "sha256:07f908fe7958aa06f821958fbbccc1b83ad6a2df94ed77a08ffe2b2b735a3f63"):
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
        harness = r"""
const assert = require('node:assert/strict')
const input = JSON.parse(require('node:fs').readFileSync(0))
const {target, marker, roles} = input.request
let migrated = false, activated = false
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
      assert(migrated && !activated && !sql.includes('e'.repeat(64)))
      assert.match(sql, /^ALTER ROLE sabalan_application_runtime LOGIN PASSWORD 'SCRAM-SHA-256\$4096:/)
      activated = true
      return {}
    }
    if (sql.includes('pg_authid')) {
      if (!activated) return {rows:roles.map(role=>({...role,login:false}))}
      return {rows: migrated && input.failure==='role'?[]:roles}
    }
    if (!migrated) {
      assert.match(sql, /pg_class/)
      return {rows:[{empty:input.failure!=='occupied'}]}
    }
    assert.match(sql, /performance_erasure_operations/)
    assert.match(sql, /recovery_operations/)
    return {rows:[{ready:input.failure!=='schema'}]}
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
  readFileSync:file=>file===0?JSON.stringify(input.request):'647c3d2651a7111e0d834b3458f22e5a60cac338'}}
new Function('require',input.script)(name=>modules[name] || require(name))
"""
        run = subprocess.run
        def launch(command, **options):
            data = dict(script=command[-1], request=json.loads(options["input"]), failure=failure)
            result = run(["node", "-e", harness], input=json.dumps(data).encode(), capture_output=True)
            self.assertEqual(b"migration" in result.stderr, failure not in ("marker", "occupied"))
            return result

        for failure in ("marker", "occupied", "oid", "role", "schema", None):
            with self.subTest(failure=failure):
                if failure:
                    with self.assertRaises(ValueError):
                        self.exercise(launch)
                    self.assertFalse((self.root/"role-target.json").exists())
                    (self.root/"coordination").rmdir()
                else:
                    self.assertTrue(self.exercise(launch).is_file())
