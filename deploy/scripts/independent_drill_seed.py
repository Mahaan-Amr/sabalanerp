"""Seed only inside independent_drill_bootstrap.bootstrap's live private scope."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import uuid

from independent_drill_bootstrap import BACKUP, parse_inventory, private_directory, private_file, require, validate_target

IMAGE = "sha256:bf4a159946b004448a6e5b717ca1c3400e306178a3ea029133385c51c4c916e7"
WORKER = r"""
const assert = require('node:assert/strict')
const {readFileSync} = require('node:fs')
const {execFileSync} = require('node:child_process')
const {Client} = require('pg')

// PostgreSQL accepts a SCRAM verifier directly. Keep the password out of SQL,
// including failed-statement logs. The bootstrap secret is lowercase hex.
function verifier(password) {
  const {randomBytes, pbkdf2Sync, createHmac, createHash} = require('node:crypto')
  const salt = randomBytes(16)
  const key = pbkdf2Sync(password, salt, 4096, 32, 'sha256')
  const sign = label => createHmac('sha256', key).update(label).digest()
  const stored = createHash('sha256').update(sign('Client Key')).digest('base64')
  return 'SCRAM-SHA-256$4096:' + salt.toString('base64') + '$' + stored + ':' + sign('Server Key').toString('base64')
}

async function seed() {
  assert.equal(readFileSync('/app/.allocation-build-commit', 'utf8').trim(),
    '362ee2fe330c54150a0a5aac7fcf2c8555959357')
  const {target, password, marker, roles, passwords} = JSON.parse(readFileSync(0, 'utf8'))

  async function check(database, verify) {
    const client = new Client({database, user:target.owner, password, host:'/mnt', port:5432,
      connectionTimeoutMillis:10000, statement_timeout:30000})
    try {
      await client.connect()
      await verify(client)
    } finally {
      await client.end()
    }
  }

  async function observe(seeded, activate=false) {
    await check('postgres', async client => {
      const result = await client.query(`SELECT marker FROM public.deployment_drill_environment_marker
        WHERE singleton AND (pg_control_system()).system_identifier::text=$1`, [target.systemIdentifier])
      assert.deepEqual(result.rows, [{marker}])
    })
    await check(target.name, async client => {
      const identity = await client.query(`
        SELECT d.datname AS name,d.oid::text AS oid,r.rolname AS owner,
          (pg_control_system()).system_identifier::text AS "systemIdentifier"
        FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba
        WHERE d.datname=current_database() AND r.rolname=session_user AND r.rolname=current_user
          AND r.rolsuper AND r.rolcanlogin AND inet_server_addr() IS NULL
          AND current_setting('listen_addresses')='' AND current_setting('unix_socket_directories')='/mnt'
          AND current_setting('server_version_num')='150016'`)
      assert.deepEqual(identity.rows, [target])
      const principals = await client.query(`
        SELECT rolname AS name,rolcanlogin AS login,rolconnlimit AS "connectionLimit",
          rolvaliduntil::text AS "validUntil"
        FROM pg_authid r WHERE rolname=ANY($1::text[])
          AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolinherit OR rolreplication OR rolbypassrls)
          AND ((rolcanlogin AND rolpassword LIKE 'SCRAM-SHA-256$%') OR (NOT rolcanlogin AND rolpassword IS NULL))
          AND NOT EXISTS (SELECT FROM pg_auth_members WHERE roleid=r.oid OR member=r.oid)
          AND NOT EXISTS (SELECT FROM pg_db_role_setting WHERE setrole=r.oid)
          AND NOT EXISTS (SELECT FROM pg_shdepend WHERE refclassid='pg_authid'::regclass
            AND refobjid=r.oid AND deptype='o')
        ORDER BY rolname COLLATE "C"`, [roles.map(role => role.name)])
      assert.deepEqual(principals.rows, seeded && !activate ? roles : roles.map(role => ({...role, login:false})))
      if (!seeded) {
        const result = await client.query(`
          SELECT NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace)
            AND NOT EXISTS (SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace)
            AND NOT EXISTS (SELECT FROM pg_type WHERE typnamespace='public'::regnamespace)
            AND NOT EXISTS (SELECT FROM pg_namespace WHERE nspname NOT IN
              ('pg_catalog','pg_toast','public','information_schema')) AS empty`)
        assert.deepEqual(result.rows, [{empty:true}])
      } else {
        const result = await client.query(`
          SELECT count(*)=2 AS ready FROM pg_class WHERE relnamespace='public'::regnamespace
            AND relkind='r' AND relname IN ('recovery_operations','performance_erasure_operations')`)
        assert.deepEqual(result.rows, [{ready:true}])
        // Only fixed identifiers may reach ALTER ROLE, after the dormant seed.
        if (activate) {
          for (const name of ['sabalan_allocation_controller', 'sabalan_application_runtime',
                              'sabalan_sepidar_opening_controller']) {
            if (Object.hasOwn(passwords, name)) {
              await client.query("ALTER ROLE " + name + " LOGIN PASSWORD '" + verifier(passwords[name]) + "'")
            }
          }
        }
      }
    })
  }

  await observe(false)
  const url = new URL('postgresql://localhost:5432/sabalan_drill?host=/mnt&connection_limit=2&pool_timeout=10')
  url.username = target.owner
  url.password = password
  execFileSync('sh', ['scripts/with-backend-control-ownership.sh','./node_modules/.bin/prisma','migrate','deploy'],
    {stdio:'ignore', env:{PATH:process.env.PATH, HOME:'/tmp', NODE_ENV:'test', BACKEND_RUNTIME_ROLE:'control',
      DATABASE_URL:url.href, PRISMA_HIDE_UPDATE_MESSAGE:'1', CHECKPOINT_DISABLE:'1'}})
  if (Object.keys(passwords).length) await observe(true, true)
  await observe(true)
}

