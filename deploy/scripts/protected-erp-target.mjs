import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readPinnedContent } from './prebuilt-release-plan.mjs';

export const productionErpTarget = Object.freeze({ composeFile: 'docker-compose.prod.yml', qaPlanSha256: null });
const qaComposeFile = 'docker-compose.rehearsal.yml';
const qaSelector = fileURLToPath(new URL('./qa-rehearsal-target.mjs', import.meta.url));

export async function assertProtectedErpRemoteMount(remoteRoot,backupHost,qa) {
  assert.match(backupHost,/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/);
  if (qa) {
    const {assertQaRemoteMountAtRuntime} = await import('./qa-remote-mount-guard.mjs');
    assertQaRemoteMountAtRuntime(remoteRoot,backupHost);
    return;
  }
  const observed = execFileSync('findmnt',['--noheadings','--output','SOURCE,FSTYPE','--target',remoteRoot],{
    encoding:'utf8',timeout:45000,stdio:['ignore','pipe','pipe'],
    env:{PATH:'/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',LC_ALL:'C'},
  }).trim().split(/\s+/);
  assert.deepEqual(observed,['sabalan-backup@'+backupHost+':/checkpoints','fuse.sshfs'],'ERP_ROUTING_REMOTE_MOUNT_CHANGED');
}

export function verifyProtectedErpTarget(repository, envFile, environment = process.env) {
  const planFile = environment.DEPLOYMENT_QA_REHEARSAL_PLAN_FILE;
  const qaPlanSha256 = environment.DEPLOYMENT_QA_REHEARSAL_PLAN_SHA256;
  if (planFile || qaPlanSha256) {
    assert.match(planFile ?? '', /^\/srv\/sabalanerp-qa\/[a-zA-Z0-9._/-]+$/, 'PROTECTED_ERP_QA_PLAN_REQUIRED');
    assert.equal(path.posix.normalize(planFile), planFile, 'PROTECTED_ERP_QA_PLAN_REQUIRED');
    assert.match(qaPlanSha256 ?? '', /^[a-f0-9]{64}$/, 'PROTECTED_ERP_QA_PLAN_REQUIRED');
    let selected;
    try {
      selected = execFileSync(process.execPath, [qaSelector, planFile, qaPlanSha256, repository, envFile], {
        cwd: repository, env: environment, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      throw new Error('PROTECTED_ERP_QA_SELECTOR_REFUSED');
    }
    assert.equal(selected, qaComposeFile, 'PROTECTED_ERP_QA_SELECTOR_REFUSED');
    return { composeFile: qaComposeFile, qaPlanSha256 };
  }

  const raw = readPinnedContent(envFile, undefined, { maximum: 1024 ** 2 }).toString();
  for (const [name, production] of [
    ['DEPLOYMENT_BACKUP_TARGET', 'production'],
    ['DEPLOYMENT_BACKUP_USER', 'sabalan-backup'],
    ['DEPLOYMENT_BACKUP_OPERATIONS_USER', 'sabalan-backup-ops'],
  ]) {
    const settings = raw.split(/\r?\n/).filter(line => line.startsWith(name + '='));
    const allowed = [name + '=' + production];
    if (name === 'DEPLOYMENT_BACKUP_TARGET') allowed.push(name + '=');
    assert.ok(settings.length === 0 || (settings.length === 1 && allowed.includes(settings[0])),
      'PROTECTED_ERP_TARGET_MIXED');
    assert.ok(!environment[name] || environment[name] === production, 'PROTECTED_ERP_TARGET_MIXED');
  }
  const qaNamespace = fs.statSync('/run/netns/sabalanerp-qa', { throwIfNoEntry: false });
  if (qaNamespace) {
    assert.notEqual(fs.readlinkSync('/proc/self/ns/net'), 'net:[' + qaNamespace.ino + ']', 'PROTECTED_ERP_QA_PLAN_REQUIRED');
  }
  return productionErpTarget;
}

// These runtime values can legitimately differ from the original QA file
// after the image selector and protected controller have bound local images.
export function protectedQaSelectorEnvironment(environment) {
  const selected = { ...environment };
  // The selector renders the pinned baseline. The parent keeps the new
  // Maintenance release ID for the session, checkpoint and replacement fleet.
  for (const name of [
    'APP_COMMIT', 'DEPLOYMENT_RELEASE_ID', 'DEPLOYMENT_TARGET_COMMIT', 'DEPLOYMENT_TARGET_BACKEND_IMAGE', 'DEPLOYMENT_BACKEND_IMAGE',
    'DEPLOYMENT_FRONTEND_IMAGE', 'DEPLOYMENT_INQUIRY_IMAGE', 'DEPLOYMENT_NGINX_IMAGE', 'DEPLOYMENT_POSTGRES_IMAGE',
    'DEPLOYMENT_CLAMAV_IMAGE', 'DEPLOYMENT_BROWSER_BUILD_ID', 'PERFORMANCE_SOURCE_COMMIT', 'PERFORMANCE_SOURCE_HASH',
    'PERFORMANCE_RELEASE_COMMIT', 'PERFORMANCE_RELEASE_SOURCE_HASH', 'PERFORMANCE_RELEASE_BACKEND_IMAGE',
    'PERFORMANCE_RELEASE_FRONTEND_IMAGE', 'PERFORMANCE_RELEASE_INQUIRY_IMAGE', 'DEPLOYMENT_APPLICATION_TOPOLOGY',
  ]) delete selected[name];
  return selected;
}
