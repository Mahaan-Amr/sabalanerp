import { deploymentMaintenanceActive } from './deploymentMaintenance';
import { loadOnlineRuntimeScope } from './onlineRuntimeScope';
import { getRecoveryRuntimeState, RECOVERY_COORDINATION_DIR } from './recoveryRuntime';
import { applicationRuntimeDatabaseUrl } from './runtimeNativeAuthority';
import { privateRuntimePurpose } from './runtimeStartup';

/** No environment flag alone grants serving or job ownership. The native
 * validator proves the guardian, tagged database, shared interlock and
 * (for jobs only) exclusive inherited FD12 on the named worker inode. */
export function assertPrivateRuntimeOwner(purpose: 'http' | 'jobs') {
  const grant = loadOnlineRuntimeScope();
  if (!grant || privateRuntimePurpose(process.env.NODE_ENV, grant.scope) !== purpose
    || grant.scope.role !== process.env.BACKEND_RUNTIME_ROLE
    || grant.scope.coordinationDirectory !== RECOVERY_COORDINATION_DIR
    || !/^qa_application_(?:native|restored)_[a-f0-9]{32}$/.test(grant.scope.database.name)
    || !applicationRuntimeDatabaseUrl() || getRecoveryRuntimeState().mode !== 'NORMAL'
    || deploymentMaintenanceActive(RECOVERY_COORDINATION_DIR)) {
    throw new Error('PRIVATE_RUNTIME_OWNER_UNPROVEN');
  }
  return grant;
}
