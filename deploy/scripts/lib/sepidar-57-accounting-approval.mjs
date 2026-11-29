import { createHash } from 'node:crypto';
import { canonicalGoPayload } from './customer-allocation-go-manifest.mjs';

// One-time policy for the reviewed 1405 opening. Identifiers are hashes of the exact approved bytes.
const sourcePackageHash = '3fdee9a34eadd6fbba918888b16bb760ee27c5b061595c6c4b50e0256673eeb3';
const preparationSha256 = '6001affcc2cbdd25153aeea61e866227a50bcc0154d839f265ebe281ae83e12d';
const accountingApprovalHash = 'e3d22932d66d903368a07009e3ede496ef207149eb2b46e607ea31960ab3a40c';
const dateApprovalSha256 = '73323c6c75e4836c6136f828ea840aab78514735b997802e809d7cd26ed77b18';
const batchAuthority = 'sabalan-accounting-ticket:SUP-20261128-A98D35';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const digest = /^[a-f0-9]{64}$/;
const fail = () => { throw new Error('SEPIDAR_57_ACCOUNTING_APPROVAL_REJECTED'); };
const reviewedQualifications = new WeakMap();

export function assertSepidar57AccountingBatch({ source, preparation, accounting, dateApproval, qualification }) {
  if (![source, preparation, accounting, dateApproval].every(Buffer.isBuffer)
    || sha256(source) !== sourcePackageHash || sha256(preparation) !== preparationSha256
    || sha256(accounting) !== accountingApprovalHash || sha256(dateApproval) !== dateApprovalSha256
    || qualification?.sourcePackageHash !== sourcePackageHash || qualification.accountingApprovalHash !== accountingApprovalHash
    || qualification.basisAt !== '2026-03-21T00:00:00.000Z' || qualification.commands?.length !== 57) fail();
  const prepared = JSON.parse(preparation.toString('utf8'));
  const reply = JSON.parse(dateApproval.toString('utf8')).accountantReply;
  if (prepared.clearingNetRials !== '96567577686' || prepared.excluded?.length !== 0
    || !reply?.authorId || !qualification.commands.every(command => command.actorId === reply.authorId)
    || canonicalGoPayload(prepared.prepared.map(row => row.manifestLine)) !== canonicalGoPayload(qualification.commands)) fail();
  const authority = { authority: batchAuthority, preparationSha256, dateApprovalSha256 };
  reviewedQualifications.set(authority, sha256(canonicalGoPayload(qualification)));
  return authority;
}

export function buildSepidar57AccountingManifest({ qualification, authority, deploymentId, releaseId, deployment }) {
  const issued = deployment.database_clock.getTime();
  const expires = deployment.lease_expiry.getTime();
  if (authority?.authority !== batchAuthority || authority?.preparationSha256 !== preparationSha256
    || authority?.dateApprovalSha256 !== dateApprovalSha256 || qualification.sourcePackageHash !== sourcePackageHash
    || qualification.accountingApprovalHash !== accountingApprovalHash || qualification.commands?.length !== 57
    || deployment.build_commit !== qualification.buildCommit || deployment.phase !== 'MIGRATIONS_APPLIED'
    || deployment.active_key !== 'production' || !digest.test(deployment.checkpoint_hash ?? '')
    || !Number.isFinite(issued) || !(expires > issued + 20_000)) fail();
  if (reviewedQualifications.get(authority) !== sha256(canonicalGoPayload(qualification))) fail();
  const payload = {
    ...qualification, format: 'sepidar-customer-opening-approval-v1', decision: 'GO',
    authority, deploymentId, releaseId, checkpointHash: deployment.checkpoint_hash,
    issuedAt: new Date(issued).toISOString(), expiresAt: new Date(issued + 24 * 60 * 60_000).toISOString(),
  };
  const manifestText = canonicalGoPayload(payload);
  return { manifestText, manifestSha256: sha256(manifestText) };
}
