import { createHash } from 'node:crypto';

export const basisAt = '2026-03-21T00:00:00.000Z';
const reject = () => { throw new Error('SEPIDAR_OPENING_PARTY_DATE_EVIDENCE_MISMATCH'); };
// The capture stores UTC SQL timestamps without a suffix and can include microseconds.
const utcEpoch = value => {
  const match = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?Z?$/.exec(value);
  if (!match) return NaN;
  const iso = `${match[1]}.${(match[2] ?? '').padEnd(3, '0').slice(0, 3)}Z`;
  const epoch = Date.parse(iso);
  return Number.isFinite(epoch) && new Date(epoch).toISOString() === iso ? epoch : NaN;
};
const timestamp = value => Number.isFinite(utcEpoch(value));
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && value === value.trim();
const sourceId = value => typeof value === 'string' && /^[1-9][0-9]*$/.test(value);

function readReviewedBytes(bytes, expected) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > 4 * 1024 * 1024
    || !/^[a-f0-9]{64}$/.test(expected ?? '')
    || createHash('sha256').update(bytes).digest('hex') !== expected) reject();
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { return reject(); }
}

/** Match the reviewed date preimages to the already approved customer preparation. */
export function verifySepidarPartyEffectiveDateEvidence(bytes, pinned) {
  const preparation = readReviewedBytes(bytes.preparation, pinned.preparationSha256);
  const approval = readReviewedBytes(bytes.approval, pinned.approvalSha256);
  const capture = readReviewedBytes(bytes.capture, pinned.captureSha256);
  const reply = readReviewedBytes(bytes.reply, pinned.replySha256);
  const plan = readReviewedBytes(bytes.plan, pinned.planSha256);

  if (preparation?.format !== 'sepidar-customer-opening-preparation-v1' || preparation.basisAt !== basisAt
    || !Array.isArray(preparation.prepared) || preparation.prepared.length !== 57
    || !Array.isArray(preparation.excluded) || preparation.excluded.length !== 0
    || approval?.format !== 'sepidar-opening-accounting-review-v1' || approval.decision !== 'APPROVED'
    || approval.customerCount !== 57 || approval.preparationSha256 !== pinned.preparationSha256
    || ['basisAt', 'bookId', 'clearingNetRials', 'counterAccountId'].some(key => approval[key] !== preparation[key])
    || !text(pinned.ticket) || !text(pinned.ticketId) || !text(pinned.accountantId)
    || !text(approval.reviewReference) || (pinned.reviewReference && approval.reviewReference !== pinned.reviewReference)
    || capture?.format !== 'sepidar-opening-party-effective-date-review/v1' || capture.status !== 'ACCOUNTING_DATE_REVIEW_PENDING'
    || capture.approvedPreparationSha256 !== pinned.preparationSha256 || capture.accountingTicket !== pinned.ticket
    || capture.basisAt !== basisAt || !timestamp(capture.capturedUtc)
    || !Array.isArray(capture.rows) || capture.rows.length !== 57
    || reply?.format !== 'sabalan-sepidar-opening-effective-date-approval-observation/v1'
    || reply.ticket !== pinned.ticket || reply.ticketId !== pinned.ticketId || reply.basisAt !== basisAt
    || reply.scopeConfirmedByOwnerInConversation !== true || reply.existingPartyCount !== 56
    || reply.comparedPreparationSha256 !== pinned.preparationSha256 || reply.dateReviewCaptureSha256 !== pinned.captureSha256
    || !text(reply.reviewRequestEntryId) || !text(reply.accountantReply?.id)
    || typeof reply.accountantReply.body !== 'string' || !reply.accountantReply.body.trim()
    || reply.accountantReply.authorId !== pinned.accountantId || !timestamp(reply.accountantReply.createdAt)
    || utcEpoch(reply.accountantReply.createdAt) <= utcEpoch(capture.capturedUtc) || reply.accountantReply.id === reply.reviewRequestEntryId
    || plan?.format !== 'sepidar-opening-party-active-date-plan/v1' || plan.status !== 'PREPARED_READ_ONLY' || plan.basisAt !== basisAt
    || plan.captureSha256 !== pinned.captureSha256 || plan.accountingApprovalSha256 !== pinned.replySha256
    || plan.accountantReplyEntryId !== reply.accountantReply.id || !Array.isArray(plan.rows) || plan.rows.length !== 56
    || plan.observed?.count !== 56 || plan.observed.matches !== 56 || plan.observed.eligible !== 56
    || plan.observed.recordedReviews !== 0) reject();

  const reviewed = new Map();
  const destinations = new Set();
  for (const row of preparation.prepared) {
    const item = row?.manifestLine;
    if (!sourceId(item?.sourceVoucherItemId) || !sourceId(item.sourceCustomerId) || !text(item.destinationKey)
      || item.actorId !== pinned.accountantId || reviewed.has(item.sourceVoucherItemId) || destinations.has(item.destinationKey)) reject();
    reviewed.set(item.sourceVoucherItemId, item);
    destinations.add(item.destinationKey);
  }

  const preimages = new Map();
  const partyIds = new Set();
  const profileIds = new Set();
  let uncreatedDestination;
  for (const row of capture.rows) {
    const approved = reviewed.get(row?.sourceVoucherItemId);
    if (!approved || row.destinationKey !== approved.destinationKey || row.sourcePartyId !== approved.sourceCustomerId
      || row.partyActiveTo !== null) reject();
    reviewed.delete(row.sourceVoucherItemId);
    if (row.accountingPartyId === null) {
      if (!row.destinationKey.startsWith('customer:') || !text(row.destinationKey.slice('customer:'.length))
        || [row.profileId, row.partyActiveFrom, row.profileActiveFrom, row.firstCustomerRoleEffectiveFrom].some(value => value !== null)) reject();
      uncreatedDestination = row.destinationKey;
      continue;
    }
    if (!text(row.accountingPartyId) || !text(row.profileId) || !timestamp(row.partyActiveFrom)
      || utcEpoch(row.partyActiveFrom) <= Date.parse(basisAt) || !timestamp(row.profileActiveFrom) || !timestamp(row.firstCustomerRoleEffectiveFrom)
      || partyIds.has(row.accountingPartyId) || profileIds.has(row.profileId)) reject();
    partyIds.add(row.accountingPartyId);
    profileIds.add(row.profileId);
    preimages.set(row.sourceVoucherItemId, row);
  }
  if (reviewed.size !== 0 || preimages.size !== 56) reject();

  const rows = plan.rows.map(row => {
    const preimage = preimages.get(row?.sourceVoucherItemId);
    if (!preimage || row.partyId !== preimage.accountingPartyId || row.profileId !== preimage.profileId
      || row.previousActiveFrom !== preimage.partyActiveFrom || row.activeTo !== null || row.proposedActiveFrom !== basisAt) reject();
    preimages.delete(row.sourceVoucherItemId);
    return {
      partyId: row.partyId, profileId: row.profileId, sourceVoucherItemId: row.sourceVoucherItemId,
      sourcePartyId: preimage.sourcePartyId, destinationKey: preimage.destinationKey,
      previousActiveFrom: row.previousActiveFrom, proposedActiveFrom: basisAt,
      profileActiveFrom: preimage.profileActiveFrom, firstCustomerRoleEffectiveFrom: preimage.firstCustomerRoleEffectiveFrom,
    };
  });
  return {
    rows, uncreatedDestination, bookId: preparation.bookId, reviewReference: approval.reviewReference,
    reviewRequestEntryId: reply.reviewRequestEntryId, accountantReplyEntryId: reply.accountantReply.id,
    dateChangePlanSha256: pinned.planSha256,
  };
}
