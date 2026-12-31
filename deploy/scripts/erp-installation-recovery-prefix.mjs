import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { digest } from './biometric-registry-state.mjs';
import { assertProtectedLock } from './erp-protected-routing-owner.mjs';
import { readPinnedContent } from './prebuilt-release-plan.mjs';

const failure = () => new Error('ERP_INSTALLATION_RECOVERY_PREFIX_HOLD');
const sha = value => createHash('sha256').update(value).digest('hex');
const steps = [0, 1, 'created-0', 2, 3, 'created-1'];
function check(ok) { if (!ok) throw failure(); }

function filePin(file) {
  const st = fs.lstatSync(file, { bigint: true });
  check(st.isFile() && st.uid === 0n && st.nlink === 1n && (st.mode & 0o7777n) === 0o400n);
  return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs];
}

// Bind once inside inspectPartialReplacement. The host verifies the signed
// gate and the live census (or the original facts pinned by legacyHistory).
// Keep the record identities across both observations and every recheck.
export function bindInstallationRecoveryPrefix({ settings, session }) {
  const { deploymentId, phase, targetCommit, releaseId } = session;
  const { reports } = settings;
  const pid = process.pid;
  const stem = 'reader-stage-' + deploymentId + '-';
  const names = steps.map(step => stem + step + '.json');
  let first, failed = false;

  function directory() {
    check(process.pid === pid && process.platform === 'linux' && process.geteuid() === 0 &&
      phase === 'MUTATION_STARTED' && session.phase === phase && session.deploymentId === deploymentId &&
      session.releaseId === releaseId && session.targetCommit === targetCommit &&
      targetCommit === '98bb6b81524df5e8c6669f4b38100873f394fe51' &&
      /^deploy-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{16}-release$/.test(deploymentId));
    assertProtectedLock('/opt/sabalanerp');
    settings.check();
    check(settings.reports === reports && path.isAbsolute(reports) && fs.realpathSync(reports) === reports);
    const st = fs.lstatSync(reports, { bigint: true });
    check(st.isDirectory() && st.uid === 0n && !(st.mode & 0o022n));
    return [st.dev, st.ino];
  }

  return function observePrefix({ decision, inventory, facts }) {
    try {
      check(!failed);
      const root = directory();
      const p = decision.proof;
      const { operationId, inventorySha256, binding } = p;
      const { workerReference } = binding;
      check(decision.format === 'sabalan-biometric-independent/v1' && decision.kind === 'installation-gate' &&
        decision.approved === true && digest(decision.requestSha256) && digest(operationId) &&
        digest(workerReference) && p.target === 'production' && binding.command === 'installation-stage' &&
        binding.phase === phase && binding.deploymentId === deploymentId && binding.releaseId === releaseId &&
        binding.targetCommit === targetCommit && binding.maintenanceSha256 === session.maintenanceImages.planSha256 &&
        inventory.deploymentId === deploymentId && inventory.releaseId === releaseId &&
        inventory.targetCommit === targetCommit && inventory.maintenanceSha256 === binding.maintenanceSha256 &&
        inventorySha256 === sha(JSON.stringify(inventory)) && p.readerRecovery.inventorySha256 === inventorySha256 &&
        inventory.previousBackend === session.rollbackReleaseSet.backend &&
        inventory.candidateBackend === session.controlImage && inventory.previousBackend !== inventory.candidateBackend &&
        inventory.carriers.length === 2);
      const [worker, api] = inventory.carriers;
      check(worker.service === 'backend' && worker.image === inventory.previousBackend &&
        /^backend-api-[a-f0-9]{48}$/.test(api.service) && digest(worker.id) && digest(api.id) && worker.id !== api.id);
      const order = [api, worker];
      const ids = new Set([worker.id, api.id]);
      const rows = new Map();
      for (const fact of facts) {
        const [service, id, created, finished] = fact;
        const old = order.find(item => item.service === service);
        check(old && fact.length === 4 && !rows.has(service) && digest(id) &&
          (created === true ? !ids.has(id) && finished === '0001-01-01T00:00:00Z' :
            created === false && old.id === id && typeof finished === 'string' && Number.isFinite(Date.parse(finished))));
        ids.add(id);
        rows.set(service, { id, created });
      }

      function snapshot() {
        const files = fs.readdirSync(reports).filter(file => file.startsWith(stem)).sort();
        const count = files.length;
        check(count >= 2 && count <= names.length && same(files, names.slice(0, count).sort()));
        const pins = [];
        const createdIds = [];
        let vacant = null;
        for (const [index, old] of order.entries()) {
          const row = rows.get(old.service);
          const n = Math.min(3, Math.max(0, count - index * 3));
          // A removal intent does not prove a removal. A created row
          // without the matching durable response ID is never adopted.
          if (n === 3) {
            check(row?.created === true);
            createdIds.push(Object.freeze([old.service, row.id]));
          } else if (n === 2) {
            check(!row);
            vacant = old.service;
          } else check(row?.created === false && row.id === old.id);
          for (let offset = 0; offset < n; offset++) {
            const position = index * 3 + offset;
            const file = path.join(reports, names[position]);
            // The producer stores operationId, not the signed envelope hash.
            const raw = Buffer.from(JSON.stringify({ deploymentId, inventory: inventorySha256,
              workerReference, decision: operationId, step: steps[position], service: old.service,
              id: offset === 2 ? row.id : old.id }) + '\n');
            const pin = filePin(file);
            check(readPinnedContent(file, sha(raw), { privatePlan: true, maximum: 4096 }).equals(raw) &&
              same(pin, filePin(file)));
            pins.push(pin);
          }
        }
        check(same(directory(), root) &&
          same(fs.readdirSync(reports).filter(file => file.startsWith(stem)).sort(), files));
        return { root, pins, operationId, workerReference, inventorySha256, request: decision.requestSha256,
          factsHash: sha(JSON.stringify(facts)), createdIds, vacant };
      }
      const current = snapshot();
      check(same(current, snapshot()) && (!first || same(first, current)));
      first = current;
      return Object.freeze({ createdIds: Object.freeze(current.createdIds), vacant: current.vacant,
        prefix: current.createdIds.length * 2 + Number(current.vacant !== null) });
    } catch {
      failed = true;
      throw failure();
    }
  };
}
