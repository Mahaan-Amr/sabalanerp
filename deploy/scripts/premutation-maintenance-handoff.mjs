import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPinnedContent } from './prebuilt-release-plan.mjs';
import { validatePreservationJournal } from './preserved-clamav.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const id = /^deploy-[A-Za-z0-9_-]{8,100}$/;
const commit = /^[a-f0-9]{40}$/;
const digest = /^[a-f0-9]{64}$/;
const previousGates = [
  'postgres-query-and-isolated-write', 'inquiry-sqlite-integrity', 'backend-readiness',
  'frontend-health', 'inquiry-health', 'nginx-health', 'contracts-storage', 'hr-storage',
  'accounting-storage', 'dispatch-storage', 'support-storage', 'performance-export-storage',
  'uploads-storage', 'database-file-references', 'database-connection-capacity',
];

export function verifyHandoff(plan, session, marker, entries, gateReport, observedImages, database, reconcile = false) {
  assert.equal(plan.format, 'sabalan-premutation-maintenance-handoff/v1');
  assert.match(plan.previousOperation, id);
  assert.match(session.deploymentId, id);
  assert.notEqual(plan.previousOperation, session.deploymentId);
  assert.match(plan.baselineCommit, commit);
  assert.match(plan.targetCommit, commit);
  assert.equal(session.targetCommit, plan.targetCommit);
  assert.equal(session.releaseId, session.deploymentId.slice('deploy-'.length));
  assert.equal(session.phase, reconcile ? 'PREFLIGHT' : 'MAINTENANCE_REQUESTED');
  assert.equal(session.bootstrap, false);
  assert.equal(session.purpose, undefined);
  assert.equal(marker.deploymentId, plan.previousOperation);
  assert.equal(marker.releaseId, plan.previousOperation.slice('deploy-'.length));

  const first = validatePreservationJournal(entries);
  const last = entries.at(-1);
  assert.equal(first.deploymentId, plan.previousOperation);
  assert.equal(first.event, 'deployment-prepared');
  assert.equal(last.event, 'deployment-finished');
  assert.equal(last.phase, 'RECOVERY_REQUIRED');
  assert.ok(entries.some(entry => entry.phase === 'SERVICES_DRAINED'));
  const priorPhases = ['PREFLIGHT', 'LEASE_ACQUIRED', 'MAINTENANCE_REQUESTED', 'TRAFFIC_BLOCKED', 'SERVICES_DRAINED'];
  assert.ok(entries.slice(0, -1).every(entry => priorPhases.includes(entry.phase)), 'OLD_OPERATION_REACHED_CHECKPOINT_OR_MUTATION');

  assert.equal(gateReport.format, 'sabalan-deployment-report');
  assert.equal(gateReport.version, 1);
  assert.equal(gateReport.mode, 'PREVIOUS_UNCHANGED');
  assert.equal(gateReport.deploymentId, plan.gateReportId);
  assert.equal(gateReport.targetCommit, plan.baselineCommit);
  assert.ok(Date.parse(gateReport.createdAt) > Date.parse(last.at));
  assert.ok(gateReport.gates.every(gate => gate.passed === true));
  assert.deepEqual(gateReport.gates.map(gate => gate.name).sort(), [...previousGates].sort());
  assert.deepEqual(session.rollbackReleaseSet, plan.images);
  assert.deepEqual(observedImages, plan.containers);
  for (const service of ['backend', 'frontend', 'inquiry', 'nginx', 'postgres']) {
    assert.match(plan.images[service], /^sha256:[a-f0-9]{64}$/);
    assert.equal(observedImages[service].image, plan.images[service]);
    assert.equal(observedImages[service].health, 'healthy');
  }
  for (const service of ['backend', 'frontend', 'inquiry']) {
    assert.equal(observedImages[service].sourceCommit, plan.baselineCommit);
  }
  if (reconcile) {
    assert.equal(first.details?.rollbackRuntimeCommit, plan.baselineCommit);
    assert.equal(first.details?.rollbackRuntimeBackendImage, plan.images.backend);
    assert.deepEqual(database, { priorTerminal: true, newLease: false, advisoryOwned: true });
  } else {
    assert.deepEqual(database, { priorTerminal: true, newLease: true, advisoryOwned: true });
  }
}

