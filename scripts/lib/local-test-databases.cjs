'use strict';
const { createHmac, randomBytes } = require('node:crypto');

const allowed = /^sabalanerp_((partner_browser|dispatchdocs|concurrency)_[a-f0-9]{16}|hr_e2e_[a-f0-9]{32})$/;
const identity = `'name', datname, 'oid', oid::text, 'cluster', (pg_control_system()).system_identifier::text`;
const idle = `datdba = 'postgres'::regrole AND NOT datistemplate AND datallowconn
  AND datacl IS NULL AND datconnlimit = -1
  AND NOT EXISTS (SELECT FROM pg_stat_activity WHERE datid = d.oid)
  AND NOT EXISTS (SELECT FROM pg_prepared_xacts WHERE database = d.datname)
  AND NOT EXISTS (SELECT FROM pg_replication_slots WHERE datoid = d.oid)
  AND NOT EXISTS (SELECT FROM pg_subscription WHERE subdbid = d.oid)`;

function localTestDatabases({ sql, key, referenced, now = Date.now, exited = ownerExited }) {
  function sign({ name, oid, cluster }, stamp) {
    return stamp + ':' + createHmac('sha256', key)
      .update(JSON.stringify([name, oid, cluster, stamp])).digest('hex');
  }

  function drop({ name, oid, cluster, marker }) {
    if (referenced(name)) throw Error('Container still references ' + name);
    // psql rechecks the complete identity and activity in the same session.
    // PostgreSQL itself rejects connections racing the ordinary DROP.
    const remaining = sql(`SELECT format('DROP DATABASE %I', datname) FROM pg_database d
WHERE datname = '${name}' AND oid = ${oid}
  AND (pg_control_system()).system_identifier::text = '${cluster}'
  AND shobj_description(oid, 'pg_database') = '${marker}'
  AND ${idle}
\\gexec
SELECT count(*) FROM pg_database WHERE datname = '${name}';`);
    if (remaining !== '0') throw Error('Preserving busy or changed test database ' + name);
  }

  function create(name) {
    if (typeof name !== 'string' || !allowed.test(name)) throw Error('Unsafe test database name');
    const row = JSON.parse(sql(`CREATE DATABASE "${name}";
SELECT json_build_object(${identity}) FROM pg_database WHERE datname = '${name}';`));
    if (row.name !== name || !/^\d+$/.test(row.oid) || !/^\d+$/.test(row.cluster)) throw Error('Unexpected database');
    const marker = sign(row, `sabalanerp-local:v1:${now()}:${process.pid}:${randomBytes(16).toString('hex')}`);
    const marked = sql(`SELECT format('COMMENT ON DATABASE %I IS %L', datname, '${marker}')
FROM pg_database WHERE datname = '${name}' AND oid = ${row.oid}
  AND (pg_control_system()).system_identifier::text = '${row.cluster}'
  AND shobj_description(oid, 'pg_database') IS NULL
\\gexec
SELECT count(*) FROM pg_database WHERE datname = '${name}' AND oid = ${row.oid}
  AND shobj_description(oid, 'pg_database') = '${marker}';`);
    if (marked !== '1') throw Error('Could not establish test database ownership');
    return () => drop({ ...row, marker });
  }
  function sweep() {
    const rows = sql(`SELECT json_build_object(${identity}, 'marker', shobj_description(oid, 'pg_database'),
      'idle', ${idle}) FROM pg_database d
      WHERE shobj_description(oid, 'pg_database') LIKE 'sabalanerp-local:v1:%';`);
    const removed = [];
    for (const line of rows.split(/\r?\n/).filter(Boolean)) {
      const row = JSON.parse(line);
      const match = /^(sabalanerp-local:v1:(\d{13}):([1-9]\d{0,9}):[a-f0-9]{32}):[a-f0-9]{64}$/.exec(row.marker);
      if (!match || typeof row.name !== 'string' || !allowed.test(row.name) ||
          !/^\d+$/.test(row.oid) || !/^\d+$/.test(row.cluster) || row.idle !== true ||
          sign(row, match[1]) !== row.marker || now() - Number(match[2]) < 86400000 ||
          !exited(Number(match[3])) || referenced(row.name)) continue;
      drop(row);
      removed.push(row.name);
    }
    return removed;
  }
  return { create, sweep };
}

function ownerExited(pid) {
  try { process.kill(pid, 0); return false; }
  catch (error) { return error.code === 'ESRCH'; }
}

exports.localTestDatabases = localTestDatabases;

const { execFileSync } = require('node:child_process');
const { homedir, hostname } = require('node:os');
const { readFileSync, writeFileSync, lstatSync } = require('node:fs');
const { join } = require('node:path');

function ownerKey() {
  const file = join(homedir(), '.sabalanerp-local-test-key');
  try { writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size !== 32 || stat.nlink !== 1 ||
      (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) throw Error('Invalid local test ownership key');
  return createHmac('sha256', readFileSync(file)).update(hostname()).digest();
}

function dockerTestDatabases(cwd, { docker, key = ownerKey() } = {}) {
  docker ??= run;
  function run(args, input) {
    try {
      return execFileSync('docker', args, {
        cwd, input, stdio: 'pipe', encoding: 'utf8', windowsHide: true, timeout: 30000,
      }).trim();
    } catch { throw Error('Could not verify or manage local test databases'); }
  }

  function target() {
    const raw = docker(['compose', '-f', 'docker-compose.local.yml', '-p', 'sabalanerp-local',
      'ps', '--no-trunc', '--format', 'json', 'postgres']);
    const result = JSON.parse(raw);
    const service = Array.isArray(result) && result.length === 1 ? result[0] : result;
    if (service.Project !== 'sabalanerp-local' || service.Service !== 'postgres' ||
        service.Name !== 'sabalanerp-local-postgres-1' || service.Health !== 'healthy' ||
        service.State !== 'running' || !/^[a-f0-9]{64}$/.test(service.ID)) {
      throw Error('Unexpected local PostgreSQL target');
    }
    return service.ID;
  }

  let container;
  function verify() {
    const id = target();
    if (!container) {
      const endpoint = process.env.DOCKER_HOST || docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
      if (!/^(unix|npipe):\/\//.test(endpoint) || (process.env.DOCKER_HOST && process.env.DOCKER_CONTEXT)) {
        throw Error('Expected local Docker socket');
      }
      container = id;
      return verify();
    }
    if (container !== id) throw Error('Local PostgreSQL changed during test');
    return id;
  }

  function sql(input) {
    return docker(['exec', '-i', verify(), 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
      '-U', 'postgres', '-d', 'postgres'], input + '\n');
  }

  function referenced(name) {
    verify();
    const ids = docker(['container', 'ls', '-aq', '--no-trunc']).split(/\s+/);
    if (!ids.every(id => /^[a-f0-9]{64}$/.test(id))) throw Error('Incomplete container inventory');
    while (ids.length) {
      verify();
      const batch = ids.splice(0, 32);
      const configs = docker(['container', 'inspect', '--format', '{{json .Config}}', ...batch]).split(/\r?\n/);
      if (configs.length !== batch.length || configs.some(line => !JSON.parse(line))) throw Error('Incomplete container references');
      if (configs.some(line => line.includes(name))) return true;
    }
    return false;
  }

  return localTestDatabases({ sql, key, referenced });
}

exports.dockerTestDatabases = dockerTestDatabases;
