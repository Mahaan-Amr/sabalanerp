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
  startWorkers: () => void | Promise<void>;
  listen: () => void;
}) {
  if (role === 'erp-api') {
    if (!operations.assertApiOwnership) throw Error('ERP_API_OWNERSHIP_REQUIRED');
    operations.assertApiOwnership();
    await operations.verifyCutover();
    if (operations.isShuttingDown?.()) return;
    operations.assertApiOwnership();
    operations.listen();
    return;
  }
  if (role !== 'standalone') throw Error('BACKEND_RUNTIME_ROLE_INVALID');
  operations.assertControlOwnership();
  await operations.initializeRecovery();
  if (operations.isShuttingDown?.()) return;
  await operations.verifyCutover();
  if (operations.isShuttingDown?.()) return;
  await operations.startWorkers();
  if (operations.isShuttingDown?.()) return;
  operations.listen();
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