function assertHostLock(file) {
  const named = fs.lstatSync(file, { bigint: true });
  const held = fs.fstatSync(9, { bigint: true });
  assert.ok(named.isFile() && named.uid === 0n && named.nlink === 1n && !(named.mode & 0o022n));
  assert.equal(held.dev, named.dev);
  assert.equal(held.ino, named.ino);
  const locks = fs.readFileSync('/proc/self/fdinfo/9', 'utf8');
  assert.match(locks, new RegExp(`^lock:.*FLOCK\\s+ADVISORY\\s+WRITE.*:${named.ino}\\s+0\\s+EOF$`, 'm'));
}

function readDatabase(session, previousOperation, postgres, pin) {
  assert.match(session.deploymentId, id);
  assert.match(previousOperation, id);
  assert.match(session.targetCommit, commit);
  assert.match(session.leaseToken, /^[a-f0-9]{32,128}$/);
  assert.match(postgres, /^[a-f0-9]{64}$/);
  assert.match(pin, digest);
  const query = `SELECT json_build_object(
    'priorTerminal', EXISTS (SELECT 1 FROM deployment_operations WHERE id = '${previousOperation}'
      AND (phase = 'RECOVERY_REQUIRED' OR (phase = 'ABORTED'
        AND "reportJson"->'premutationReconciliation'->>'planSha256' = '${pin}'))
      AND "activeKey" IS NULL AND "completedAt" IS NOT NULL AND "checkpointJson" IS NULL),
    'newLease', EXISTS (SELECT 1 FROM deployment_operations WHERE id = '${session.deploymentId}'
      AND phase = 'MAINTENANCE_REQUESTED' AND "activeKey" = 'production' AND "leaseToken" = '${session.leaseToken}'
      AND "targetCommit" = '${session.targetCommit}'
      AND "leaseExpiresAt" > clock_timestamp() AT TIME ZONE 'UTC'),
    'advisoryOwned', EXISTS (SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE l.locktype = 'advisory' AND l.granted AND l.mode = 'ExclusiveLock'
      AND l.classid = 0 AND l.objid = 741936425 AND l.objsubid = 1
      AND a.datname = 'postgres' AND a.application_name = 'sabalan-lock-${session.deploymentId}')
  );`;
  return JSON.parse(execFileSync('docker', [
    'exec', '-i', postgres, 'sh', '-c', 'exec psql -X -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
  ], { input: query, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], timeout: 15_000 }));
}

function reconcilePreviousOperation(session, previousOperation, postgres, pin) {
  // The host owner already proved the previous journal and live baseline under FD9.
  // Release the incident blocker without changing its journal, lease token, or maintenance marker.
  const query = `WITH old AS (
    SELECT id, phase FROM deployment_operations WHERE id = '${previousOperation}'
      AND (phase = 'RECOVERY_REQUIRED' OR (phase = 'ABORTED'
        AND "reportJson"->'premutationReconciliation'->>'planSha256' = '${pin}'))
      AND "activeKey" IS NULL AND "completedAt" IS NOT NULL AND "checkpointJson" IS NULL
      AND NOT EXISTS (SELECT 1 FROM deployment_operations WHERE "activeKey" IS NOT NULL)
      AND EXISTS (SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
        WHERE l.locktype = 'advisory' AND l.granted AND l.mode = 'ExclusiveLock'
        AND l.classid = 0 AND l.objid = 741936425 AND l.objsubid = 1
        AND a.datname = 'postgres' AND a.application_name = 'sabalan-lock-${session.deploymentId}')
      FOR UPDATE
    ), closed AS (
      UPDATE deployment_operations d SET phase = 'ABORTED', "updatedAt" = clock_timestamp(),
        "reportJson" = COALESCE(d."reportJson", '{}'::jsonb) ||
          jsonb_build_object('premutationReconciliation', jsonb_build_object('planSha256', '${pin}',
            'operation', '${session.deploymentId}', 'maintenanceRetained', true))
      FROM old WHERE d.id = old.id AND old.phase = 'RECOVERY_REQUIRED' RETURNING d.id
    ) SELECT EXISTS (SELECT 1 FROM closed UNION ALL SELECT id FROM old WHERE phase = 'ABORTED');`;
  const result = execFileSync('docker', [
    'exec', '-i', postgres, 'sh', '-c', 'exec psql -X -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
  ], { input: query, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], timeout: 15_000 }).trim();
  assert.equal(result, 't');
  console.log(JSON.stringify({ reconciled: true, previousOperation, planSha256: pin, maintenanceRetained: true }));
}

