import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdtempSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { assertFirstRoleHostLock } from './first-role-cutover-host-environment.mjs';
import { privateDirectoryReader } from './lib/customer-allocation-controller.mjs';
import { readSepidarOpeningEvidence } from './lib/sepidar-opening-controller.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const hex = /^[a-f0-9]{64}$/;
const id = /^[a-zA-Z0-9_-]{1,160}$/;
const imageId = /^sha256:[a-f0-9]{64}$/;
const requireProof = value => { if (!value) throw new Error('SEPIDAR_57_NATIVE_HOST_PROOF_REFUSED'); };
const docker = (args, input, timeout = 15_000) => execFileSync('docker', args, {
  input, encoding: 'utf8', timeout, maxBuffer: 1024 * 1024, stdio: ['pipe', 'pipe', 'ignore'],
}).trim();

function runningService(name) {
  const [container] = JSON.parse(docker(['inspect', `sabalanerp-${name}-1`]));
  requireProof(container.State?.Running === true && container.State.Health?.Status === 'healthy'
    && container.Config?.Labels?.['com.docker.compose.project'] === 'sabalanerp'
    && container.Config?.Labels?.['com.docker.compose.service'] === name && imageId.test(container.Image));
  return container;
}

function environment(container, key) {
  const entries = container.Config.Env.filter(item => item.startsWith(key + '='));
  requireProof(entries.length === 1);
  return entries[0].slice(key.length + 1);
}

