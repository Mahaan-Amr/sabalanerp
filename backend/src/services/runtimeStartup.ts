export type BackendRuntimeRole = 'standalone' | 'erp-api';

export function resolveRuntimeRole(value: string | undefined): BackendRuntimeRole {
  if (value === 'erp-api') return value;
  if (value === undefined || value === '' || value === 'standalone') return 'standalone';
  throw new Error('BACKEND_RUNTIME_ROLE_INVALID');
}

export async function startRuntime(role: BackendRuntimeRole, operations: {
  isShuttingDown?: () => boolean;
  assertApiOwnership?: () => void;
  assertControlOwnership: () => void;
  initializeRecovery: () => Promise<void>;
  verifyCutover: () => Promise<void>;
  startWorkers: () => void | Promise<void | { stopNewTicks: () => void }>;
  listen: () => void | Promise<void>;
}) {
  if (role === 'erp-api') {
    if (!operations.assertApiOwnership) throw Error('ERP_API_OWNERSHIP_REQUIRED');
    operations.assertApiOwnership();
    await operations.verifyCutover();
    if (operations.isShuttingDown?.()) return;
    operations.assertApiOwnership();
    return operations.listen();
  }
  if (role !== 'standalone') throw Error('BACKEND_RUNTIME_ROLE_INVALID');
  operations.assertControlOwnership();
  await operations.initializeRecovery();
  if (operations.isShuttingDown?.()) return;
  await operations.verifyCutover();
  if (operations.isShuttingDown?.()) return;
  const workers = await operations.startWorkers();
  if (operations.isShuttingDown?.()) {
    workers?.stopNewTicks();
    return;
  }
  return operations.listen();
}

/** Separate from the normal entry point. The native caller owns admission
 * and recovery bootstrap remains exclusive to protected maintenance. */
export async function startScopedRuntime(purpose: 'http' | 'jobs', operations: {
  assertOwnership: () => void;
  verifyCutover: () => Promise<void>;
  startWorkers: () => Promise<void>;
  listen: () => Promise<void>;
}) {
  operations.assertOwnership();
  await operations.verifyCutover();
  operations.assertOwnership();
  if (purpose === 'http') return operations.listen();
  if (purpose === 'jobs') return operations.startWorkers();
  throw new Error('SCOPED_RUNTIME_PURPOSE_INVALID');
}

/** Classification only. The caller must independently verify the native grant and locks. */
export function privateRuntimePurpose(environment: string | undefined, scope?: {
  format: string; role: string; purpose: string; worker: object | null;
}): 'http' | 'jobs' {
  if (environment === 'test' && scope?.format === 'sabalan-online-runtime-scope/v2') {
    if (scope.purpose === 'http' && scope.role === 'serving' && scope.worker === null) return 'http';
    if (scope.purpose === 'jobs' && scope.role === 'control' && scope.worker) return 'jobs';
  }
  throw new Error('PRIVATE_RUNTIME_SCOPE_REQUIRED');
}

/** Admission must already be closed. Startup can still be using the pool or
 * returning its worker handle. Never continue teardown after a failed stage. */
export async function drainRuntime(startup: Promise<void>, operations: {
  drainProducers: (timeoutMs: number) => Promise<void>;
  stopRealtime: (timeoutMs: number) => Promise<void>;
  closeSockets: () => Promise<void>;
  disconnect: () => Promise<void>;
}, timeoutMs: number) {
  const deadline = performance.now() + timeoutMs;
  const wait = async (stage: (remaining: number) => Promise<void>, code: string) => {
    const remaining = deadline - performance.now();
    if (!Number.isFinite(remaining) || remaining <= 0) throw new Error(code);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([stage(remaining), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(code)), remaining);
      })]);
    } finally { if (timer) clearTimeout(timer); }
  };
  await wait(() => startup, 'RUNTIME_STARTUP_DRAIN_TIMEOUT');
  await wait(operations.drainProducers, 'RUNTIME_PRODUCER_DRAIN_TIMEOUT');
  await wait(operations.stopRealtime, 'REALTIME_DRAIN_TIMEOUT');
  await wait(operations.closeSockets, 'RUNTIME_SOCKET_DRAIN_TIMEOUT');
  await wait(operations.disconnect, 'RUNTIME_DISCONNECT_TIMEOUT');
}