seed().then(() => process.stdout.write('verified\n')).catch(() => process.exit(1))
"""


def observe_host():
    require(sys.platform == "linux" and os.geteuid() == 0)

    def digest(path):
        value = Path(path).read_text().strip().lower()
        identity = uuid.UUID(value)
        require(str(identity) == value and 0 < identity.int < 2**128-1)
        return hashlib.sha256(value.encode()).hexdigest()

    machine = digest("/sys/class/dmi/id/product_uuid")
    require(machine == BACKUP)
    return dict(machineUuidSha256=machine, kernelBootIdSha256=digest("/proc/sys/kernel/random/boot_id"))


def transfer_coordination(directory: Path, original):
    """Hand the seed worker's existing lock to the root restore worker."""
    import fcntl

    name = "deployment-runtime-control.lock"
    flags = os.O_RDONLY | os.O_NOFOLLOW
    parent = os.open(directory, flags | os.O_DIRECTORY)
    try:
        require(os.path.samestat(original, os.fstat(parent)))
        lock = os.open(name, flags | os.O_NONBLOCK, dir_fd=parent)
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)

            def verify(owner):
                folder, entry = os.fstat(parent), os.fstat(lock)
                require(os.path.samestat(folder, directory.lstat())
                        and os.path.samestat(entry, (directory/name).lstat())
                        and folder.st_mode == stat.S_IFDIR | 0o700
                        and entry.st_mode == stat.S_IFREG | 0o600
                        and entry.st_nlink == 1 and entry.st_size == 0
                        and folder.st_uid == folder.st_gid == entry.st_uid == entry.st_gid == owner
                        and os.listdir(parent) == [name])

            verify(70)
            for fd in (lock, parent):
                os.fchown(fd, 0, 0)
                os.fsync(fd)
            verify(0)
        finally:
            os.close(lock)
    finally:
        os.close(parent)


def seed(scratch: Path, target: dict, inventory: Path, pin: str, work: Path = None) -> Path:
    host = observe_host()
    require(inventory.name == "role-inventory.json" and private_file(inventory, {0o400}) <= 16384)
    plan = parse_inventory(inventory.read_bytes(), pin)
    validate_target(target, plan)
    del plan["owner"]

    def secret(path):
        require(private_file(path, {0o400}) == 64)
        value = path.read_bytes().decode("ascii")
        require(re.fullmatch("[a-f0-9]{64}", value))
        return value

    request = dict(target=target, roles=plan.pop("roles"), password=secret(scratch/"owner.password"),
                   marker=secret(scratch/"marker"))
    request["passwords"] = {role["name"]: secret(scratch/(role["name"]+".password"))
                            for role in request["roles"] if role["login"]}
    if work is not None:
        private_directory(work)
        require(Path("/root") in work.parents)
    coordination = (work or scratch)/"coordination"
    coordination.mkdir(mode=0o700)
    original = coordination.lstat()
    os.chown(coordination, 70, 70)
    command = [
        "/usr/bin/docker", "--host=unix:///var/run/docker.sock", "run", "--rm", "-i", "--pull=never",
        "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
        "--user=70:70", "--ulimit=core=0", "--log-driver=none",
        "--tmpfs=/tmp:rw,nosuid,nodev,size=256m,mode=1777",
        "--mount", f"type=bind,src={scratch/'socket'},dst=/mnt,readonly",
        "--mount", f"type=bind,src={coordination},dst=/app/recovery-coordination",
        "--workdir=/app", "--entrypoint=node", IMAGE, "-e", WORKER,
    ]
    result = subprocess.run(command, input=json.dumps(request).encode(), stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"})
    require(result.returncode == 0 and result.stdout == b"verified\n" and observe_host() == host)
    if work is not None:
        transfer_coordination(coordination, original)
    plan.update(format="sabalan-independent-role-drill-target/v1", recoveryHost=host, targetDatabase=target)
    destination = scratch/"role-target.json"
    with os.fdopen(os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o400), "wb") as stream:
        stream.write(json.dumps(plan, sort_keys=True).encode())
        stream.flush()
        os.fsync(stream.fileno())
    private_file(destination, {0o400})
    return destination