function noMaintenance() {
  const coordination = docker(['volume', 'inspect', 'sabalanerp_recovery_coordination', '--format', '{{.Mountpoint}}']);
  requireProof(path.isAbsolute(coordination) && realpathSync(coordination) === coordination);
  try { lstatSync(path.join(coordination, 'deployment-maintenance.json')); requireProof(false); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function verifyAdmission(postgres, manifest, sha256) {
  const fields = [manifest.deploymentId, manifest.releaseId, manifest.bookId, manifest.counterAccountId];
  requireProof(fields.every(value => id.test(value ?? '')) && /^[a-f0-9]{40}$/.test(manifest.buildCommit ?? '')
    && [sha256, manifest.sourcePackageHash, manifest.accountingApprovalHash, manifest.checkpointHash].every(value => hex.test(value ?? '')));
  // Only format-validated identifiers and SHA-256 values are admitted into this read-only query.
  const sql = `BEGIN READ ONLY;
    SELECT count(*) FROM public.sepidar_customer_opening_manifests manifest
    JOIN public.deployment_operations operation ON operation.id = manifest.deployment_id
    WHERE manifest.manifest_sha256 = '${sha256}' AND manifest.deployment_id = '${manifest.deploymentId}'
      AND manifest.release_id = '${manifest.releaseId}' AND operation."releaseId" = manifest.release_id
      AND operation."targetCommit" = '${manifest.buildCommit}' AND operation.phase = 'COMPLETED'
      AND operation."activeKey" IS NULL AND operation."completedAt" IS NOT NULL
      AND manifest.book_id = '${manifest.bookId}' AND manifest.counter_account_id = '${manifest.counterAccountId}'
      AND manifest.source_package_hash = '${manifest.sourcePackageHash}' AND manifest.accounting_approval_hash = '${manifest.accountingApprovalHash}'
      AND manifest.checkpoint_hash = '${manifest.checkpointHash}' AND operation."checkpointJson"->>'checksum' = manifest.checkpoint_hash
      AND (SELECT count(*) FROM public.sepidar_customer_opening_admissions WHERE manifest_sha256 = manifest.manifest_sha256) = 57
      AND manifest.expires_at > clock_timestamp()
      AND NOT EXISTS (SELECT FROM public.deployment_operations WHERE "activeKey" IS NOT NULL);
    ROLLBACK;`;
  requireProof(docker(['exec', '-i', postgres.Id, 'sh', '-c',
    'exec psql -XAtq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'], sql) === '1');
}

try {
  const [root, evidenceDirectory, qualificationSha256, receiptDirectory, action] = process.argv.slice(2);
  requireProof(process.getuid?.() === 0 && process.argv.length === 7 && ['preview', 'apply'].includes(action)
    && hex.test(qualificationSha256 ?? '') && evidenceDirectory !== receiptDirectory
    && ![evidenceDirectory, receiptDirectory].some(directory => /[,\r\n]/.test(directory ?? '')));
  assertFirstRoleHostLock(root);
  const evidence = privateDirectoryReader(evidenceDirectory);
  privateDirectoryReader(receiptDirectory);
  const { qualification, accountingAuthority } = readSepidarOpeningEvidence(evidence, {
    approvalKeySha256: 'none', qualificationSha256, accounting57: true,
  });
  const { manifestText, manifestSha256 } = JSON.parse(evidence('accounting-admission.json', 2 * 1024 * 1024));
  requireProof(typeof manifestText === 'string' && hash(manifestText) === manifestSha256);
  const manifest = JSON.parse(manifestText);
  requireProof(manifest.authority?.authority === accountingAuthority.authority && manifest.qualificationHash === qualificationSha256
    && manifest.buildCommit === qualification.buildCommit && manifest.candidateImage === qualification.candidateImage);
  noMaintenance();
  const backend = runningService('backend');
  const postgres = runningService('postgres');
  const networks = Object.keys(backend.NetworkSettings.Networks);
  requireProof(networks.length === 1 && id.test(networks[0]) && Object.hasOwn(postgres.NetworkSettings.Networks, networks[0]));
  const [network] = JSON.parse(docker(['network', 'inspect', networks[0]]));
  requireProof(network.Name === 'sabalanerp_app_network' && network.Driver === 'bridge'
    && network.Labels?.['com.docker.compose.project'] === 'sabalanerp'
    && network.Labels?.['com.docker.compose.network'] === 'app_network'
    && backend.NetworkSettings.Networks[network.Name]?.NetworkID === network.Id
    && postgres.NetworkSettings.Networks[network.Name]?.NetworkID === network.Id
    && backend.Image === qualification.candidateImage
    && environment(backend, 'APP_COMMIT') === manifest.buildCommit && environment(backend, 'DEPLOYMENT_RELEASE_ID') === manifest.releaseId);
  const databaseUrl = environment(backend, 'DATABASE_URL');
  const db = new URL(databaseUrl);
  requireProof(!/[\r\n]/.test(databaseUrl) && db.username === 'sabalan_application_runtime'
    && db.host === 'postgres:5432' && db.pathname === '/' + environment(postgres, 'POSTGRES_DB'));
  verifyAdmission(postgres, manifest, manifestSha256);
  const auth = JSON.stringify({ format: 'sabalan-sepidar-57-native-posting-authority/v1', releaseId: manifest.releaseId,
    deploymentId: manifest.deploymentId, buildCommit: manifest.buildCommit, manifestSha256, execution: 'native-protected-host' });
  const temporary = mkdtempSync('/run/sabalan-post-sepidar-');
  const envFile = path.join(temporary, 'database.env');
  const worker = 'sabalan-sepidar-57-' + randomUUID();
  try {
    writeFileSync(envFile, 'DATABASE_URL=' + databaseUrl + '\n', { flag: 'wx', mode: 0o400 });
    const receipt = '/sepidar-post-receipts/' + manifest.releaseId + '-' + Date.now() + '.jsonl';
    assertFirstRoleHostLock(root);
    noMaintenance();
    const result = docker(['run', '--rm', '--name', worker, '-i', '--pull', 'never', '--network', network.Id, '--user', '0:0', '--read-only',
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--tmpfs', '/tmp:rw,nosuid,nodev,size=32m',
      '--label', 'io.sabalan.sepidar-opening-release=' + manifest.releaseId, '--env-file', envFile,
      '--env', 'NODE_ENV=production', '--env', 'BACKEND_RUNTIME_ROLE=control', '--env', 'DEPLOYMENT_RELEASE_ID=' + manifest.releaseId,
      '--mount', 'type=bind,src=' + evidenceDirectory + ',dst=/sepidar-post-evidence,readonly',
      '--mount', 'type=bind,src=' + receiptDirectory + ',dst=/sepidar-post-receipts', backend.Image,
      'node', '/app/operations/deploy/scripts/post-sepidar-customer-opening-native.mjs', '--evidence', '/sepidar-post-evidence',
      '--qualification-sha256', qualificationSha256, ...(action === 'apply' ? ['--apply', '--receipt', receipt] : [])], auth, 900_000);
    process.stdout.write(JSON.stringify(JSON.parse(result)) + '\n');
  } finally {
    try {
      if (docker(['ps', '-aq', '--filter', 'name=^/' + worker + '$'])) {
        docker(['rm', '-f', worker], undefined, 60_000);
      }
      requireProof(!docker(['ps', '-aq', '--filter', 'name=^/' + worker + '$']));
    } finally {
      try { unlinkSync(envFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      rmdirSync(temporary);
    }
  }
} catch {
  process.stderr.write('SEPIDAR_57_NATIVE_HOST_PROOF_REFUSED\n');
  process.exitCode = 1;
}
