import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { runSepidarPartyEffectiveDateRelease } from './sepidar-party-effective-date-release.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const basisAt = '2026-03-21T00:00:00.000Z';
const previousActiveFrom = '2026-05-01T00:00:00.231';
const checkpointSha256 = 'a'.repeat(64);
const checkpointMetadataSha256 = 'b'.repeat(64);

function reviewedEvidence(update = () => {}) {
  const pinned = { accountantId: 'accountant', ticket: 'SUP-fixture', ticketId: 'ticket', reviewReference: 'accounting review' };
  const prepared = Array.from({ length: 57 }, (_, i) => ({ manifestLine: { actorId: pinned.accountantId,
    sourceVoucherItemId: String(100 + i), sourceCustomerId: String(1000 + i), destinationKey: i === 56 ? 'customer:new' : `profile-${i}` } }));
  const values = { preparation: { format: 'sepidar-customer-opening-preparation-v1', basisAt,
    bookId: 'book', counterAccountId: 'clearing', clearingNetRials: '-200', prepared, excluded: [] } };
  const base = { ticket: pinned.ticket, ticketId: pinned.ticketId, basisAt };
  const encode = (key) => {
    bytes[key] = Buffer.from(JSON.stringify(values[key]));
    pinned[key + 'Sha256'] = digest(bytes[key]);
  };
  const bytes = {};
  encode('preparation');
  values.approval = { format: 'sepidar-opening-accounting-review-v1', decision: 'APPROVED', basisAt, bookId: 'book',
    counterAccountId: 'clearing', clearingNetRials: '-200', customerCount: 57, reviewReference: pinned.reviewReference,
    preparationSha256: pinned.preparationSha256 };
  encode('approval');
  values.capture = { format: 'sepidar-opening-party-effective-date-review/v1', status: 'ACCOUNTING_DATE_REVIEW_PENDING',
    approvedPreparationSha256: pinned.preparationSha256, accountingTicket: pinned.ticket, basisAt, capturedUtc: '2026-11-27T02:14:01.613514',
    rows: prepared.map(({ manifestLine }, i) => ({ sourceVoucherItemId: manifestLine.sourceVoucherItemId,
      destinationKey: manifestLine.destinationKey, sourcePartyId: manifestLine.sourceCustomerId, partyActiveTo: null,
      accountingPartyId: i === 56 ? null : `party-${i}`, profileId: i === 56 ? null : `profile-${i}`,
      partyActiveFrom: i === 56 ? null : previousActiveFrom, profileActiveFrom: i === 56 ? null : '2026-05-02T00:00:00',
      firstCustomerRoleEffectiveFrom: i === 56 ? null : '2026-05-03T00:00:00' })) };
  encode('capture');
  values.reply = { ...base, format: 'sabalan-sepidar-opening-effective-date-approval-observation/v1', scopeConfirmedByOwnerInConversation: true,
    existingPartyCount: 56, comparedPreparationSha256: pinned.preparationSha256, dateReviewCaptureSha256: pinned.captureSha256,
    reviewRequestEntryId: 'request-entry', accountantReply: { id: 'reply-entry', body: 'Approved', authorId: pinned.accountantId,
      createdAt: '2026-11-28T04:55:02.473' } };
  encode('reply');
  values.plan = { format: 'sepidar-opening-party-active-date-plan/v1', status: 'PREPARED_READ_ONLY', basisAt,
    captureSha256: pinned.captureSha256, accountingApprovalSha256: pinned.replySha256, accountantReplyEntryId: 'reply-entry',
    observed: { count: 56, matches: 56, eligible: 56, recordedReviews: 0 },
    rows: values.capture.rows.slice(0, 56).map(({ sourceVoucherItemId, accountingPartyId, profileId }) =>
      ({ sourceVoucherItemId, partyId: accountingPartyId, profileId, previousActiveFrom, activeTo: null, proposedActiveFrom: basisAt })) };
  update(values);
  encode('plan');
  return { bytes, pinned };
}

