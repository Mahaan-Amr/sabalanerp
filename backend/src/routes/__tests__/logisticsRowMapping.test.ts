import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import router from '../logistics';
import { shipmentQuantityEvidenceIntegrityHash } from '../../services/shipmentQuantityProjectionStore';
import type { ShipmentQuantityEvidence } from '../../services/shipmentQuantityProjection';
import { prisma } from '../../lib/prisma';

// Invoke the real route handler with an isolated persistence boundary. Access
// middleware is outside this regression: no application database is contacted.
const persisted = (source: Omit<ShipmentQuantityEvidence, 'integrityHash'>) => ({
  ...source, effectiveAt: new Date(source.effectiveAt), recordedAt: new Date(source.recordedAt),
  integrityHash: shipmentQuantityEvidenceIntegrityHash({ ...source, integrityHash: '' }),
});

const invoke = async (method: string, path: string, body: any = {}) => {
  const route = (router as any).stack.find((entry: any) => entry.route?.path === path && entry.route.methods[method]).route;
  let status = 200;
  let result: any;
  const response = {
    setHeader() {},
    status(value: number) { status = value; return response; },
    json(value: any) { result = value; return response; },
  };
  await route.stack.at(-1).handle({ params: { projectId: 'project', id: 'loading' }, body, user: { id: 'operator' } }, response);
  return { status, result };
};

test('same-product rows keep their dimensions, balances and loading amounts across ordering and save/reload', async t => {
  const stub = (target: any, method: string, implementation: any) => {
    const original = target[method];
    target[method] = implementation;
    t.after(() => { target[method] = original; });
  };
  const product = { id: 'same-stone', name: 'Stone', namePersian: 'سنگ', widthValue: 60 };
  const narrow = { rowId: 'row-40', productId: product.id, width: 40, length: 3, quantity: 2, productType: 'longitudinal' };
  const wide = { rowId: 'row-60', productId: product.id, width: 60, length: 3, quantity: 3, productType: 'longitudinal' };
  const contract: any = { id: 'contract', contractNumber: 'test-contract', customerId: 'customer',
    status: 'SIGNED', isInactive: false, contractData: { products: [narrow, wide] }, logisticsLoadingLines: [] };
  const item = (id: string, row: typeof narrow) => ({ id, contractId: contract.id, productId: product.id,
    productRowId: row.rowId, productType: row.productType, quantity: new Prisma.Decimal(row.quantity),
    createdAt: new Date('2026-01-01T00:00:00Z'), product, contract });
  const narrowItem = item('item-40', narrow);
  const wideItem = item('item-60', wide);
  contract.items = [wideItem, narrowItem]; // Same timestamps, opposite JSON row order.
  let loading: any = { id: 'loading', status: 'DRAFT', lines: [], canonicalAllocationDrafts: [], canonicalAllocationRevisions: [] };

  stub(prisma.projectAddress, 'findUnique', async () => ({ id: 'project', customerId: 'customer', customer: {} }));
  stub(prisma.salesContract, 'findMany', async () => [contract]);
  const at = '2026-01-01T00:00:00.000Z';
  stub(prisma.accountingDispatchContinuity, 'findUniqueOrThrow', async () => ({ activatedAt: null }));
  stub(prisma.shipmentQuantityEvidence, 'findMany', async () => [narrowItem, wideItem].map(row => persisted({
    id: row.id, contractId: contract.id, contractItemId: row.id, productRowId: row.productRowId, unit: 'meter',
    kind: 'CONTRACTED_SET', quantity: row === narrowItem ? '6.000' : '9.000', effectiveAt: at, recordedAt: at,
    sourceType: 'FINANCIALLY_APPROVED_CONTRACT_QUANTITY_VERSION', sourceId: row.id, sourceVersion: 1, metadata: {},
  })));
  stub(prisma.shipmentQuantityProjection, 'findMany', async () => []);
  stub(prisma.contractApprovedPricingVersion, 'findMany', async () => []);
  stub(prisma.accountingFinancialRecord, 'findMany', async () => [{ contractId: contract.id, financiallyApprovedAt: new Date(at),
    amount: new Prisma.Decimal(1), sepidarAmount: new Prisma.Decimal(1), systemInvoiceNumber: 'test', systemInvoiceDate: new Date() }]);
  stub(prisma.accountingFinancialRecord, 'findFirst', async () => ({ id: 'approval' }));
  stub(prisma.logisticsLoadingLine, 'findMany', async () => []);
  stub(prisma.logisticsLoadingCorrection, 'findMany', async () => []);
  stub(prisma.contractItem, 'findUnique', async ({ where }: any) => [narrowItem, wideItem].find(row => row.id === where.id));
  stub(prisma.logisticsLoading, 'findUnique', async () => loading);
  stub(prisma.crossWorkspaceDuty, 'findFirst', async () => null);

  const tx = {
    $queryRaw: async () => [], salesContract: prisma.salesContract, accountingFinancialRecord: prisma.accountingFinancialRecord,
    accountingDispatchContinuity: prisma.accountingDispatchContinuity,
    logisticsLoadingDriverAssignment: { findMany: async () => [] },
    logisticsLoadingDriverAllocation: { deleteMany: async () => ({ count: 0 }) },
    logisticsLoadingLine: { deleteMany: async () => ({ count: 0 }) },
    logisticsLoading: { update: async ({ data }: any) => { loading = { ...loading, lines: data.lines.create }; return loading; } },
  };
  stub(prisma, '$transaction', async (work: any) => work(tx));

  for (const items of [[wideItem, narrowItem], [narrowItem, wideItem]]) {
    contract.items = items;
    const remaining = await invoke('get', '/projects/:projectId/remaining');
    assert.equal(remaining.status, 200);
    const sources = remaining.result.data.groups.flatMap((group: any) => group.sources);
    for (const [id, width, meters] of [['item-40', 40, 6], ['item-60', 60, 9]]) {
      const source = sources.find((row: any) => row.contractItemId === id);
      assert.ok(source, `missing source ${id}`);
      assert.equal(source.productSnapshot.width, width, `${id} must keep its own width`);
      assert.equal(source.remainingQuantity, meters, `${id} must keep its own balance`);
    }
    const saved = await invoke('put', '/loadings/:id', { lines: [
      // Stale client snapshots must not override the selected row identity.
      { sourceContractItemId: 'item-40', quantity: '5.8', unit: 'meter', productSnapshot: wide,
        sourceSnapshot: { contractItemId: 'item-60', contractedQuantity: 9, remainingQuantity: 9, groupKey: 'wrong-wide-group' } },
      { sourceContractItemId: 'item-60', quantity: '7', unit: 'meter', productSnapshot: narrow },
    ] });
    assert.equal(saved.status, 200, JSON.stringify(saved.result));
    const reloaded = await invoke('get', '/loadings/:id');
    assert.equal(reloaded.status, 200);
    assert.deepEqual(reloaded.result.data.lines.map((line: any) => [line.sourceContractItemId,
      line.productRowId, line.quantity.toString(), line.productSnapshot.width, line.sourceSnapshot.contractedQuantity,
      line.sourceSnapshot.remainingQuantity, line.sourceSnapshot.contractItemId]), [
      ['item-40', 'row-40', '5.8', 40, 6, 6, 'item-40'], ['item-60', 'row-60', '7', 60, 9, 9, 'item-60'],
    ]);
    for (const line of reloaded.result.data.lines) {
      const source = sources.find((row: any) => row.contractItemId === line.sourceContractItemId);
      assert.equal(line.sourceSnapshot.groupKey, remaining.result.data.groups.find((group: any) => group.sources.includes(source)).groupKey);
    }
  }
});

