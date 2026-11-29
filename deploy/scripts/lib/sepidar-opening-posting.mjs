import { createHash, verify } from 'node:crypto';
import { canonicalGoPayload } from './customer-allocation-go-manifest.mjs';

const closed = () => { throw new Error('SEPIDAR_OPENING_POSTING_REJECTED'); };
const hex = /^[a-f0-9]{64}$/;
const id = /^[a-zA-Z0-9_:-]+$/;

function verifyBatch({ envelope, approver, qualification, preparedRows, accountingAuthority, accountingAdmission }, now) {
  let payload;
  if (accountingAuthority) {
    const text = accountingAdmission?.manifestText;
    if (typeof text !== 'string' || createHash('sha256').update(text).digest('hex') !== accountingAdmission.manifestSha256) closed();
    payload = JSON.parse(text);
    if (canonicalGoPayload(payload) !== text || canonicalGoPayload(payload.authority) !== canonicalGoPayload(accountingAuthority)) closed();
  } else {
    payload = envelope?.payload;
    if (!payload || payload.keyId !== approver?.keyId || approver.publicKey?.asymmetricKeyType !== 'ed25519'
      || !/^[A-Za-z0-9+/]{86}==$/.test(envelope.signature ?? '')
      || !verify(null, Buffer.from(canonicalGoPayload(payload)), approver.publicKey, Buffer.from(envelope.signature, 'base64'))) closed();
  }
  if (!payload || payload.format !== 'sepidar-customer-opening-approval-v1' || payload.decision !== 'GO'
    || !/^[a-f0-9]{40}$/.test(payload.buildCommit ?? '') || !hex.test(payload.checkpointHash ?? '')
    || !Number.isFinite(Date.parse(payload.issuedAt)) || Date.parse(payload.issuedAt) > now
    || !(Date.parse(payload.expiresAt) > now)
    || Object.entries(qualification).some(([key, expected]) => canonicalGoPayload(payload[key]) !== canonicalGoPayload(expected))
    || !Array.isArray(preparedRows) || !preparedRows.length || preparedRows.length !== payload.commands?.length) closed();
  for (const [index, row] of preparedRows.entries()) {
    const line = row.manifestLine;
    const body = row.requestBody;
    const source = body?.openingReview?.sepidarEvidence;
    if (canonicalGoPayload(line) !== canonicalGoPayload(payload.commands[index]) || !id.test(line.destinationKey)
      || body?.kind !== 'OPENING' || body.confirmed !== true || body.idempotencyKey !== line.idempotencyKey
      || body.amountRials !== line.totalRials || body.counterAccountId !== payload.counterAccountId
      || body.occurredAt !== payload.basisAt || !hex.test(body.openingReview?.expectedSnapshotHash ?? '')
      || source?.sourcePackageHash !== payload.sourcePackageHash || source.sourceCustomerId !== line.sourceCustomerId
      || source.sourceVoucherItemId !== line.sourceVoucherItemId) closed();
  }
  return payload;
}

function verifiedReview(workspace, line, payload, manifestSha256) {
  const review = workspace.openingReview;
  if (!review) return null;
  const evidence = review.evidence?.sepidarAdmission;
  const execution = review.evidence?.sepidarExecution;
  const enrolledExecutor = payload.authority && review.createdBy === 'system:sepidar-opening'
    && execution?.execution === 'native-protected-host' && execution.authorizedBy === line.actorId
    && execution.authority === payload.authority.authority && execution.releaseId === payload.releaseId
    && execution.deploymentId === payload.deploymentId && execution.manifestSha256 === manifestSha256;
  const vouchers = review.evidence?.voucherIds;
  if (!review.id || review.idempotencyKey !== line.idempotencyKey || review.commandHash !== line.commandHash
    || (!enrolledExecutor && review.createdBy !== line.actorId) || review.basisAt !== payload.basisAt || review.totalRials !== line.totalRials
    || review.transferRials !== line.totalRials || evidence?.sourcePackageHash !== payload.sourcePackageHash
    || evidence.sourceVoucherItemId !== line.sourceVoucherItemId || evidence.counterAccountId !== payload.counterAccountId
    || !Array.isArray(vouchers) || vouchers.length !== (line.totalRials === '0' ? 0 : 1)
    || vouchers.some(voucher => typeof voucher !== 'string' || !voucher)) closed();
  return { openingReviewId: review.id, voucherId: vouchers[0] ?? null };
}

