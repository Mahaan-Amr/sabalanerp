import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Client } from 'pg';

const root = path.resolve(import.meta.dirname, '..');
const compose = ['compose', '-p', 'sabalanerp-local', '-f', 'docker-compose.local.yml'];
const docker = args => execFileSync('docker', [...compose, ...args], { cwd: root, encoding: 'utf8' }).trim();
function localPort(name, targetPort) {
  const rows = docker(['ps', '--format', 'json', name]);
  const service = rows && JSON.parse(rows);
  const instance = Array.isArray(service) ? service[0] : service;
  const port = instance?.Publishers?.find(p => p.URL === '127.0.0.1' && p.TargetPort === targetPort);
  if (instance?.Project !== 'sabalanerp-local' || instance.Service !== name ||
      instance.State !== 'running' || instance.Health !== 'healthy' || !port) {
    throw Error(`Start the healthy sabalanerp-local ${name} with npm run docker:local:up before running hiring tests.`);
  }
  return port.PublishedPort;
}

const frontendPort = localPort('frontend', 3000);
const url = new URL(`postgresql://postgres@127.0.0.1:${localPort('postgres', 5432)}/postgres`);
url.password = encodeURIComponent(docker(['exec', '-T', 'postgres', 'printenv', 'POSTGRES_PASSWORD']));
const admin = new Client({ connectionString: url.toString() });
const id = randomUUID().replaceAll('-', '');
const database = 'sabalanerp_hr_e2e_' + id;

await admin.connect();
try {
  await admin.query(`CREATE DATABASE "${database}"`);
  try {
    url.pathname = '/' + database;
    url.searchParams.set('schema', 'public');
    const child = spawn(process.execPath, [
      path.join(root, 'node_modules/@playwright/test/cli.js'), 'test',
      '--config=playwright.hr-hiring.config.ts', ...process.argv.slice(2),
    ], {
      cwd: root, stdio: 'inherit',
      env: {
        ...process.env, DATABASE_URL: url.toString(), HR_HIRING_E2E_RUN_ID: id,
        HR_HIRING_E2E_FRONTEND_PORT: String(frontendPort),
      },
    });
    const interrupt = () => child.kill('SIGINT');
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    try {
      process.exitCode = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', code => resolve(code ?? 1));
      });
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    }
  } finally {
    await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);
  }
} finally {
  await admin.end();
}