function release(evidence, { match = 56, checkpointConflict = false, previous } = {}) {
  const checkpoint = { deploymentId: 'deployment', releaseId: 'release', targetCommit: 'c'.repeat(40),
    checksum: checkpointSha256, sourceDatabase: { name: 'fixture', oid: '10', systemIdentifier: '20' } };
  let receipt;
  let writes = 0;
  let rolledBack = false;
  return {
    run: () => runSepidarPartyEffectiveDateRelease({
      ...evidence, checkpoint, checkpointMetadataSha256,
      identity: { deploymentId: checkpoint.deploymentId, releaseId: checkpoint.releaseId, targetCommit: checkpoint.targetCommit,
        leaseToken: 'd'.repeat(64), owner: 'owner' },
      hashCheckpoint: () => checkpointConflict ? 'e'.repeat(64) : checkpointMetadataSha256,
      verifyMaintenance: async () => true,
      client: { async query(sql, params) {
        if (sql.includes("WHERE phase = 'COMPLETED'")) return { rows: previous ? [previous] : [] };
        if (sql.includes('FROM public.deployment_operations')) return { rows: [{ checkpoint, receipt }] };
        if (sql.includes('pg_control_system')) return { rows: [{ name: 'fixture', oid: '10', systemIdentifier: '20', drained: true }] };
        if (sql.includes('FOR UPDATE OF ap, profile')) {
          assert.match(sql, /profile\."accountingPartyId"\s*=\s*ap\.id/);
          assert.match(sql, /profile\."activeFrom"\s*=\s*change\."profileActiveFrom"/);
          assert.match(sql, /min\(role\."effectiveFrom"\)/);
          assert.equal(JSON.parse(params[0])[0].destinationKey, 'profile-0');
          assert.equal(params[1], Boolean(receipt || previous));
          return { rows: Array.from({ length: match }, (_, i) => ({ id: `party-${i}`,
            beforeUpdatedAt: receipt || previous ? '2026-11-29T12:00:00.000000' : '2026-11-05T12:00:00.000000' })) };
        }
        if (sql.includes('UPDATE public.accounting_parties')) {
          writes += 1;
          return { rows: Array.from({ length: 56 }, (_, i) => ({ id: `party-${i}`, activeFrom: basisAt, updatedAt: '2026-11-29T12:00:00.000000' })), rowCount: 56 };
        }
        if (sql.includes('UPDATE public.deployment_operations')) {
          assert.equal(receipt, undefined);
          receipt = JSON.parse(params[1]);
          return { rowCount: 1 };
        }
        if (sql === 'ROLLBACK') rolledBack = true;
        if (/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL|SELECT pg_catalog\.pg_stat_clear_snapshot)/.test(sql.trim())) return { rows: [] };
        throw new Error('Unexpected database operation');
      } },
    }),
    writes: () => writes,
    rolledBack: () => rolledBack,
    receipt: () => receipt,
    checkpoint,
  };
}

test('the protected date release records the 56 exact changes and verifies a repeat without rewriting', async () => {
  const owner = release(reviewedEvidence());
  assert.equal((await owner.run()).parties, 56);
  assert.equal(owner.receipt().rows[0].previousActiveFrom, '2026-05-01T00:00:00.231');
  assert.equal(owner.receipt().rows[0].proposedActiveFrom, '2026-03-21T00:00:00.000Z');
  assert.equal(owner.receipt().checkpointMetadataSha256, checkpointMetadataSha256);
  assert.equal((await owner.run()).replay, true);
  assert.equal(owner.writes(), 1);
});

test('a subsequent release verifies the completed prior receipt and carries it forward without editing party dates', async () => {
  const evidence = reviewedEvidence();
  const first = release(evidence);
  await first.run();
  const legacy = { deploymentId: 'previous-deployment', releaseId: 'previous-release',
    targetCommit: 'f'.repeat(40), owner: 'previous-owner' };
  const previous = { id: legacy.deploymentId, releaseId: legacy.releaseId, targetCommit: legacy.targetCommit, owner: legacy.owner,
    checkpoint: { ...first.checkpoint, ...legacy, localVerified: true, remoteVerified: true, restoreVerified: true, manifestReadable: true },
    receipt: { ...first.receipt(), ...legacy } };
  const next = release(evidence, { previous });
  assert.equal((await next.run()).replay, true);
  assert.equal(next.writes(), 0);
  assert.equal(next.receipt().deploymentId, 'deployment');
  assert.deepEqual(next.receipt().rows, previous.receipt.rows);
  const drifted = structuredClone(previous);
  drifted.receipt.rows[0].afterUpdatedAt = '2026-11-29T13:00:00.000000';
  const refused = release(evidence, { previous: drifted });
  await assert.rejects(refused.run(), { message: 'SEPIDAR_OPENING_PARTY_DATE_RELEASE_REFUSED' });
  assert.equal(refused.writes(), 0);
  assert.equal(refused.receipt(), undefined);
});

test('a different profile in the reviewed plan refuses to open a transaction', async () => {
  const owner = release(reviewedEvidence(({ plan }) => { plan.rows[0].profileId = 'different-profile'; }));
  await assert.rejects(owner.run(), { message: 'SEPIDAR_OPENING_PARTY_DATE_EVIDENCE_MISMATCH' });
  assert.equal(owner.writes(), 0);
  assert.equal(owner.rolledBack(), false);
});

test('a live recipient or profile mismatch prevents every change and receipt', async () => {
  const owner = release(reviewedEvidence(), { match: 55 });
  await assert.rejects(owner.run(), { message: 'SEPIDAR_OPENING_PARTY_DATE_RELEASE_REFUSED' });
  assert.equal(owner.rolledBack(), true);
  assert.equal(owner.writes(), 0);
  assert.equal(owner.receipt(), undefined);
});

test('a different database checkpoint refuses the amendment', async () => {
  const owner = release(reviewedEvidence(), { checkpointConflict: true });
  await assert.rejects(owner.run(), { message: 'SEPIDAR_OPENING_PARTY_DATE_RELEASE_REFUSED' });
  assert.equal(owner.rolledBack(), true);
  assert.equal(owner.writes(), 0);
});
