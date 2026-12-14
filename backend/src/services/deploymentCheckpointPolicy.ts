import { canRetireOnlineDirectory, hasHealthyOnlineDirectory, type OnlineDirectoryEvidence } from './onlineCheckpointDirectory';

export type LocalCheckpointArtifact = {
  id: string;
  createdAt: Date;
  size: number;
  remoteVerified: boolean;
  active: boolean;
  incidentOpen: boolean;
};

export const planLocalCheckpointCleanup = (input: {
  artifacts: LocalCheckpointArtifact[];
  bytesNeeded: number;
  minimumSuccessfulLocal: number;
}) => {
  const verifiedSuccessful = input.artifacts
    .filter((artifact) => artifact.remoteVerified && !artifact.active && !artifact.incidentOpen)
    .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  const retained = new Set(verifiedSuccessful.slice(0, input.minimumSuccessfulLocal).map((artifact) => artifact.id));
  const eligible = verifiedSuccessful
    .filter((artifact) => !retained.has(artifact.id))
    .sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime());

  const deleteIds: string[] = [];
  let reclaimedBytes = 0;
  for (const artifact of eligible) {
    if (reclaimedBytes >= input.bytesNeeded) break;
    deleteIds.push(artifact.id);
    reclaimedBytes += artifact.size;
  }
  return {
    deleteIds,
    reclaimedBytes,
    sufficient: reclaimedBytes >= input.bytesNeeded,
  };
};

export const PROTECTED_DATABASE_ROLE_COMPONENT = 'database/protected-role-acls.json';
export const PROTECTED_DORMANT_ACL_COMPONENT = 'recovery-coordination/deployment-protected-dormant-acl.json';
export const PROTECTED_CATALOG_COMPONENT = 'recovery-coordination/deployment-protected-catalog-source.json';
export const PROTECTED_CATALOG_RETENTION_PROTOCOL = 'sabalan-protected-catalog-retention/v1';
type CheckpointManifestEvidence = { packageType?: string; formatVersion?: number; applicationTopology?: string;
  inquiryRetirementArchive?: { archiveSha256: string; plaintextSqliteSha256: string };
  components?: Array<{ path: string; sha256: string; size: number }> };

function protectedCheckpointComponent(manifest: CheckpointManifestEvidence | undefined, paths: string[], code: string) {
  const matches = manifest?.components?.filter(component => paths.includes(component.path)) ?? [];
  if (!matches.length) return undefined;
  const [component] = matches;
  if (matches.length !== 1 || manifest?.packageType !== 'COMPLETE' || !/^[a-f0-9]{64}$/.test(component.sha256)
    || !Number.isSafeInteger(component.size) || component.size < 1) {
    throw new Error(code);
  }
  return component;
}

export function protectedCheckpointComponents(manifest: CheckpointManifestEvidence | undefined) {
  const roles = protectedCheckpointComponent(manifest, [PROTECTED_DATABASE_ROLE_COMPONENT, PROTECTED_DORMANT_ACL_COMPONENT],
    'DEPLOYMENT_DRILL_ROLE_COMPONENT_UNPROVEN');
  const catalog = protectedCheckpointComponent(manifest, [PROTECTED_CATALOG_COMPONENT], 'DEPLOYMENT_DRILL_CATALOG_COMPONENT_UNPROVEN');
  if ((catalog && !roles) || (!catalog && roles?.path === PROTECTED_DORMANT_ACL_COMPONENT)) {
    throw new Error('DEPLOYMENT_DRILL_CATALOG_COMPONENT_UNPROVEN');
  }
  return { roles, catalog };
}

export type IndependentCheckpointDrill = {
  format: 'sabalan-independent-checkpoint-drill/v1'; status: 'HEALTHY'; phase: 'COMPLETE';
  operationId: string; checkpointId: string; releaseId: string; checksum: string; size: number;
  packageType: 'COMPLETE'; sourceMachineUuidSha256: string; recoveryMachineUuidSha256: string;
  sourceKernelBootIdSha256: string; recoveryKernelBootIdSha256: string;
  startedAt: string; completedAt: string; stagedPostgresRestore: true; stagedSqliteIntegrity?: true;
  retiredInquiryExcluded?: true;
  verifiedRetiredInquiry?: { archiveSha256: string; plaintextSqliteSha256: string };
  verifiedFiles: true; verifiedApplicationPayloads: true; verifiedBusinessData: true;
  verifiedDatabaseRoles?: { snapshotSha256: string; targetSealSha256: string; owner: string };
  verifiedProtectedCatalog?: { sourceComponentSha256: string };
};
export type RemoteCheckpointArtifact = LocalCheckpointArtifact & { releaseId: string; checksum?: string;
  sourceMachineUuidSha256?: string; sourceKernelBootIdSha256?: string; restoreVerified?: boolean; lastDrill?: unknown;
  onlineDirectoryEvidence?: OnlineDirectoryEvidence; manifest?: CheckpointManifestEvidence };

