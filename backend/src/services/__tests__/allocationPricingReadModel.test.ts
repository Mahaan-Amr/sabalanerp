import assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { assessBoundAllocationPricingFreshness, readBoundPricedAllocation } from '../allocationPricingReadModel';
import { pricedAllocationIntegrityHash } from '../pricedAllocationLedger';

const evidence = { ledgerSequence: 1, schemaVersion: 1 };
const payload = {
  allocationRevisionId: 'revision-1', allocationRevisionLineId: 'line-1', pricingVersionId: 'version-1',
  pricingRowId: 'pricing-row-1', quantity: '1.250', grossAmount: '12.500000000000',
  discountAmount: '2.500000000000', netAmount: '10.000000000000', consumesFinalRemainder: false,
  evidence, recordedBy: 'logistics-1',
};
const event = {
  id: 'event-1', ...payload,
  quantity: new Prisma.Decimal(payload.quantity), grossAmount: new Prisma.Decimal(payload.grossAmount),
  discountAmount: new Prisma.Decimal(payload.discountAmount), netAmount: new Prisma.Decimal(payload.netAmount),
  integrityHash: pricedAllocationIntegrityHash(payload), recordedAt: new Date(),
  allocationRevisionLine: { id: 'line-1', sourceKind: 'SALES_CONTRACT', sourceContractId: 'contract-1', sourceContractItemId: 'item-1', productId: 'product-1',
    productRowId: 'stable-row-1', unit: 'm2', quantity: new Prisma.Decimal('1.250') },
  pricingRow: { pricingVersionId: 'version-1', contractItemId: 'frozen-item-1', linkedContractItemId: 'item-1',
    productRowId: 'stable-row-1', unit: 'm2' },
};
const tx = {
  dispatchCommercialPricing: { findUnique: async () => null },
  dispatchStatementAdjustment: { findMany: async () => [] },
  salesInvoiceCorrection: { findMany: async () => [] },
  logisticsAllocationRevision: { findUnique: async () => null },
  logisticsAllocationRevisionPricing: { findMany: async () => [{
    contractId: 'contract-1', pricingVersionId: 'version-1', expectedPricingHash: 'version-hash',
    readinessEvidenceHash: 'ready-hash', pricingVersion: { currency: 'TOMAN', integrityHash: 'version-hash' },
  }] },
  contractApprovedPricingHead: { findMany: async () => [{
    contractId: 'contract-1', currentVersion: { id: 'version-1', integrityHash: 'version-hash' },
  }] },
  dispatchPricedAllocationEvent: { findMany: async () => [event] },
};

const main = async () => {
  const model = await readBoundPricedAllocation(tx as never, 'revision-1');
  assert.equal(model.currency, 'TOMAN');
  assert.equal(model.lines[0].ledgerSequence, 1);
  assert.deepEqual(model.totals, {
    grossAmount: '12.500000000000', discountAmount: '2.500000000000', netAmount: '10.000000000000',
  });
  if ('sourceKind' in model) throw new Error('ordinary fixture returned Partner pricing');
  assert.equal(model.lines[0].contractItemId, 'item-1');
  const secondPayload = { ...payload, evidence: { ...evidence, ledgerSequence: 2 } };
  const secondEvent = { ...event, evidence: secondPayload.evidence, integrityHash: pricedAllocationIntegrityHash(secondPayload) };
  const secondModel = await readBoundPricedAllocation({ ...tx,
    dispatchPricedAllocationEvent: { findMany: async (query: any) => query.select
      ? [{ evidence }, { evidence: secondPayload.evidence }] : [secondEvent] },
  } as never, 'revision-1');
  assert.equal(secondModel.lines[0].ledgerSequence, 2, 'a partial shipment uses the global row ledger prefix');
  await assert.rejects(() => readBoundPricedAllocation({ ...tx,
    dispatchPricedAllocationEvent: { findMany: async () => [secondEvent] },
  } as never, 'revision-1'), /non-contiguous/);
  assert.deepEqual(await assessBoundAllocationPricingFreshness(tx as never, 'revision-1'), {
    status: 'CURRENT', staleContracts: [],
  });
  assert.equal((await assessBoundAllocationPricingFreshness({
    ...tx,
    contractApprovedPricingHead: { findMany: async () => [{
      contractId: 'contract-1', currentVersion: { id: 'version-2', integrityHash: 'new-hash' },
    }] },
  } as never, 'revision-1')).status, 'STALE_REQUIRES_SUCCESSOR');
  await assert.rejects(() => readBoundPricedAllocation({
    ...tx,
    dispatchPricedAllocationEvent: { findMany: async () => [{ ...event, integrityHash: '0'.repeat(64) }] },
  } as never, 'revision-1'), /failed integrity verification/);
};

void main().then(() => console.log('allocation pricing read model tests passed'));