test('absence lists a confirmed smart-cut contract by validated meters and normal mode requires a financial record', async t => {
  const { buildLegacyContractMigrationPlan, CURRENT_CONTRACT_PRODUCT_POLICY_V2 } = await import('../../services/contractProductGraphMigration');
  const { readOrdinaryCommercialPricing } = await import('../../services/dispatchCommercialPricing');
  const at = new Date(Date.now() - 60_000);
  const row = {
    rowId: 'smart-cut-row', productId: 'stone', name: 'Stone', productType: 'longitudinal',
    quantity: 0, length: '33.33333333333334', lengthUnit: 'm', width: 60, squareMeters: 20, totalPrice: 100,
    smartCutDerivedQuantity: true,
    smartCutPlan: { derivedQuantity: true, requestedQuantity: 20, totalRequestedLengthM: '33.33333333333334',
      productionPieces: [{ lengthM: '33.33333333333334', quantity: 1 }] },
  };
  const contractData = { projectId: 'project', products: [row] };
  const graphPlan = buildLegacyContractMigrationPlan({ id: 'smart-cut-contract', totalAmount: 100, contractData }, 1, CURRENT_CONTRACT_PRODUCT_POLICY_V2);
  assert.ok(graphPlan.ok, JSON.stringify(graphPlan));
  const graph = graphPlan.graph;
  const item = { id: 'smart-cut-item', productId: row.productId, productRowId: row.rowId, productType: row.productType,
    quantity: new Prisma.Decimal(0), totalPrice: new Prisma.Decimal(100), retiredAt: null, product: {} };
  const contract = { id: 'smart-cut-contract', contractNumber: '101085-example', customerId: 'customer', contractData,
    status: 'SIGNED', isInactive: false, commercialFlowVersion: 1, commercialRevision: 1, salesApprovalRevision: 1,
    customerAcceptanceRevision: 1, createdAt: at, updatedAt: at, signedAt: at,
    commercialExpiresAt: null as Date | null, firstFinancialRecordAt: null as Date | null, items: [item], logisticsLoadingLines: [],
    responsibleSellerId: 'seller', currency: 'تومان', totalAmount: item.totalPrice };
  let activatedAt: Date | null = at;
  let financialApproval = false;
  let persistedDeliveryQuantity = '33.333';
  let quantityEvidence: any[] = [];
  const mock = (target: any, method: string, implementation: (...args: any[]) => any) => {
    const original = target[method];
    target[method] = implementation;
    t.after(() => { target[method] = original; });
  };
  mock(prisma.projectAddress, 'findUnique', async () => ({ id: 'project', customerId: 'customer', customer: {} }));
  mock(prisma.salesContract, 'findMany', async () => [contract]);
  mock(prisma.accountingDispatchContinuity, 'findUniqueOrThrow', async () => ({ activatedAt, revision: 1 }));
  mock(prisma.accountingFinancialRecord, 'findMany', async () => financialApproval ? [{ contractId: contract.id, financiallyApprovedAt: at, amount: item.totalPrice,
    sepidarAmount: item.totalPrice, systemInvoiceNumber: 'invoice', systemInvoiceDate: at }] : []);
  mock(prisma.accountingFinancialRecord, 'findFirst', async () => financialApproval ? { id: 'financial-record', financiallyApprovedAt: at } : null);
  mock(prisma.contractDispatchAuthority, 'findFirst', async () => ({ id: 'manager-approval' }));
  mock(prisma.shipmentQuantityEvidence, 'findMany', async () => quantityEvidence);
  mock(prisma.shipmentQuantityProjection, 'findMany', async () => []);
  mock(prisma.contractApprovedPricingVersion, 'findMany', async () => []);
  mock(prisma.salesContractProductGraphState, 'findUnique', async () => ({ graph, schemaVersion: graph.schemaVersion,
    revision: graph.revision, inputHash: 'input', resultHash: 'result' }));
  mock(prisma.salesContractProductGraphAudit, 'findFirst', async () => ({
    commandId: 'writer', command: { kind: 'canonical-wizard-save', writerVersion: 1, policy: { rounding: 'rounding-v2' } },
  }));
  mock(prisma.delivery, 'findMany', async () => [{ id: 'delivery', status: 'SCHEDULED',
    products: [{ id: 'delivery-product', productRowId: row.rowId, productId: row.productId, quantity: persistedDeliveryQuantity }] }]);

  const remaining = async () => {
    const response = await invoke('get', '/projects/:projectId/remaining');
    assert.equal(response.status, 200);
    return response.result.data.groups.flatMap((group: any) => group.sources.map((source: any) => source.remainingQuantity));
  };
  assert.deepEqual(await remaining(), [33.333]);
  const commercial = await readOrdinaryCommercialPricing(prisma, [contract.id]);
  assert.equal(commercial?.rows[0]?.quantity, '33.333');

  contract.commercialExpiresAt = at;
  assert.deepEqual(await remaining(), []);
  contract.firstFinancialRecordAt = at;
  assert.deepEqual(await remaining(), [33.333]);
  contract.commercialExpiresAt = null;
  contract.firstFinancialRecordAt = null;

  persistedDeliveryQuantity = '30.000';
  assert.deepEqual(await remaining(), []);
  persistedDeliveryQuantity = '33.333';

  const evidence = {
    id: 'commercial', contractId: contract.id, contractItemId: item.id, productRowId: row.rowId, unit: 'meter',
    kind: 'CONTRACTED_SET' as const, quantity: '33.333', effectiveAt: at.toISOString(), recordedAt: at.toISOString(),
    sourceType: 'COMMERCIAL_QUANTITY_FOR_DISPATCH', sourceId: 'commercial', sourceVersion: 1, metadata: { commercialRevision: 1 },
  };
  quantityEvidence = [persisted(evidence), persisted({ ...evidence, id: 'partial', sourceId: 'partial',
    kind: 'ALLOCATION_FINALIZED', quantity: '3.333' })];
  assert.deepEqual(await remaining(), [30]);
  activatedAt = null;
  const { ordinaryContractDispatchEligible } = await import('../../services/ordinaryContractDispatchEligibility');
  assert.equal(await ordinaryContractDispatchEligible(prisma, contract), true);
  assert.deepEqual(await remaining(), []);
  financialApproval = true;
  assert.deepEqual(await remaining(), [30]);
  activatedAt = at;
  assert.deepEqual(await remaining(), [30]);
  contract.customerAcceptanceRevision = 0;
  assert.deepEqual(await remaining(), []);
});
