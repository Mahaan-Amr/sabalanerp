import 'dotenv/config';
import type { Prisma, PrismaClient } from '@prisma/client';
import { startOrdinaryApplicationWorkers } from './services/applicationWorkers';
import { readFile } from 'fs/promises';
import { once } from 'node:events';
import { createApplication } from './application';
import { assertErpApiOwnership } from './services/erpApiAdmission';
import { drainRuntime, resolveRuntimeRole, startRuntime } from './services/runtimeStartup';
import { assertRuntimeControlAdmission, assertRuntimeControlOwnership } from './services/runtimeControlOwnership';
import { runtimeHttpRequests } from './services/httpRequestLifecycle';
import { disconnectDatabase, prisma } from './lib/prisma';
import { getRecoveryRuntimeState, initializeRecoveryRuntime, waitForActiveWrites, waitForRecoveryOperationDrain } from './services/recoveryRuntime';
import { initializeSystemRecovery } from './services/systemRecoveryLifecycle';
import { verifyHrRedesignCutover } from './services/hrRedesignCutover';
import { startRuntimeCapacityObservation } from './services/runtimeCapacityObservation';

import { accountingMeasurementCommit } from './middleware/accountingRequestObserver';

const logStartup = (phase: 'starting' | 'listening' | 'blocked') => {
  console.info(JSON.stringify({
    kind: 'backend_startup', phase, at: new Date().toISOString(),
    commit: accountingMeasurementCommit(process.env.APP_COMMIT), pid: process.pid,
  }));
};
logStartup('starting');

const runtimeRole = resolveRuntimeRole(process.env.BACKEND_RUNTIME_ROLE);
if (runtimeRole === 'standalone') {
  assertRuntimeControlAdmission();
  initializeRecoveryRuntime();
}
let isShuttingDown = false;
const { closeExternalAdmission, server, io, realtimeDelivery, hrRedesignCutoverStartup } = createApplication({
  runtimeRole, isShuttingDown: () => isShuttingDown,
});
const PORT = process.env.PORT || 5000;

let applicationWorkers: Awaited<ReturnType<typeof startOrdinaryApplicationWorkers>> | undefined;
// Process observations only. The wrapper still owns the terminal SQL and
// descendant closure evidence and retains FD9 beyond this process's drain.
function logWorkerState(phase: 'listening' | 'drained') {
  if (process.env.NODE_ENV !== 'production') return;
  const controlLock = runtimeRole === 'standalone' ? assertRuntimeControlOwnership() : null;
  const workerClaim = runtimeRole === 'standalone' ? process.env.BACKEND_NATIVE_CLAIM_SHA256 : process.env.ERP_API_WORKER_SHA256;
  console.info(JSON.stringify({
    kind: 'backend_worker_state', phase, at: new Date().toISOString(),
    commit: accountingMeasurementCommit(process.env.APP_COMMIT), pid: process.pid,
    runtimeRole, controlLock, schedulerStarted: !!applicationWorkers,
    workerClaimSha256: workerClaim && /^[a-f0-9]{64}$/.test(workerClaim) ? workerClaim : null,
  }));
}
let stopCapacityObservation: ReturnType<typeof startRuntimeCapacityObservation> | undefined;

// Start only after interrupted recovery has been finalized or safely rolled back.
const startup = startRuntime(runtimeRole, {
  isShuttingDown: () => isShuttingDown,
  assertApiOwnership: assertErpApiOwnership,
  assertControlOwnership: assertRuntimeControlAdmission,
  initializeRecovery: () => initializeSystemRecovery(prisma),
  verifyCutover: async () => {
    if (hrRedesignCutoverStartup.enabled) {
      const acceptanceAttestation = JSON.parse(await readFile(hrRedesignCutoverStartup.acceptancePath!, "utf8")) as unknown;
      await verifyHrRedesignCutover(prisma, {
        acceptanceAttestation,
        sourceRevision: hrRedesignCutoverStartup.sourceRevision!,
      });
    }
  },
  startWorkers: async () => {
    if (getRecoveryRuntimeState().mode === 'NORMAL') {
      applicationWorkers = await startOrdinaryApplicationWorkers(prisma,
        (userId, notification) => realtimeDelivery.notify(userId, notification.id));
      return applicationWorkers;
    }
  },
  listen: async () => {
    const bound = once(server, 'listening');
    server.listen(PORT);
    await bound;
    if (isShuttingDown) return;
    if (process.env.RUNTIME_CAPACITY_OBSERVATION === '1') {
      const observedPrisma = prisma as PrismaClient & { $metrics?: { json(): Promise<Prisma.Metrics> } };
      stopCapacityObservation = startRuntimeCapacityObservation({
        commit: accountingMeasurementCommit(process.env.APP_COMMIT),
        poolMetrics: async () => getRecoveryRuntimeState().mode === 'NORMAL' ? observedPrisma.$metrics?.json() : undefined,
      });
    }
    logWorkerState('listening');
    logStartup('listening');
    console.log(`? Server running on port ${PORT}`);
    console.log(`? Health check: http://localhost:${PORT}/api/health`);
  },
});
void startup.catch((error) => {
  closeExternalAdmission();
  applicationWorkers?.stopNewTicks();
  logStartup('blocked');
  console.error("Backend startup blocked:", error);
  process.exitCode = 1;
});


const shutdown = async (signal: NodeJS.Signals) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  closeExternalAdmission();
  applicationWorkers?.stopNewTicks();
  stopCapacityObservation?.();
  console.log(`Received ${signal}; draining connections before shutdown.`);

  try {
    await drainRuntime(startup, {
      drainProducers: async timeoutMs => {
        await Promise.all([
          applicationWorkers?.stopAndDrain(timeoutMs),
          waitForRecoveryOperationDrain(timeoutMs),
          waitForActiveWrites(timeoutMs),
          runtimeHttpRequests.waitForDrain(timeoutMs),
        ]);
      },
      stopRealtime: timeoutMs => realtimeDelivery.stop(timeoutMs),
      closeSockets: async () => {
        if (!server.listening) return;
        await new Promise<void>((resolve, reject) => {
          io.close(error => error ? reject(error) : resolve());
        });
      },
      disconnect: disconnectDatabase,
    }, 240_000);
    logWorkerState('drained');
    process.exit(0);
  } catch (error) {
    console.error("Graceful shutdown failed:", error);
    // Keep the process and pool alive for unfinished work. Readiness stays false;
    // the deployment must fail closed rather than claim that this runtime drained.
    process.exitCode = 1;
  }
};

// A repeated signal must not restore the default exit while work is draining.
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

export { io };
