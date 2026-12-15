import type { createPrivateHttpApplication } from './application';
import type { startPrivateApplicationWorkers } from './services/applicationWorkers';
import { runtimeHttpRequests } from './services/httpRequestLifecycle';
import { KernelWriteAdmission } from './services/kernelWriteAdmission';
import type { RealtimeNotificationPublisher } from './services/notificationService';
import { OnlineCaptureAdmission } from './services/onlineCaptureAdmission';
import { assertPrivateRuntimeOwner } from './services/privateRuntimeOwner';
import { RuntimeBoundaryJournal, runtimeNativePostgresApplicationName } from './services/runtimeBoundaryJournal';
import { startScopedRuntime } from './services/runtimeStartup';
import { RuntimeTaskAdmission } from './services/runtimeTaskAdmission';
import { RuntimeWorkBoundary } from './services/runtimeWorkBoundary';

/** One invocation per isolated native process. The qualifier owns database
 * teardown and guardian completion after drain. No public launch command. */
export async function startPrivateRuntime(options: {
  purpose: 'http' | 'jobs';
  generation: number;
  verifyCutover: () => Promise<void>;
  publish: RealtimeNotificationPublisher;
}) {
  const { purpose, generation } = options;
  const grant = assertPrivateRuntimeOwner(purpose);
  const { scope } = grant;
  const assertOwner = () => {
    if (assertPrivateRuntimeOwner(purpose) !== grant) throw Error('PRIVATE_RUNTIME_GRANT_CHANGED');
  };
  const { device, inode, ownerUid } = scope.gate;
  const gate = { device, inode, ownerUid };
  const journal = new RuntimeBoundaryJournal(scope.boundaryDirectory, {
    runtimeId: scope.runtimeId, image: scope.image, registrySha256: scope.manifestSha256,
    generation, gate, postgresApplicationName: runtimeNativePostgresApplicationName(scope.runtimeId),
  }, { scopeSha256: grant.sha256, claimSha256: process.env.BACKEND_NATIVE_CLAIM_SHA256! });
  const capture = new OnlineCaptureAdmission(grant);
  const tasks = new RuntimeTaskAdmission(new KernelWriteAdmission(scope.gate.file, gate, assertOwner),
    journal, assertOwner, () => capture.isOpen());
  await journal.initialize();
  const boundary = new RuntimeWorkBoundary(tasks, runtimeHttpRequests,
    () => assertPrivateRuntimeOwner('jobs'), () => assertPrivateRuntimeOwner('http'), assertOwner);
  let api: ReturnType<typeof createPrivateHttpApplication> | undefined;
  let workers: Awaited<ReturnType<typeof startPrivateApplicationWorkers>> | undefined;
  let draining = false;
  await startScopedRuntime(purpose, {
    assertOwnership: assertOwner,
    verifyCutover: () => boundary.context.run(options.verifyCutover),
    startWorkers: async () => {
      const { startPrivateApplicationWorkers } = await import('./services/applicationWorkers');
      workers = await startPrivateApplicationWorkers(boundary, options.publish);
    },
    listen: async () => {
      const { createPrivateHttpApplication } = await import('./application');
      api = createPrivateHttpApplication(boundary, () => draining);
      const { server } = api;
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
      });
    },
  });
  // BackgroundJobGroup unrefs every tick. Keep the jobs process alive until
  // its owner explicitly drains the group, even when the pool is idle.
  const keepAlive = workers ? setInterval(() => {}, 60_000) : undefined;
  let completion: Promise<void> | undefined;
  return Object.freeze({
    address: api?.server.address(),
    drain: () => completion ??= (async () => {
      draining = true;
      const deadline = performance.now() + 240_000;
      const remaining = () => Math.max(0, deadline - performance.now());
      api?.closeExternalAdmission();
      workers?.stopNewTicks();
      await Promise.all([workers?.stopAndDrain(remaining()), boundary.stopAndDrain(remaining())]);
      if (api) {
        await api.realtimeDelivery.stop(remaining());
        const { io } = api;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(Error('PRIVATE_RUNTIME_CLOSE_TIMEOUT')), remaining());
          io.close(error => { clearTimeout(timer); if (error) reject(error); else resolve(); });
        });
      }
      assertOwner();
      if ((await journal.inspect()).phase !== 'QUIESCENT') throw Error('PRIVATE_RUNTIME_WORK_ACTIVE');
      if (keepAlive) clearInterval(keepAlive);
    })(),
  });
}