/** Local restore validation and remote byte equality do not prove independent recovery. */
export const hasHealthyIndependentCheckpointDrill = (artifact: Pick<RemoteCheckpointArtifact,
  'id' | 'releaseId' | 'checksum' | 'size' | 'sourceMachineUuidSha256' | 'sourceKernelBootIdSha256' | 'lastDrill' | 'manifest'>): boolean => {
  const drill = artifact.lastDrill as Partial<IndependentCheckpointDrill> | undefined;
  const digest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  if (!drill || drill.format !== 'sabalan-independent-checkpoint-drill/v1' || drill.status !== 'HEALTHY'
    || drill.phase !== 'COMPLETE' || drill.packageType !== 'COMPLETE'
    || drill.checkpointId !== artifact.id || drill.releaseId !== artifact.releaseId
    || !digest(artifact.checksum) || drill.checksum !== artifact.checksum
    || !Number.isSafeInteger(artifact.size) || artifact.size < 1 || drill.size !== artifact.size
    || !digest(artifact.sourceMachineUuidSha256) || drill.sourceMachineUuidSha256 !== artifact.sourceMachineUuidSha256
    || !digest(drill.recoveryMachineUuidSha256) || drill.recoveryMachineUuidSha256 === drill.sourceMachineUuidSha256
    || !digest(artifact.sourceKernelBootIdSha256) || drill.sourceKernelBootIdSha256 !== artifact.sourceKernelBootIdSha256
    || !digest(drill.recoveryKernelBootIdSha256) || drill.recoveryKernelBootIdSha256 === drill.sourceKernelBootIdSha256
    || typeof drill.operationId !== 'string' || !drill.operationId.startsWith(`drill-${artifact.id}-`)
    || !/^\d+$/.test(drill.operationId.slice(`drill-${artifact.id}-`.length))
    || !drill.startedAt || !drill.completedAt || !Number.isFinite(Date.parse(drill.startedAt))
    || !Number.isFinite(Date.parse(drill.completedAt)) || Date.parse(drill.completedAt) < Date.parse(drill.startedAt)) return false;
  try {
    const components = protectedCheckpointComponents(artifact.manifest);
    if (components.roles || drill.verifiedDatabaseRoles) {
      const roles = drill.verifiedDatabaseRoles;
      if (!components.roles || !roles || roles.snapshotSha256 !== components.roles.sha256 || !digest(roles.targetSealSha256)
        || typeof roles.owner !== 'string' || !roles.owner) return false;
    }
    if ((components.catalog || drill.verifiedProtectedCatalog)
      && (!components.catalog || drill.verifiedProtectedCatalog?.sourceComponentSha256 !== components.catalog.sha256)) return false;
  } catch {
    return false;
  }
  const erpOnly = artifact.manifest?.formatVersion === 2 && artifact.manifest.applicationTopology === 'erp-only';
  const archive = artifact.manifest?.inquiryRetirementArchive;
  const sqliteProven = erpOnly ? !!archive && digest(archive.archiveSha256) && digest(archive.plaintextSqliteSha256)
    && drill.retiredInquiryExcluded === true && drill.stagedSqliteIntegrity !== true
    && drill.verifiedRetiredInquiry?.archiveSha256 === archive.archiveSha256
    && drill.verifiedRetiredInquiry?.plaintextSqliteSha256 === archive.plaintextSqliteSha256
    && !!artifact.manifest?.components && !artifact.manifest.components.some(component => component.path.startsWith('inquiry/'))
    : drill.stagedSqliteIntegrity === true && drill.retiredInquiryExcluded !== true;
  return drill.stagedPostgresRestore === true && sqliteProven
    && drill.verifiedFiles === true && drill.verifiedApplicationPayloads === true && drill.verifiedBusinessData === true;
};

export const hasHealthyRemoteRecoveryPoint = (artifact: RemoteCheckpointArtifact) =>
  artifact.onlineDirectoryEvidence ? hasHealthyOnlineDirectory(artifact.onlineDirectoryEvidence, artifact)
    : hasHealthyIndependentCheckpointDrill(artifact);

export const planRemoteCheckpointRetention = (artifacts: RemoteCheckpointArtifact[]) => {
  const verified = artifacts
    .filter((artifact) => artifact.remoteVerified && hasHealthyRemoteRecoveryPoint(artifact)
      && Number.isFinite(artifact.createdAt.getTime()))
    .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime() || right.id.localeCompare(left.id));
  const keep = new Set(verified.slice(0, 2).map(artifact => artifact.id));
  for (const artifact of artifacts) {
    if (artifact.active || artifact.incidentOpen || !artifact.remoteVerified || !hasHealthyRemoteRecoveryPoint(artifact)
      || artifact.onlineDirectoryEvidence && !canRetireOnlineDirectory(artifact.onlineDirectoryEvidence)
      || !Number.isFinite(artifact.createdAt.getTime()) || verified.length < 2) keep.add(artifact.id);
  }
  return {
    keepIds: [...keep],
    deleteIds: verified.filter((artifact) => !keep.has(artifact.id)).map((artifact) => artifact.id),
  };
};
