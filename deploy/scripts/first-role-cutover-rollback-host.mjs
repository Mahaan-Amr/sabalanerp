import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertFirstRoleHostLock, readFirstRolePrivateFile, switchFirstRoleEnvironment,
  withFirstRoleRuntimeEnvironment } from './first-role-cutover-host-environment.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(value);
const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const parse = file => JSON.parse(readFirstRolePrivateFile(file).bytes);
const reject = () => { throw new Error('FIRST_ROLE_ROLLBACK_HOST_BOUNDARY_UNPROVEN'); };

function loadOwnedEnvironment(root, reportDir, environment) {
  assertFirstRoleHostLock(root);
  const session = parse(path.join(reportDir, 'active-deployment-session.json'));
  const { purpose, deploymentId, releaseId, leaseToken, targetCommit, firstRoleCutover, phase } = session;
  const beforeSha256 = firstRoleCutover?.beforeEnvironmentSha256;
  const afterSha256 = firstRoleCutover?.afterEnvironmentSha256;
  if (purpose !== 'first-database-role-cutover' || session.bootstrap !== false || !id(deploymentId) || !id(releaseId)
    || !/^[a-f0-9]{40}$/.test(targetCommit ?? '') || !sha(leaseToken) || !sha(beforeSha256) || !sha(afterSha256)
    || beforeSha256 === afterSha256 || !['MUTATION_STARTED', 'MIGRATIONS_APPLIED', 'RELEASE_STARTED', 'GATES_PASSED', 'ROLLBACK_STARTED'].includes(phase)) reject();
  const current = hash(readFirstRolePrivateFile(environment).bytes);
  if (current === beforeSha256) return { session, retained: environment, expected: { deploymentId, beforeSha256, afterSha256 } };
  const retained = path.join(reportDir, `first-role-environment-${deploymentId}.previous`);
  if (current !== afterSha256 || hash(readFirstRolePrivateFile(retained).bytes) !== beforeSha256) reject();
  return { session, retained, expected: { deploymentId, beforeSha256, afterSha256 } };
}

function docker(args, input) {
  return execFileSync('docker', args, { input, encoding: 'utf8', timeout: 15_000, stdio: ['pipe', 'pipe', 'ignore'] }).trim();
}

async function switchOwnedEnvironment(root, reportDir, environment, postgres, credential) {
  if (!/^[a-f0-9]{12,64}$/.test(postgres ?? '')) reject();
  const { session, expected } = loadOwnedEnvironment(root, reportDir, environment);
  const { deploymentId, releaseId, leaseToken, targetCommit, rollbackReleaseSet } = session;
  const action = credential ? 'apply' : 'restore';
  const phase = credential ? 'MUTATION_STARTED' : 'ROLLBACK_STARTED';
  const aclAction = credential ? 'activate' : 'restore';
  if (session.phase !== phase) reject();
  const [container] = JSON.parse(docker(['inspect', postgres]));
  if (!container.Id.startsWith(postgres) || container.Image !== rollbackReleaseSet?.postgres || container.State?.Running !== true
    || container.Config?.Labels?.['com.docker.compose.project'] !== 'sabalanerp'
    || container.Config?.Labels?.['com.docker.compose.service'] !== 'postgres') reject();
  const coordination = docker(['volume', 'inspect', 'sabalanerp_recovery_coordination', '--format', '{{.Mountpoint}}']);
  if (!path.isAbsolute(coordination)) reject();
  const proveBoundary = () => {
    const marker = parse(path.join(coordination, 'deployment-maintenance.json'));
    const checkpoint = parse(path.join(coordination, 'deployment-checkpoint.json'));
    if (marker.deploymentId !== deploymentId || marker.releaseId !== releaseId || checkpoint.deploymentId !== deploymentId
      || checkpoint.releaseId !== releaseId || checkpoint.targetCommit !== targetCommit
      || !sha(checkpoint.checksum) || !sha(checkpoint.canonicalMetadataSha256)
      || checkpoint.localVerified !== true || checkpoint.remoteVerified !== true || checkpoint.localRestoreVerified !== true) return false;
    // Values interpolated here are limited to checked identifiers or lowercase hexadecimal.
    const sql = `BEGIN READ ONLY;
      SELECT count(*) FROM public.deployment_operations WHERE id = '${deploymentId}' AND "releaseId" = '${releaseId}'
        AND "targetCommit" = '${targetCommit}' AND "leaseToken" = '${leaseToken}' AND "activeKey" = 'production'
        AND phase = '${phase}' AND "leaseExpiresAt" > clock_timestamp() AT TIME ZONE 'UTC'
        AND "checkpointJson"->>'checksum' = '${checkpoint.checksum}'
        AND "reportJson"->'firstRoleCutoverAcl'->>'action' = '${aclAction}'
        AND "reportJson"->'firstRoleCutoverAcl'->>'checkpointSha256' = '${checkpoint.checksum}'
        AND "reportJson"->'firstRoleCutoverAcl'->>'checkpointMetadataSha256' = '${checkpoint.canonicalMetadataSha256}'
        AND NOT EXISTS (SELECT 1 FROM pg_stat_activity WHERE usename = 'sabalan_application_runtime')
        AND EXISTS (
          SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
          WHERE l.locktype = 'advisory' AND l.granted AND l.mode = 'ExclusiveLock'
            AND l.classid = 0 AND l.objid = 741936425 AND l.objsubid = 1 AND a.datname = 'postgres'
            AND a.application_name = 'sabalan-lock-${deploymentId}'
        );
      ROLLBACK;`;
    return docker(['exec', '-i', postgres, 'sh', '-c', 'exec psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], sql) === '1';
  };
  const afterBytes = credential
    ? withFirstRoleRuntimeEnvironment(readFirstRolePrivateFile(loadOwnedEnvironment(root, reportDir, environment).retained).bytes, credential)
    : undefined;
  await switchFirstRoleEnvironment({ root, reportDir, environment, expected, action, afterBytes, proveBoundary });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [command, root, report, environment, postgres, credentialFile] = process.argv.slice(2);
    if (command === 'original-environment' && process.argv.length === 6) {
      process.stdout.write(loadOwnedEnvironment(root, report, environment).retained);
    } else if (command === 'verify-restricted-environment' && process.argv.length === 6) {
      const { retained } = loadOwnedEnvironment(root, report, environment);
      if (retained === environment) reject();
    } else if (command === 'restore-environment' && process.argv.length === 7) {
      await switchOwnedEnvironment(root, report, environment, postgres);
    } else if (command === 'apply-environment' && process.argv.length === 8) {
      const credential = readFirstRolePrivateFile(credentialFile, 43).bytes;
      try { await switchOwnedEnvironment(root, report, environment, postgres, credential); }
      finally { credential.fill(0); }
    } else reject();
  } catch {
    console.error('The original first-role environment cannot be restored under the current checkpoint and lease.');
    process.exitCode = 1;
  }
}