/** Reconcile the whole cohort through the authenticated customer posting API. */
export async function postSepidarOpeningBatch({ evidence, request, record, apply = false, now = Date.now }) {
  const payload = verifyBatch(evidence, now());
  const call = async (path, init) => {
    const response = await request(path, init);
    if (response.headers.get('x-accounting-commit') !== payload.buildCommit || !response.ok) closed();
    const body = await response.json();
    if (body?.success !== true || !body.data) closed();
    return body.data;
  };
  const account = line => '/api/accounting/ledger/customer-accounts/' + encodeURIComponent(line.destinationKey);
  return postVerifiedBatch({ evidence, payload, record, apply, now, gateway: {
    async readWorkspace(line) {
      const workspace = await call(account(line) + '?openingBasisAt=' + encodeURIComponent(payload.basisAt));
      if (workspace.capabilities?.canManageAccount !== true) closed();
      return workspace;
    },
    async readFiscalYear(line, periodId) {
      const context = await call(account(line) + '/context');
      return context.periods?.find(period => period.id === periodId)?.fiscalYearId;
    },
    readTrialBalance: fiscalYearId => call('/api/accounting/ledger/trial-balance?' +
      new URLSearchParams({ bookId: payload.bookId, fiscalYearId })),
    postOperation: (line, body) => call(account(line) + '/operations', { method: 'POST', body: JSON.stringify(body) }),
  } });
}

/** The host has already compared this manifest with the terminal protected deployment in PostgreSQL. */
export async function postApprovedSepidarOpeningBatch({ evidence, hostProof, gateway, record, execution, apply = false, now = Date.now }) {
  const payload = verifyBatch(evidence, now());
  if (!evidence.accountingAuthority
    || hostProof?.format !== 'sabalan-sepidar-57-native-posting-authority/v1'
    || hostProof.execution !== 'native-protected-host'
    || !id.test(payload.releaseId ?? '') || !id.test(payload.deploymentId ?? '')
    || hostProof.releaseId !== payload.releaseId || hostProof.deploymentId !== payload.deploymentId
    || hostProof.buildCommit !== payload.buildCommit || hostProof.manifestSha256 !== evidence.accountingAdmission.manifestSha256) closed();
  if (execution) await record({ status: 'AUTHORITY', ...execution });
  return postVerifiedBatch({ evidence, payload, gateway, record, apply, now });
}

async function postVerifiedBatch({ evidence, payload, gateway, record, apply, now }) {
  const manifestSha256 = evidence.accountingAdmission?.manifestSha256;
  const planned = [];
  for (const { manifestLine: line, requestBody } of evidence.preparedRows) {
    const current = await gateway.readWorkspace(line, requestBody);
    if (current.bookId !== payload.bookId) closed();
    const review = verifiedReview(current, line, payload, manifestSha256);
    if (!review && (current.openingSnapshotHash !== requestBody.openingReview.expectedSnapshotHash
      || current.openingSources?.length !== 0)) closed();
    planned.push({ line, requestBody, review });
  }
  const periodId = planned[0].requestBody.periodId;
  if (!id.test(periodId ?? '') || planned.some(row => row.requestBody.periodId !== periodId)) closed();
  const fiscalYearId = await gateway.readFiscalYear(planned[0].line, periodId);
  if (!id.test(fiscalYearId ?? '')) closed();
  const verifyClearing = async approvedLines => {
    const trial = await gateway.readTrialBalance(fiscalYearId);
    if (!Array.isArray(trial)) closed();
    const clearing = trial.filter(row => row.accountId === payload.counterAccountId);
    if (clearing.length > 1) closed();
    let expectedDebit = 0n, expectedCredit = 0n;
    for (const line of approvedLines) {
      const amount = BigInt(line.totalRials);
      if (amount < 0n) expectedDebit -= amount;
      else expectedCredit += amount;
    }
    const debit = clearing.length ? BigInt(clearing[0].debitRials) : 0n;
    const credit = clearing.length ? BigInt(clearing[0].creditRials) : 0n;
    if (debit !== expectedDebit || credit !== expectedCredit) closed();
    return debit - credit;
  };
  let clearingBalance = await verifyClearing(planned.filter(row => row.review).map(row => row.line));
  let net = 0n;
  for (const { line, requestBody, review } of planned) {
    let receipt = review;
    if (apply && !receipt) {
      if (Date.parse(payload.expiresAt) <= now()) closed();
      await record({ status: 'ATTEMPTING', idempotencyKey: line.idempotencyKey });
      const posted = await gateway.postOperation(line, requestBody);
      receipt = verifiedReview(await gateway.readWorkspace(line, requestBody), line, payload, manifestSha256);
      if (!receipt || posted.openingReviewId !== receipt.openingReviewId || posted.voucherId !== receipt.voucherId) closed();
    }
    if (receipt) net += BigInt(line.totalRials);
    await record({ status: receipt ? 'VERIFIED' : 'PENDING', idempotencyKey: line.idempotencyKey, ...receipt });
  }
  if (apply) clearingBalance = await verifyClearing(planned.map(row => row.line));
  return { customerCount: planned.length, verifiedCount: apply ? planned.length : planned.filter(item => item.review).length,
    verifiedNetRials: net.toString(), verifiedClearingBalanceRials: clearingBalance.toString() };
}