function main(pin, reconcile) {
  assert.equal(process.platform, 'linux');
  assert.equal(process.getuid(), 0);
  assert.match(pin, digest);
  const root = '/opt/sabalanerp';
  assert.equal(process.cwd(), root);
  const lock = path.join(root, '.deploy-state/deployment.lock');
  assertHostLock(lock);
  const reports = path.join(root, 'reports/deploy');
  const plan = JSON.parse(readPinnedContent(path.join(reports, `premutation-handoff-${pin}.json`), pin, { privatePlan: true }));
  assert.match(plan.previousOperation, id);
  assert.match(plan.gateReportId, /^[A-Za-z0-9_-]{8,100}$/);
  const session = JSON.parse(readPinnedContent(path.join(reports, 'active-deployment-session.json')));
  const journal = readPinnedContent(path.join(reports, `${plan.previousOperation}.journal.jsonl`), plan.previousJournalSha256);
  const entries = journal.toString('utf8').trim().split('\n').map(line => JSON.parse(line));
  const gateReport = JSON.parse(readPinnedContent(path.join(reports, `${plan.gateReportId}.previous.json`), plan.gateReportSha256));
  const coordination = execFileSync('docker', ['volume', 'inspect', '--format', '{{.Mountpoint}}', 'sabalanerp_recovery_coordination'], { encoding: 'utf8' }).trim();
  assert.equal(coordination, '/var/lib/docker/volumes/sabalanerp_recovery_coordination/_data');
  const markerPath = path.join(coordination, 'deployment-maintenance.json');
  const marker = JSON.parse(readPinnedContent(markerPath, plan.maintenanceSha256));
  const observed = Object.fromEntries(Object.keys(plan.images).map(service => {
    assert.ok(['backend', 'frontend', 'inquiry', 'nginx', 'postgres', 'clamav'].includes(service));
    const format = '{{.Id}} {{.Image}} {{.State.Health.Status}} {{.State.StartedAt}} {{.RestartCount}} {{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "io.sabalan.performance.source-commit"}}';
    const [container, image, health, startedAt, restarts, project, sourceCommit] = execFileSync('docker', ['inspect', '--format', format, `sabalanerp-${service}-1`], { encoding: 'utf8' }).trim().split(' ');
    assert.equal(project, 'sabalanerp');
    return [service, { container, image, health, startedAt, restarts: Number(restarts), ...(sourceCommit ? { sourceCommit } : {}) }];
  }));
  const postgres = observed.postgres.container;
  verifyHandoff(plan, session, marker, entries, gateReport, observed,
    readDatabase(session, plan.previousOperation, postgres, pin), reconcile);
  if (reconcile) {
    assertHostLock(lock);
    readPinnedContent(markerPath, plan.maintenanceSha256);
    reconcilePreviousOperation(session, plan.previousOperation, postgres, pin);
    return;
  }
  const intent = path.join(reports, `premutation-handoff-${session.deploymentId}.intent.json`);
  const keep = (file, value) => {
    const fd = fs.openSync(file, 'wx', 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(value) + '\n'); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
  };
  keep(intent, { previousOperation: plan.previousOperation, nextOperation: session.deploymentId, planSha256: pin, oldMarkerSha256: plan.maintenanceSha256 });
  const dir = fs.openSync(reports, 'r');
  try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
  const next = { ...marker, deploymentId: session.deploymentId, releaseId: session.releaseId };
  const candidate = path.join(coordination, `.maintenance-handoff-${randomBytes(12).toString('hex')}`);
  keep(candidate, next);
  assertHostLock(lock);
  readPinnedContent(markerPath, plan.maintenanceSha256);
  assert.deepEqual(readDatabase(session, plan.previousOperation, postgres, pin), { priorTerminal: true, newLease: true, advisoryOwned: true });
  fs.renameSync(candidate, markerPath);
  const markerDirectory = fs.openSync(coordination, 'r');
  try { fs.fsyncSync(markerDirectory); } finally { fs.closeSync(markerDirectory); }
  console.log(JSON.stringify({ handoff: true, planSha256: pin, markerSha256: sha(fs.readFileSync(markerPath)) }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const reconcile = process.argv[3] === '--reconcile-before-lease';
    assert.equal(process.argv.length, reconcile ? 4 : 3);
    main(process.argv[2], reconcile);
  } catch {
    console.error('PREMUTATION_MAINTENANCE_HANDOFF_REFUSED');
    process.exitCode = 1;
  }
}
