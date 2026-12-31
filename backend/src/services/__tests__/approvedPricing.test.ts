import assert from 'node:assert/strict';
import { accountingMetreWitnesses, sealEditedContractMetres, usesCentimetrePolicy } from '../contractMetres';
import { normalizeCurrentContractDiscountEligibilityEvidence } from '../contractService';
import { recoverAuditedDiscountEligibility } from '../contractDiscountEvidence';
import test from 'node:test';
import { AccountingRecordStatus, FinancialRecordKind, Prisma } from '@prisma/client';
import { projectCanonicalProductGraph, roundContractPayableTotal } from '@sabalanerp/contract-product-graph';
import {
  buildApprovedPricingVersion,
  approvedPricingInvoiceObligation,
  canonicalApprovedPricingHash,
  sealApprovedPricing,
} from '../approvedPricing/domain';
import {
  APPROVED_PRICING_FIXTURE_EXPECTED,
  approvedPricingSourceFixture,
} from '../approvedPricing/fixtures';
import type {
  ApprovedPricingRepository,
  ApprovedPricingSource,
  ApprovedPricingVersionInsert,
  ApprovedPricingVersionRecord,
} from '../approvedPricing/types';
import {
  canonicalOptimizerDerivedLengthWitness,
  optimizerQuantityPolicyProvenanceFromAudit,
  OptimizerQuantityEvidenceConflictError,
} from '../optimizerDerivedQuantityEvidence';

test('seals the rounded contractual obligation while retaining precise rows and discount evidence', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as Record<string, any>;
  data.discount.amount = '100.4';
  data.discount.percent = '10.04';
  data.payment.totalContractAmount = '1150';
  data.monetaryRounding = roundContractPayableTotal('1149.6', 'تومان');
  const result = buildApprovedPricingVersion(source, 1, 'whole-payable-version');
  assert.equal(new Prisma.Decimal(result.netAmount).toString(), '1149.6');
  assert.equal((result.sourceEvidence.financialApproval as any).payable.amount, '1150.000000000000');
  assert.equal(new Prisma.Decimal(result.discountAmount).toString(), '100.4');
  assert.equal(new Prisma.Decimal(result.rows[0].canonicalAllInTotal).toString(), '1250');
  source.leaf.amount = '11496';
  assert.throws(() => buildApprovedPricingVersion(source, 1, 'wrong-obligation'), /invoice amount conflicts/);
  data.serviceRows = [{ totalPrice: '42.4' }];
  data.payment.totalContractAmount = '1192';
  data.monetaryRounding = roundContractPayableTotal('1192', 'تومان');
  source.leaf.amount = '11920';
  const withServices = buildApprovedPricingVersion(source, 1, 'with-services');
  assert.equal(new Prisma.Decimal(withServices.netAmount).toString(), '1149.6');
  assert.equal((withServices.sourceEvidence.financialApproval as any).payable.amount, '1192.000000000000');
  assert.equal(approvedPricingInvoiceObligation(withServices), '1192.000000000000');
  assert.equal((withServices.sourceEvidence.financialApproval as any).payable.serviceAmount, '42.400000000000');
  assert(new Prisma.Decimal(withServices.grossAmount).minus(withServices.discountAmount).eq(withServices.netAmount));
});

test('separates independent services from shipment pricing and rejects an invoice omitting them', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as Record<string, any>;
  data.discount = { enabled: false, baseSubtotal: '1000', percent: '0', amount: '0', currency: 'تومان' };
  data.serviceRows = [{ id: 'cutting', title: 'برش مستقل', totalPrice: '1500000' }];
  data.payment.totalContractAmount = '1501250';
  data.monetaryRounding = roundContractPayableTotal('1501250', 'تومان');
  source.leaf.amount = '15012500';
  const version = buildApprovedPricingVersion(source, 1, 'independent-service');
  assert.equal(version.grossAmount, '1250.000000000000');
  assert.equal(version.netAmount, '1250.000000000000');
  assert.equal(approvedPricingInvoiceObligation(version), '1501250.000000000000');
  assert.equal((version.sourceEvidence.financialApproval as any).payable.serviceAmount, '1500000.000000000000');
  assert.equal((version.sourceEvidence.financialApproval as any).payable.serviceRows[0].id, 'cutting');
  source.leaf.amount = '12500';
  assert.throws(() => buildApprovedPricingVersion(source, 1, 'omitted-service'), /invoice amount conflicts/);
  data.payment.totalContractAmount = '1501251';
  assert.throws(() => buildApprovedPricingVersion(source, 1, 'wrong-contract-total'), /rounding evidence conflicts/);
});

test('approves a reconciled older contract with standalone services and no rounding metadata', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as Record<string, any>;
  data.discount = { enabled: false, baseSubtotal: '1000', percent: '0', amount: '0', currency: 'تومان' };
  data.serviceRows = [{ id: 'legacy-cutting', totalPrice: '100' }];
  data.payment.totalContractAmount = '1350';
  source.leaf.amount = '13500';
  const version = buildApprovedPricingVersion(source, 1, 'legacy-service');
  assert.equal(version.netAmount, '1250.000000000000');
  assert.equal(approvedPricingInvoiceObligation(version), '1350.000000000000');
  assert.equal((version.sourceEvidence.financialApproval as any).payable.serviceAmount, '100.000000000000');
  data.payment.totalContractAmount = '1349';
  assert.throws(() => buildApprovedPricingVersion(source, 1, 'legacy-service-conflict'), /service.*payable|payable.*service/i);
  data.payment.totalContractAmount = '1350';
  data.serviceRows = [{ totalPrice: '-1' }, { totalPrice: '101' }];
  assert.throws(() => buildApprovedPricingVersion(source, 1, 'negative-service'), /cannot be negative/);
});

test('recovers a stale zero-discount basis when frozen goods and services match the signed payable', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as Record<string, any>;
  data.discount = { enabled: false, baseSubtotal: '2955534000', percent: '0', amount: '0', currency: 'تومان' };
  data.serviceRows = [{ id: 'service', totalPrice: '1884000' }];
  data.payment.totalContractAmount = '2119271388';
  const graph = source.contract.productGraph!;
  const row = graph.rows[0]!;
  const goodsTotal = '2117387388';
  const base = '2117387138';
  graph.rows = [{ ...row, baseAmountToman: base, totalAmountToman: goodsTotal }];
  graph.totalAmountToman = goodsTotal;
  source.contract.items = [{ ...source.contract.items[0]!, totalPrice: goodsTotal }];
  source.contract.currentItems = structuredClone(source.contract.items);
  source.leaf.invoiceItems = [{ ...source.leaf.invoiceItems[0]!, totalPrice: '21173873880' }];
  source.leaf.amount = '21192713880';
  const before = structuredClone(data);

  const version = buildApprovedPricingVersion(source, 1, 'recover-100812-style-basis');
  assert.equal(version.discountAmount, '0.000000000000');
  assert.equal(version.netAmount, '2117387388.000000000000');
  assert.equal(approvedPricingInvoiceObligation(version), '2119271388.000000000000');
  assert.equal((version.sourceEvidence.discount as any).rawBaseSubtotal, '2955534000.000000000000');
  assert.equal((version.sourceEvidence.discount as any).baseSubtotal, '2117387138.000000000000');
  assert.deepEqual(data, before);

  data.monetaryRounding = roundContractPayableTotal('2119271388', 'تومان');
  assert.equal(approvedPricingInvoiceObligation(buildApprovedPricingVersion(source, 1, 'recover-with-rounding')),
    '2119271388.000000000000');
  delete data.monetaryRounding;
  data.payment.totalContractAmount = '2119271387';
  assert.throws(() => buildApprovedPricingVersion(source, 1, 'wrong-payable'), /payable/);
  data.payment.totalContractAmount = '2119271388';
  source.leaf.amount = '21173873880';
  assert.throws(() => buildApprovedPricingVersion(source, 1, 'services-omitted-from-invoice'), /invoice amount conflicts/);
  source.leaf.amount = '21192713880';
  data.serviceRows = [{ totalPrice: '1884000', amount: '1' }];
  assert.throws(() => buildApprovedPricingVersion(source, 1, 'contradictory-service'), /discount base subtotal conflicts/);
});

test('separates legacy service and an agreed discount without changing either amount', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as Record<string, any>;
  data.serviceRows = [{ id: 'service', totalPrice: '100' }];
  data.payment.totalContractAmount = '1250';
  source.leaf.amount = '12500';
  const version = buildApprovedPricingVersion(source, 1, 'legacy-discount-service');
  assert.equal(version.grossAmount, '1250.000000000000');
  assert.equal(version.discountAmount, '100.000000000000');
  assert.equal(version.netAmount, '1150.000000000000');
  assert.equal(approvedPricingInvoiceObligation(version), '1250.000000000000');
});

test('replacement after correction retains the complete invoice including standalone services', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as Record<string, any>;
  source.leaf.metadata = { mode: 'REPLACEMENT_AFTER_CORRECTION' };
  data.discount = { enabled: false, baseSubtotal: '1000', percent: '0', amount: '0', currency: 'تومان' };
  data.serviceRows = [{ id: 'service', totalPrice: '100' }];
  data.payment.totalContractAmount = '1350';
  data.monetaryRounding = roundContractPayableTotal('1350', 'تومان');
  source.leaf.amount = '13500';
  const rounded = buildApprovedPricingVersion(source, 1, 'replacement-service');
  assert.equal(approvedPricingInvoiceObligation(rounded), '1350.000000000000');
  assert.equal(rounded.netAmount, '1250.000000000000');
  delete data.monetaryRounding;
  const legacy = buildApprovedPricingVersion(source, 1, 'replacement-legacy-service');
  assert.equal(approvedPricingInvoiceObligation(legacy), '1350.000000000000');
});
import {
  bindFrozenRowsToPostSnapshotCanonicalGraph,
  bindLegacyRowsToMigratedGraph,
  financialCommercialSnapshotMatches,
  resolveCanonicalWriterV2MoneyProvenance,
  reconstructLegacyV1DiscountEligibility,
  reconstructLegacyV1Pricing,
  reconstructLegacyV1Quantity,
  resolveLegacyV1PricingProjection,
  rebindFrozenContractItemIdentities,
  resolveFinancialApprovalGraphEvidence,
  auditedStairLayerPricingRecoveries,
} from '../approvedPricing/prismaRepository';

test('records historical stair-layer base recovery only with its matching graph audit', () => {
  const input = {
    canonicalRows: [{ productRowId: 'layer-row', parentProductRowId: 'parent-row', commercial: {} }],
    projectedRows: [{ productRowId: 'layer-row', baseAmountToman: '600000' }],
    layers: [{ layerConfigurationId: 'layer-row', parentProductRowId: 'parent-row', result: { resultHash: 'layer-hash' } }],
    matchingAuditCommandId: 'audited-wizard-save',
  };
  assert.deepEqual(auditedStairLayerPricingRecoveries(input), [{
    productRowId: 'layer-row', layerConfigurationId: 'layer-row', rawBaseAmountToman: null,
    sealedBaseAmountToman: '600000', layerResultHash: 'layer-hash',
    graphAuditCommandId: 'audited-wizard-save', rule: 'AUDITED_FROZEN_STAIR_LAYER_MATERIAL_BASE_V1',
  }]);
  assert.throws(() => auditedStairLayerPricingRecoveries({ ...input, matchingAuditCommandId: null }),
    /no matching graph audit/);
  assert.deepEqual(auditedStairLayerPricingRecoveries({
    ...input,
    canonicalRows: [{ ...input.canonicalRows[0]!, commercial: { baseAmountToman: '600000' } }],
  }), []);
});

test('seals a recovered stair-layer row with its material, cutting and layer charges', () => {
  const source = approvedPricingSourceFixture();
  source.leaf.amount = '7603120';
  source.leaf.invoiceItems = [{ ...source.leaf.invoiceItems[0]!, quantity: '1', totalPrice: '7603120' }];
  source.contract.items = [{ ...source.contract.items[0]!, productRowId: 'layer-row', productType: 'stair', quantity: '1', totalPrice: '760312' }];
  source.contract.currentItems = source.contract.items.map(item => ({ ...item }));
  (source.contract.contractData as any).products = [{
    rowId: 'layer-row', productId: 'product-1', productType: 'stair', quantity: '1',
    totalPrice: '760312', meta: { isLayer: true },
  }];
  (source.contract.contractData as any).discount = {
    enabled: false, baseSubtotal: '0', percent: '0', amount: '0', currency: 'تومان',
  };
  source.contract.productGraph = {
    ...source.contract.productGraph!,
    totalAmountToman: '760312',
    compatibility: {
      evidenceOrigin: 'FROZEN_STAIR_LAYER_BASE_PROJECTION_V1',
      snapshotOriginallyMissing: false,
      stairLayerPricingRecoveries: [{
        productRowId: 'layer-row', layerConfigurationId: 'layer-row', rawBaseAmountToman: null,
        sealedBaseAmountToman: '600000', layerResultHash: 'layer-hash',
        graphAuditCommandId: 'audited-wizard-save', rule: 'AUDITED_FROZEN_STAIR_LAYER_MATERIAL_BASE_V1',
      }],
    },
    rows: [{
      productRowId: 'layer-row', catalogProductId: 'product-1', contractualTitle: 'Layer',
      productType: 'stair', baseAmountToman: '600000', totalAmountToman: '760312',
      requestedQuantity: '1', requestedLengthMeters: null, requestedAreaSquareMeters: null,
      pricingComponents: [
        { id: 'base-material', kind: 'base-material', amountToman: '600000' },
        { id: 'cut', kind: 'stair-cut', amountToman: '120312' },
        { id: 'layer', kind: 'stair-layer', amountToman: '40000' },
      ], operations: [],
    }],
  };
  const version = buildApprovedPricingVersion(source, 1, 'recovered-layer-version');
  assert.equal(version.netAmount, '760312.000000000000');
  assert.deepEqual(
    (version.sourceEvidence.graph as any).compatibility.stairLayerPricingRecoveries.map((row: any) => row.rule),
    ['AUDITED_FROZEN_STAIR_LAYER_MATERIAL_BASE_V1'],
  );
});
import {
  ApprovedPricingEvidenceError,
  asApprovedPricingEvidenceError,
} from '../approvedPricing/evidenceError';
import { resolveCommercialQuantityPolicy } from '../commercialQuantityPolicy';
import { approvedPricingOperationalContractItemId } from '../approvedPricing/prismaEvidence';

test('keeps frozen pricing identity for integrity while exposing the live item operationally', () => {
  assert.equal(approvedPricingOperationalContractItemId({
    contractItemId: 'frozen-item',
    linkedContractItemId: 'live-item',
  }), 'live-item');
  assert.equal(approvedPricingOperationalContractItemId({
    contractItemId: 'ordinary-live-item',
    linkedContractItemId: 'ordinary-live-item',
  }), 'ordinary-live-item');
  assert.equal(approvedPricingOperationalContractItemId({
    contractItemId: 'recovered-frozen-item',
    linkedContractItemId: null,
  }), 'recovered-frozen-item');
});

test('rebinds a frozen source identity to the live item only through its stable product row', () => {
  const result = rebindFrozenContractItemIdentities({
    snapshotItems: [{ id: 'frozen-item', productId: 'product-1', productRowId: 'row-1', productType: 'longitudinal' }],
    liveItems: [{ id: 'live-item', productId: 'product-1', productRowId: 'row-1', productType: 'longitudinal' }],
    invoiceItems: [{ id: 'invoice-item', contractItemId: 'frozen-item' }],
  });

  assert.equal(result.idMap.get('frozen-item'), 'live-item');
  assert.deepEqual(result.rebindings, [{
    sourceContractItemId: 'frozen-item',
    linkedContractItemId: 'live-item',
    invoiceItemId: 'invoice-item',
    productRowId: 'row-1',
    rule: 'FROZEN_STABLE_PRODUCT_ROW_LIVE_ITEM_REBINDING_V1',
  }]);
});

test('rejects frozen identity rebinding when product identity is not exact', () => {
  assert.throws(() => rebindFrozenContractItemIdentities({
    snapshotItems: [{ id: 'frozen-item', productId: 'product-1', productRowId: 'row-1', productType: 'longitudinal' }],
    liveItems: [{ id: 'live-item', productId: 'different-product', productRowId: 'row-1', productType: 'longitudinal' }],
    invoiceItems: [{ id: 'invoice-item', contractItemId: 'frozen-item' }],
  }), ApprovedPricingEvidenceError);
});

const longitudinalCommercialPolicy = (roundingPolicy: 'rounding-v1' | 'rounding-v2') =>
  resolveCommercialQuantityPolicy({ graphSchemaVersion: 1, roundingPolicy, productFamily: 'longitudinal' });

test('defines versioned piece, measured, and billable roles for every canonical product family', () => {
  assert.deepEqual(resolveCommercialQuantityPolicy({
    graphSchemaVersion: 1,
    roundingPolicy: 'rounding-v2',
    productFamily: 'prepared',
    commercialUnit: 'count',
  }).billableQuantity, {
    role: 'BILLABLE_QUANTITY', basis: 'PIECE_COUNT', unit: 'count', scale: 0,
  });
  assert.equal(resolveCommercialQuantityPolicy({ graphSchemaVersion: 1, roundingPolicy: 'rounding-v1',
    productFamily: 'prepared', commercialUnit: 'ton' }).billableQuantity.scale, 3);
  for (const productFamily of ['longitudinal', 'slab']) {
    const policy = resolveCommercialQuantityPolicy({ graphSchemaVersion: 1, roundingPolicy: 'rounding-v1', productFamily });
    assert.equal(policy.version, 'commercial-quantity-v1');
    assert.equal(policy.pieceCount.scale, 0);
    assert.equal(policy.billableQuantity.basis, 'MEASURED_QUANTITY');
    assert.equal(policy.billableQuantity.scale, 3);
  }
  for (const productFamily of ['stair', 'volumetric']) {
    const policy = resolveCommercialQuantityPolicy({ graphSchemaVersion: 1, roundingPolicy: 'rounding-v1', productFamily });
    assert.equal(policy.billableQuantity.basis, 'PIECE_COUNT');
    assert.equal(policy.billableQuantity.unit, 'count');
    assert.equal(policy.billableQuantity.scale, 0);
  }
  assert.throws(() => resolveCommercialQuantityPolicy({
    graphSchemaVersion: 1,
    roundingPolicy: 'rounding-v2',
    productFamily: 'unknown',
  }), ApprovedPricingEvidenceError);
});

test('only typed evidence failures can become a financial review case', () => {
  const evidenceFailure = new ApprovedPricingEvidenceError('frozen evidence conflict');
  assert.equal(asApprovedPricingEvidenceError(evidenceFailure), evidenceFailure);
  assert.equal(asApprovedPricingEvidenceError(new globalThis.Error('database or programming failure')), null);
});

test('financial staleness follows commercial evidence instead of the contract lifecycle timestamp', () => {
  const snapshot = { customerId: 'customer-1', currency: 'تومان', totalAmount: '1250', contractData: { products: [{ id: 'p1' }] } };
  const current = { customerId: 'customer-1', currency: 'تومان', totalAmount: new Prisma.Decimal('1250.00'), contractData: { products: [{ id: 'p1' }] } };
  assert.equal(financialCommercialSnapshotMatches({ snapshot, current }), true);
  assert.equal(financialCommercialSnapshotMatches({ snapshot, current: { ...current, contractData: { products: [{ id: 'changed' }] } } }), false);
});

test('financial staleness excludes live CRM navigation collections on both sides of the snapshot boundary', () => {
  const customerFacts = { id: 'customer-1', companyName: 'مشتری نمونه', nationalCode: '0012345678' };
  const snapshot = {
    customerId: 'customer-1', currency: 'تومان', totalAmount: '1250',
    contractData: { products: [{ id: 'p1' }], customer: customerFacts },
  };
  const current = {
    customerId: 'customer-1', currency: 'تومان', totalAmount: new Prisma.Decimal('1250'),
    contractData: {
      products: [{ id: 'p1' }],
      customer: { ...customerFacts, contracts: [{ id: 'unrelated-history' }], projectAddresses: [{ id: 'live-crm-navigation' }] },
    },
  };
  assert.equal(financialCommercialSnapshotMatches({ snapshot, current }), true);
  assert.equal(financialCommercialSnapshotMatches({
    snapshot,
    current: { ...current, contractData: { ...current.contractData, customer: { ...current.contractData.customer, nationalCode: '0099999999' } } },
  }), false);
});

test('accepts a missing draft graph snapshot only from the exact deterministic legacy migration audit', () => {
  const currentGraphState = {
    schemaVersion: 1,
    revision: 1,
    graph: { schemaVersion: 1 },
    inputHash: 'same-hash',
    resultHash: 'same-hash',
    totalAmountToman: '100',
  };
  const resolved = resolveFinancialApprovalGraphEvidence({
    snapshotGraphState: null,
    currentGraphState,
    migrationAudit: {
      commandId: 'legacy-migration:contract-1:same-hash',
      resultRevision: 1,
      inputHash: 'same-hash',
      resultHash: 'same-hash',
      command: { kind: 'legacy-migration', backupReference: 'verified-backup' },
    },
  });
  assert.equal(resolved.graphState, currentGraphState);
  assert.deepEqual(resolved.compatibility, {
    evidenceOrigin: 'POST_SNAPSHOT_DETERMINISTIC_LEGACY_GRAPH_MIGRATION',
    migrationAuditCommandId: 'legacy-migration:contract-1:same-hash',
    snapshotOriginallyMissing: true,
  });
});

test('accepts a post-snapshot canonical graph only from its exact audited writer revision and hashes', () => {
  const currentGraphState = {
    schemaVersion: 1, revision: 2, graph: { schemaVersion: 1 },
    inputHash: 'canonical-hash', resultHash: 'canonical-hash', totalAmountToman: '100',
  };
  const resolved = resolveFinancialApprovalGraphEvidence({
    snapshotGraphState: null,
    currentGraphState,
    migrationAudit: {
      commandId: 'wizard-save:contract-1:2:canonical-hash', resultRevision: 2,
      inputHash: 'canonical-hash', resultHash: 'canonical-hash',
      command: { kind: 'canonical-wizard-save' },
    },
  });
  assert.equal(resolved.graphState, currentGraphState);
  assert.equal(resolved.compatibility?.evidenceOrigin, 'POST_SNAPSHOT_DETERMINISTIC_CANONICAL_GRAPH_BINDING');
  assert.throws(() => resolveFinancialApprovalGraphEvidence({
    snapshotGraphState: null,
    currentGraphState,
    migrationAudit: {
      commandId: 'wizard-save:contract-1:2:wrong', resultRevision: 2,
      inputHash: 'wrong', resultHash: 'canonical-hash', command: { kind: 'canonical-wizard-save' },
    },
  }), /no matching deterministic legacy migration/);
});

test('binds frozen rows to a later canonical graph only by a unique complete commercial tuple', () => {
  const binding = bindFrozenRowsToPostSnapshotCanonicalGraph({
    contractData: { products: [
      { productId: 'product-1', productType: 'longitudinal', quantity: '9375', totalPrice: '3000000000' },
      { productId: 'product-1', productType: 'longitudinal', quantity: '6250', totalPrice: '3000000000' },
    ] },
    snapshotItems: [
      { id: 'item-1', productId: 'product-1', productType: 'longitudinal', quantity: '9375', totalPrice: '3000000000' },
      { id: 'item-2', productId: 'product-1', productType: 'longitudinal', quantity: '6250', totalPrice: '3000000000' },
    ],
    graphRows: [
      { productRowId: 'row-b', catalogProductId: 'product-1', productType: 'longitudinal', legacySnapshot: { productId: 'product-1', productType: 'longitudinal', quantity: '6250', totalPrice: '3000000000' } },
      { productRowId: 'row-a', catalogProductId: 'product-1', productType: 'longitudinal', legacySnapshot: { productId: 'product-1', productType: 'longitudinal', quantity: '9375', totalPrice: '3000000000' } },
    ],
  });
  assert.deepEqual(binding.snapshotItems.map(item => item.productRowId), ['row-a', 'row-b']);
  assert.deepEqual(binding.assignments.map(assignment => assignment.rule), [
    'FROZEN_ITEM_AND_PRODUCT_UNIQUE_COMMERCIAL_TUPLE_V1',
    'FROZEN_ITEM_AND_PRODUCT_UNIQUE_COMMERCIAL_TUPLE_V1',
  ]);
  assert.throws(() => bindFrozenRowsToPostSnapshotCanonicalGraph({
    contractData: { products: [
      { productId: 'product-1', productType: 'longitudinal', quantity: '50', totalPrice: '100' },
      { productId: 'product-1', productType: 'longitudinal', quantity: '50', totalPrice: '100' },
    ] },
    snapshotItems: [
      { id: 'item-1', productId: 'product-1', productType: 'longitudinal', quantity: '50', totalPrice: '100' },
      { id: 'item-2', productId: 'product-1', productType: 'longitudinal', quantity: '50', totalPrice: '100' },
    ],
    graphRows: [
      { productRowId: 'row-a', catalogProductId: 'product-1', productType: 'longitudinal', legacySnapshot: { productId: 'product-1', productType: 'longitudinal', quantity: '50', totalPrice: '100' } },
      { productRowId: 'row-b', catalogProductId: 'product-1', productType: 'longitudinal', legacySnapshot: { productId: 'product-1', productType: 'longitudinal', quantity: '50', totalPrice: '100' } },
    ],
  }), /no unique canonical graph witness/);
});

test('reconstructs legacy v1 quantities from typed product evidence at scale three', () => {
  const length = reconstructLegacyV1Quantity({
    productRowId: 'legacy-row-1', productType: 'longitudinal',
    productSnapshot: { length: '58.33333333333334', quantity: '1', lengthUnit: 'm' },
  });
  assert.equal(length.requestedLengthMeters, '58.333');
  assert.equal(length.normalization.rawValue, '58.33333333333334');
  assert.equal(length.normalization.rule, 'LEGACY_GRAPH_V1_ROUND_HALF_UP_SCALE_THREE');
  const slab = reconstructLegacyV1Quantity({
    productRowId: 'legacy-row-2', productType: 'slab',
    productSnapshot: { squareMeters: '12.3456' },
  });
  assert.equal(slab.requestedAreaSquareMeters, '12.3456');
});

test('reconstructs missing legacy discount eligibility only when the canonical graph has no layers', () => {
  const reconstructed = reconstructLegacyV1DiscountEligibility({
    contractData: { products: [{ rowId: 'row-1', meta: { pricing: {} } }] },
    graphRows: [{ productRowId: 'row-1' }],
    layerConfigurationCount: 0,
  });
  assert.equal((reconstructed.contractData as any).products[0].meta.isLayer, false);
  assert.deepEqual(reconstructed.assignments, [{
    productRowId: 'row-1',
    rawIsLayer: null,
    sealedIsLayer: false,
    rule: 'LEGACY_GRAPH_V1_EMPTY_LAYER_CONFIGURATION_NON_LAYER',
  }]);
  assert.throws(() => reconstructLegacyV1DiscountEligibility({
    contractData: { products: [{ rowId: 'row-1', meta: {} }] },
    graphRows: [{ productRowId: 'row-1' }],
    layerConfigurationCount: 1,
  }), /layer configurations exist/);
});

test('reconstructs legacy v1 monetary components with audited half-up Toman conversion', () => {
  const pricing = reconstructLegacyV1Pricing({
    productRowId: 'legacy-row-1',
    rawTotalAmountToman: '132500000.0000000001',
    productSnapshot: {
      currency: 'تومان', originalTotalPrice: '95000000', cuttingCost: '0',
      totalSubServiceCost: '0', finishingId: 'finish-1', finishingCost: '37500000',
      isMandatory: false, mandatoryPercentage: '20', appliedSubServices: [],
    },
  });
  assert.equal(pricing.baseAmountToman, '95000000');
  assert.equal(pricing.totalAmountToman, '132500000');
  assert.equal(pricing.normalization.difference, '-0.0000000001');
  assert.deepEqual(pricing.pricingComponents, [{
    id: 'base-material', kind: 'base-material', amountToman: '95000000',
  }, {
    id: 'legacy-finishing', kind: 'legacy-finishing', amountToman: '37500000',
  }]);
  assert.throws(() => reconstructLegacyV1Pricing({
    productRowId: 'legacy-row-1',
    rawTotalAmountToman: '132500001',
    productSnapshot: {
      currency: 'تومان', originalTotalPrice: '95000000', cuttingCost: '0',
      totalSubServiceCost: '0', finishingId: 'finish-1', finishingCost: '37500000',
      isMandatory: false, mandatoryPercentage: '20', appliedSubServices: [],
    },
  }), /do not reconcile/);
});

test('reconstructs legacy v1 finishing from frozen multi-finishing evidence', () => {
  const pricing = reconstructLegacyV1Pricing({
    productRowId: 'contract-row-593d4625-98a9-4869-987d-14d45b5d95b4',
    rawTotalAmountToman: '2183076.923076922',
    productSnapshot: {
      currency: 'تومان',
      originalTotalPrice: '1723076.923076922',
      cuttingCost: '400000',
      totalSubServiceCost: '0',
      finishingId: null,
      finishings: [{
        name: 'ساب صفر',
        quantity: '0.6',
        unitPrice: '100000',
        cost: '60000',
      }],
      meta: { pricing: { finishingCost: '60000' } },
      isMandatory: false,
      mandatoryPercentage: '20',
      appliedSubServices: [],
    },
  });

  assert.deepEqual(pricing.pricingComponents, [{
    id: 'base-material', kind: 'base-material', amountToman: '1723077',
  }, {
    id: 'legacy-cutting', kind: 'legacy-cutting', amountToman: '400000',
  }, {
    id: 'legacy-finishing', kind: 'legacy-finishing', amountToman: '60000',
  }]);
  assert.equal(pricing.totalAmountToman, '2183077');
});

test('requires every frozen legacy finishing witness to be complete and equal', () => {
  const productSnapshot = {
    currency: 'تومان',
    originalTotalPrice: '100',
    cuttingCost: '0',
    totalSubServiceCost: '0',
    finishingCost: '30',
    finishings: [{ cost: '10' }, { cost: '20' }],
    meta: {
      finishing: { cost: '30' },
      pricing: { finishingCost: '30' },
    },
    isMandatory: false,
    mandatoryPercentage: '20',
    appliedSubServices: [],
  };
  const pricing = reconstructLegacyV1Pricing({
    productRowId: 'legacy-row-with-two-finishings',
    rawTotalAmountToman: '130',
    productSnapshot,
  });
  assert.deepEqual(pricing.pricingComponents.at(-1), {
    id: 'legacy-finishing', kind: 'legacy-finishing', amountToman: '30',
  });

  assert.throws(() => reconstructLegacyV1Pricing({
    productRowId: 'legacy-row-with-conflicting-finishing',
    rawTotalAmountToman: '130',
    productSnapshot: {
      ...productSnapshot,
      meta: { ...productSnapshot.meta, pricing: { finishingCost: '31' } },
    },
  }), /conflicts with legacy pricing finishing amount/);

  assert.throws(() => reconstructLegacyV1Pricing({
    productRowId: 'legacy-row-with-incomplete-finishing',
    rawTotalAmountToman: '130',
    productSnapshot: {
      ...productSnapshot,
      finishingCost: null,
      finishings: [{ name: 'ساب ناقص' }],
      meta: {},
    },
  }), /legacy finishing row 1 amount is missing/);
});

test('preserves a fractional graph-v1 source total when it seals exactly to the canonical whole Toman', () => {
  const pricing = {
    baseAmountToman: '42666667',
    totalAmountToman: '46666667',
    pricingComponents: [
      { id: 'base-material', kind: 'base-material', amountToman: '42666667' },
      { id: 'longitudinal-cut', kind: 'longitudinal-cut', amountToman: '4000000' },
    ],
  };
  const resolved = resolveLegacyV1PricingProjection({
    canReconstructLegacyV1: true,
    productRowId: 'contract-row-16ba23bf-810b-4f59-85f0-10e5d47145b1',
    productSnapshot: {
      currency: 'تومان',
      originalTotalPrice: '42666666.67',
      totalPrice: '46666666.67',
      cuttingCost: '4000000',
      totalSubServiceCost: '0',
      finishingId: null,
      finishingCost: null,
      isMandatory: false,
      mandatoryPercentage: '20',
      appliedSubServices: [],
    },
    pricing,
  });

  assert.equal(resolved.normalization?.rawTotalAmountToman, '46666666.67');
  assert.equal(resolved.normalization?.sealedTotalAmountToman, '46666667');
  assert.equal(resolved.normalization?.difference, '0.33');
  assert.deepEqual(resolved.pricing, pricing, 'raw-value compatibility must not replace canonical component evidence');
});

test('preserves an audited canonical-writer rounding-v2 money residue without enabling legacy reconstruction', () => {
  const pricing = {
    baseAmountToman: '42666667',
    totalAmountToman: '46666667',
    pricingComponents: [
      { id: 'base-material', kind: 'base-material', amountToman: '42666667' },
      { id: 'longitudinal-cut', kind: 'longitudinal-cut', amountToman: '4000000' },
    ],
  };
  const resolved = resolveLegacyV1PricingProjection({
    canReconstructLegacyV1: false,
    canonicalWriterV2MoneyProvenance: {
      graphSchemaVersion: 1,
      roundingPolicy: 'rounding-v2',
      producer: 'CANONICAL_WIZARD_SAVE',
      producerVersion: 1,
      graphAuditCommandId: 'wizard-save:contract-100318:1:result-hash',
    },
    productRowId: 'contract-row-16ba23bf-810b-4f59-85f0-10e5d47145b1',
    productSnapshot: {
      currency: 'تومان',
      originalTotalPrice: '42666666.66666672',
      totalPrice: '46666666.66666672',
      cuttingCost: '4000000',
      totalSubServiceCost: '0',
      finishingId: null,
      finishingCost: null,
      isMandatory: false,
      mandatoryPercentage: '20',
      appliedSubServices: [],
    },
    pricing,
  });

  assert.deepEqual(resolved.normalization, {
    productRowId: 'contract-row-16ba23bf-810b-4f59-85f0-10e5d47145b1',
    rawTotalAmountToman: '46666666.66666672',
    sealedTotalAmountToman: '46666667',
    difference: '0.33333328',
    rule: 'CANONICAL_WIZARD_GRAPH_V1_ROUNDING_V2_RAW_TOMAN_TO_CANONICAL',
    graphSchemaVersion: 1,
    roundingPolicy: 'rounding-v2',
    producer: 'CANONICAL_WIZARD_SAVE',
    producerVersion: 1,
    graphAuditCommandId: 'wizard-save:contract-100318:1:result-hash',
  });
  assert.deepEqual(resolved.pricing, pricing, 'the compatibility witness must never replace canonical pricing');
});

test('authorizes rounding-v2 money compatibility only for an audited whole-contract no-discount writer', () => {
  const writer = {
    producer: 'CANONICAL_WIZARD_SAVE' as const,
    producerVersion: 1 as const,
    graphAuditCommandId: 'wizard-save:contract-100318:1:result-hash',
  };
  const eligible = {
    graphSchemaVersion: 1,
    roundingPolicy: 'rounding-v2',
    mode: 'FROM_CONTRACT_TOTAL',
    contractData: { discount: { enabled: false, percent: '0', amount: '0' } },
    writerProvenance: writer,
  };

  assert.deepEqual(resolveCanonicalWriterV2MoneyProvenance(eligible), {
    graphSchemaVersion: 1,
    roundingPolicy: 'rounding-v2',
    ...writer,
  });
  assert.equal(resolveCanonicalWriterV2MoneyProvenance({ ...eligible, mode: 'FROM_SELECTED_ITEMS' }), null);
  assert.equal(resolveCanonicalWriterV2MoneyProvenance({
    ...eligible,
    contractData: { discount: { enabled: true, percent: '10', amount: '4666666.7' } },
  }), null);
  assert.equal(resolveCanonicalWriterV2MoneyProvenance({ ...eligible, writerProvenance: null }), null);
  assert.equal(resolveCanonicalWriterV2MoneyProvenance({ ...eligible, graphSchemaVersion: 2 }), null);
  assert.equal(resolveCanonicalWriterV2MoneyProvenance({ ...eligible, roundingPolicy: 'rounding-v1' }), null);
  assert.equal(resolveCanonicalWriterV2MoneyProvenance({
    ...eligible,
    contractData: {},
  }), null, 'missing discount provenance must remain fail-closed');
  assert.equal(resolveCanonicalWriterV2MoneyProvenance({
    ...eligible,
    contractData: {
      discount: { enabled: false, percent: '0', amount: '0' },
      contractDiscountAmount: '1',
    },
  }), null, 'explicit zero discount must not mask conflicting adjustment evidence');
  assert.equal(resolveCanonicalWriterV2MoneyProvenance({
    ...eligible,
    contractData: { contractDiscountAmount: '1' },
  }), null, 'an absent discount field with conflicting adjustment evidence must remain blocked');
});

test('keeps unmatched or unproven fractional source totals fail-closed', () => {
  const pricing = {
    baseAmountToman: '42666667',
    totalAmountToman: '46666667',
    pricingComponents: [
      { id: 'base-material', kind: 'base-material', amountToman: '42666667' },
      { id: 'longitudinal-cut', kind: 'longitudinal-cut', amountToman: '4000000' },
    ],
  };
  const snapshot = {
    currency: 'تومان', originalTotalPrice: '42666666.49', totalPrice: '46666666.49',
    cuttingCost: '4000000', totalSubServiceCost: '0', finishingId: null, finishingCost: null,
    isMandatory: false, mandatoryPercentage: '20', appliedSubServices: [],
  };

  assert.equal(resolveLegacyV1PricingProjection({
    canReconstructLegacyV1: true,
    productRowId: 'legacy-row-unmatched',
    productSnapshot: snapshot,
    pricing,
  }).normalization, null, 'a source total that rounds to another whole Toman must remain unresolved');
  assert.equal(resolveLegacyV1PricingProjection({
    canReconstructLegacyV1: false,
    productRowId: 'canonical-row-without-legacy-provenance',
    productSnapshot: { ...snapshot, originalTotalPrice: '42666666.67', totalPrice: '46666666.67' },
    pricing,
  }).normalization, null, 'the graph-v1 rule must not apply without matching legacy provenance');

  assert.throws(() => resolveLegacyV1PricingProjection({
    canReconstructLegacyV1: true,
    productRowId: 'legacy-row-conflicting-base',
    productSnapshot: { ...snapshot, originalTotalPrice: '42666666.67', totalPrice: '46666666.67' },
    pricing: {
      baseAmountToman: '42000000',
      totalAmountToman: '46666667',
      pricingComponents: [
        { id: 'base-material', kind: 'base-material', amountToman: '42000000' },
        { id: 'other-allocation', kind: 'other-allocation', amountToman: '4666667' },
      ],
    },
  }), /legacy material amount conflicts/, 'equal grand totals must not hide a conflicting canonical base allocation');
});

test('reconciles a mixed legacy-fractional and canonical invoice without rewriting either row', () => {
  const source = approvedPricingSourceFixture();
  (source.contract.contractData as any).discount = {
    enabled: false, baseSubtotal: '1500', percent: '0', amount: '0', currency: 'تومان',
  };
  (source.contract.contractData as any).products.push({
    rowId: 'row-2', productId: 'product-2', productType: 'longitudinal',
    length: '1', lengthUnit: 'm', quantity: '1', meta: { isLayer: false },
  });
  source.contract.items = [
    { ...source.contract.items[0]!, totalPrice: '1250.40' },
    { id: 'item-2', productId: 'product-2', productRowId: 'row-2', productType: 'longitudinal', quantity: '1', totalPrice: '500' },
  ];
  source.contract.currentItems = source.contract.items.map(item => ({ ...item }));
  source.contract.productGraph = {
    ...source.contract.productGraph!,
    totalAmountToman: '1750',
    rows: [
      { ...source.contract.productGraph!.rows[0]!, legacyRawTotalAmountToman: '1250.40' },
      {
        productRowId: 'row-2', catalogProductId: 'product-2', productType: 'longitudinal', contractualTitle: 'Canonical row',
        baseAmountToman: '500', totalAmountToman: '500', requestedQuantity: '1', requestedLengthMeters: '1',
        requestedAreaSquareMeters: null, operations: [], pricingComponents: [
          { id: 'base-material', kind: 'base-material', amountToman: '500' },
        ],
      },
    ],
  };
  source.leaf.invoiceItems = [
    { ...source.leaf.invoiceItems[0]!, totalPrice: '12504' },
    { id: 'invoice-item-2', contractItemId: 'item-2', productId: 'product-2', quantity: '1', totalPrice: '5000' },
  ];
  source.leaf.amount = '17504';

  const version = buildApprovedPricingVersion(source, 1, 'mixed-legacy-canonical-version');
  assert.equal(version.grossAmount, '1750.000000000000');
  assert.equal(version.netAmount, '1750.000000000000');
  const normalizations = version.sourceEvidence.financialAmountNormalizations as readonly unknown[];
  assert.equal(normalizations.length, 2);
  assert.equal(source.contract.items[0]!.totalPrice, '1250.40');
  assert.equal(source.leaf.amount, '17504');
});

test('reconstructs graph-v1 stair cutting from its duplicated physical and tool lines', () => {
  const pricing = reconstructLegacyV1Pricing({
    productRowId: 'legacy-stair-1',
    rawTotalAmountToman: '2758000',
    productSnapshot: {
      productType: 'stair', currency: 'تومان', originalTotalPrice: '2730000',
      cuttingCost: '14000', totalSubServiceCost: '0', finishingId: null,
      isMandatory: false, mandatoryPercentage: '0', appliedSubServices: [],
      meta: { stair: { baseStoneQuantity: '2' }, tools: [{ toolId: 'cut-cross-1', totalPrice: '14000' }] },
    },
  });
  assert.equal(pricing.totalAmountToman, '2758000');
  assert.deepEqual(pricing.normalization.componentConversions, [{
    component: 'cutting', rawValue: '14000', duplicatedToolValue: '14000', sealedValue: '28000',
    difference: '14000', rule: 'LEGACY_STAIR_V1_CUTTING_PHYSICAL_AND_TOOL_LINES',
  }]);
});

test('rejects a missing draft graph snapshot when migration provenance does not match', () => {
  assert.throws(() => resolveFinancialApprovalGraphEvidence({
    snapshotGraphState: null,
    currentGraphState: {
      schemaVersion: 1,
      revision: 1,
      graph: { schemaVersion: 1 },
      inputHash: 'current-hash',
      resultHash: 'current-hash',
      totalAmountToman: '100',
    },
    migrationAudit: {
      commandId: 'legacy-migration:contract-1:other-hash',
      resultRevision: 1,
      inputHash: 'other-hash',
      resultHash: 'other-hash',
      command: { kind: 'legacy-migration' },
    },
  }), /no matching deterministic legacy migration/);
});

test('binds missing legacy row identities only by matching migrated ordinal and product identity', () => {
  const binding = bindLegacyRowsToMigratedGraph({
    contractData: { products: [{ productId: 'product-1', totalPrice: '100' }] },
    snapshotItems: [{ id: 'item-1', productId: 'product-1', productRowId: null }],
    currentItems: [{ id: 'item-1', productId: 'product-1', productRowId: null }],
    graphRows: [{ productRowId: 'migrated-row-1', catalogProductId: 'product-1' }],
  });
  assert.equal((binding.contractData as any).products[0].rowId, 'migrated-row-1');
  assert.equal(binding.snapshotItems[0]?.productRowId, 'migrated-row-1');
  assert.deepEqual(binding.assignments, [{
    contractItemId: 'item-1',
    productRowId: 'migrated-row-1',
    rawContractItemProductRowId: null,
    rawProductSnapshotRowId: null,
    rule: 'MIGRATED_GRAPH_ORDINAL_PRODUCT_IDENTITY_V1',
  }]);
  assert.throws(() => bindLegacyRowsToMigratedGraph({
    contractData: { products: [{ productId: 'different-product' }] },
    snapshotItems: [{ id: 'item-1', productId: 'product-1', productRowId: null }],
    currentItems: [{ id: 'item-1', productId: 'product-1', productRowId: null }],
    graphRows: [{ productRowId: 'migrated-row-1', catalogProductId: 'product-1' }],
  }), /does not match/);
});

class MemoryRepository implements ApprovedPricingRepository {
  readonly versions: ApprovedPricingVersionRecord[] = [];
  private tail: Promise<void> = Promise.resolve();

  constructor(readonly sources: Map<string, ApprovedPricingSource>) {}

  async readApprovalLeaf(id: string) { return this.sources.get(id)?.leaf ?? null; }
  async withContractLock<T>(_contractId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise(resolve => { release = resolve; });
    await previous;
    try { return await work(); } finally { release(); }
  }
  async findByApproval(contractId: string, financialRecordId: string) {
    return this.versions.find(item => item.contractId === contractId && item.sourceFinancialRecordId === financialRecordId) ?? null;
  }
  async loadSource(id: string) { return this.sources.get(id) ?? null; }
  async nextVersionNumber(contractId: string) {
    return Math.max(0, ...this.versions.filter(item => item.contractId === contractId).map(item => item.versionNumber)) + 1;
  }
  async insertAndAdvance(version: ApprovedPricingVersionInsert) {
    this.versions.push(version);
    return version;
  }
}

test('freezes scale-three quantity, all-in attached costs, discount, context, and stable hashes', () => {
  const version = buildApprovedPricingVersion(approvedPricingSourceFixture(), 1, APPROVED_PRICING_FIXTURE_EXPECTED.versionId);
  assert.equal(version.grossAmount, APPROVED_PRICING_FIXTURE_EXPECTED.grossAmount);
  assert.equal(version.discountAmount, APPROVED_PRICING_FIXTURE_EXPECTED.discountAmount);
  assert.equal(version.netAmount, APPROVED_PRICING_FIXTURE_EXPECTED.netAmount);
  assert.deepEqual(version.rows[0]?.componentEvidence, {
    base: '1000.000000000000',
    discountBasis: '1000.000000000000',
    'finishing:finish-1': '100.000000000000',
    'tool:tool-1': '150.000000000000',
  });
  assert.equal(version.rows[0]?.contractedQuantity, APPROVED_PRICING_FIXTURE_EXPECTED.contractedQuantity);
  assert.equal(version.rows[0]?.unit, APPROVED_PRICING_FIXTURE_EXPECTED.unit);
  assert.equal(version.rows[0]?.integrityHash, APPROVED_PRICING_FIXTURE_EXPECTED.rowHash);
  assert.equal(version.integrityHash, APPROVED_PRICING_FIXTURE_EXPECTED.rootHash);
  assert.deepEqual(version.sourceEvidence.destination, {
    kind: 'PROJECT_ADDRESS', projectId: 'project-1', address: 'تهران، خیابان نمونه',
  });
});

test('replays a longitudinal centimetre conversion artifact without changing commercial evidence', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as { products: Record<string, unknown>[] };
  const snapshot = data.products[0]!;
  Object.assign(snapshot, {
    originalLength: 0.55,
    length: 0.55 * 100,
    lengthUnit: 'cm',
    quantity: 25,
  });
  const graph = source.contract.productGraph!;
  graph.rows = [{ ...graph.rows[0]!, requestedLengthMeters: '0.55', requestedQuantity: '25' }];
  source.contract.items = [{ ...source.contract.items[0]!, quantity: '25' }];
  source.contract.currentItems = structuredClone(source.contract.items);
  source.leaf.invoiceItems = [{ ...source.leaf.invoiceItems[0]!, quantity: '25' }];
  const frozen = structuredClone(source);

  const version = buildApprovedPricingVersion(source, 1, 'longitudinal-centimetre-replay');
  assert.equal(version.rows[0]!.contractedQuantity, '13.750');
  assert.equal(version.netAmount, '1150.000000000000');
  assert.deepEqual(version.sourceEvidence.longitudinalLengthConversionEvidence, [{
    rule: 'LONGITUDINAL_NUMERIC_METRES_TO_CENTIMETRES_V1',
    productRowId: 'row-1',
    rawLengthCentimetres: '55.00000000000001',
    originalLengthMetres: '0.55',
    pieceCount: '25.000',
    rawQuantityMetres: '13.7500000000000025',
    reconciledQuantityMetres: '13.750',
  }]);
  assert.deepEqual(source, frozen);

  for (const length of [55.00000000000002, '55.00000000000001', 55.01]) {
    snapshot.length = length;
    assert.throws(() => buildApprovedPricingVersion(source, 1), /canonical quantity conflicts/);
  }
  snapshot.length = 0.55 * 100;
  snapshot.originalLength = 0.551;
  assert.throws(() => buildApprovedPricingVersion(source, 1), /canonical quantity conflicts/);
  snapshot.originalLength = 0.55;
  graph.rows = [{ ...graph.rows[0]!, requestedQuantity: '26' }];
  assert.throws(() => buildApprovedPricingVersion(source, 1), /canonical quantity conflicts/);
  graph.rows = [{ ...graph.rows[0]!, requestedQuantity: '25' }];
  source.leaf.invoiceItems = [{ ...source.leaf.invoiceItems[0]!, quantity: '24' }];
  assert.throws(() => buildApprovedPricingVersion(source, 1), /invoice item quantity conflicts/i);
});

test('seals an existing longitudinal contract from complete canonical pricing components without repricing it', () => {
  const source = approvedPricingSourceFixture();
  (source.contract.contractData as any).discount = {
    enabled: false, baseSubtotal: '5700000', percent: '0', amount: '0', currency: 'تومان',
  };
  source.leaf.amount = '67500000';
  source.leaf.invoiceItems = [{
    ...source.leaf.invoiceItems[0]!, totalPrice: '67500000',
  }];
  source.contract.items = [{ ...source.contract.items[0]!, totalPrice: '6750000' }];
  source.contract.currentItems = [{ ...source.contract.currentItems[0]!, totalPrice: '6750000' }];
  source.contract.productGraph = {
    ...source.contract.productGraph!,
    totalAmountToman: '6750000',
    rows: [{
      ...source.contract.productGraph!.rows[0]!,
      baseAmountToman: '5700000',
      totalAmountToman: '6750000',
      operations: [{ id: 'tool-1', kind: 'tool', amountToman: '750000' }],
      pricingComponents: [{
        id: 'base-material', kind: 'base-material', amountToman: '5700000',
      }, {
        id: 'longitudinal-cut', kind: 'longitudinal-cut', amountToman: '300000',
      }, {
        id: 'tool-1', kind: 'tool', amountToman: '750000',
      }],
    } as any],
  };

  const version = buildApprovedPricingVersion(source, 1, 'existing-contract-version');
  assert.equal(version.grossAmount, '6750000.000000000000');
  assert.deepEqual(version.rows[0]?.componentEvidence, {
    'base-material:base-material': '5700000.000000000000',
    discountBasis: '5700000.000000000000',
    'longitudinal-cut:longitudinal-cut': '300000.000000000000',
    'tool:tool-1': '750000.000000000000',
  });
});

test('seals canonical slab material and cutting components without dropping vertical cuts', () => {
  const source = approvedPricingSourceFixture();
  (source.contract.contractData as any).discount = {
    enabled: false, baseSubtotal: '5000000', percent: '0', amount: '0', currency: 'تومان',
  };
  source.leaf.amount = '53500000';
  source.leaf.invoiceItems = [{ ...source.leaf.invoiceItems[0]!, totalPrice: '53500000' }];
  source.contract.items = [{ ...source.contract.items[0]!, totalPrice: '5350000' }];
  source.contract.currentItems = [{ ...source.contract.currentItems[0]!, totalPrice: '5350000' }];
  source.contract.productGraph = {
    ...source.contract.productGraph!, totalAmountToman: '5350000',
    rows: [{
      ...source.contract.productGraph!.rows[0]!,
      baseAmountToman: '5000000', totalAmountToman: '5350000', operations: [],
      pricingComponents: [{
        id: 'slab-material', kind: 'slab-material', amountToman: '5000000',
      }, {
        id: 'slab-cut-longitudinal', kind: 'slab-cut-longitudinal', amountToman: '200000',
      }, {
        id: 'slab-cut-vertical', kind: 'slab-cut-vertical', amountToman: '150000',
      }],
    }],
  };

  const version = buildApprovedPricingVersion(source, 1, 'existing-slab-version');
  assert.equal(version.grossAmount, '5350000.000000000000');
  assert.equal(version.rows[0]?.componentEvidence['slab-cut-vertical:slab-cut-vertical'], '150000.000000000000');
});

test('seals a canonical stair row with all persisted layer pricing evidence', () => {
  const source = approvedPricingSourceFixture();
  (source.contract.contractData as any).discount = {
    enabled: false, baseSubtotal: '5700000', percent: '0', amount: '0', currency: 'تومان',
  };
  source.leaf.amount = '65000000';
  source.leaf.invoiceItems = [{ ...source.leaf.invoiceItems[0]!, totalPrice: '65000000' }];
  source.contract.items = [{ ...source.contract.items[0]!, totalPrice: '6500000' }];
  source.contract.currentItems = [{ ...source.contract.currentItems[0]!, totalPrice: '6500000' }];
  (source.contract.contractData as any).products[0].productType = 'stair';
  source.contract.items = source.contract.items.map(item => ({ ...item, productType: 'stair' }));
  source.contract.currentItems = source.contract.currentItems.map(item => ({ ...item, productType: 'stair' }));

  const graph = {
    schemaVersion: 1, revision: 1,
    calculationPolicy: {
      calculation: 'calculation-v1', packing: 'packing-v1',
      pricing: 'pricing-v1', rounding: 'rounding-v1',
    },
    catalogSnapshots: [], stairSystems: [], sourceBatches: [], remainingStones: [],
    allocations: [], operationGroups: [], toolSelections: [], finishingSelections: [],
    rows: [{
      productRowId: 'row-1', catalogProductId: 'product-1', catalogSnapshotVersion: 'snapshot-1',
      productType: 'stair', contractualTitle: 'Stair tread',
      commercial: {
        requestedQuantity: '4', baseAmountToman: '5700000', totalAmountToman: '6500000',
        calculationSnapshot: { pricingLines: [{
          lineId: 'base-material', quantity: '6', rateToman: '950000', amountToman: '5700000',
        }, {
          lineId: 'stair-cut', quantity: '15', rateToman: '20000', amountToman: '300000',
        }] },
      },
    }],
    layerConfigurations: [{
      layerConfigurationId: 'front-layer', parentProductRowId: 'row-1',
      result: {
        layerPricingLine: {
          lineId: 'layer-price', quantity: '1', rateToman: '200000', amountToman: '200000',
        },
        materialPricingLine: {
          lineId: 'base-material', quantity: '1', rateToman: '100000', amountToman: '100000',
        },
        cuttingPricingLines: [{
          lineId: 'longitudinal-cut', quantity: '5', rateToman: '20000', amountToman: '100000',
        }],
        sideOperationResults: [{
          operationCollectionId: 'front-polish',
          result: { pricingLines: [{
            lineId: 'tool:edge-polish', quantity: '1', rateToman: '100000', amountToman: '100000',
          }] },
        }],
      },
    }],
  } as any;
  const projection = projectCanonicalProductGraph(graph, 'accounting');
  source.contract.productGraph = {
    ...projection,
    roundingPolicy: graph.calculationPolicy.rounding,
    inputHash: 'stair-layer-input-hash',
    resultHash: 'stair-layer-result-hash',
    quantityPolicyProvenance: null,
    rows: projection.products.map(row => ({
      productRowId: row.productRowId,
      catalogProductId: 'product-1',
      contractualTitle: row.contractualTitle,
      productType: row.productType,
      baseAmountToman: row.baseAmountToman ?? null,
      totalAmountToman: row.totalAmountToman,
      requestedQuantity: row.quantity ?? null,
      requestedLengthMeters: row.lengthMeters ?? null,
      requestedAreaSquareMeters: row.areaSquareMeters ?? null,
      pricingComponents: row.pricingComponents,
      operations: row.operations,
    })),
  };

  const version = buildApprovedPricingVersion(source, 1, 'existing-stair-layer-version');
  assert.equal(version.grossAmount, '6500000.000000000000');
  assert.equal(
    version.rows[0]?.componentEvidence[
      'stair-layer-operation:tool:edge-polish:layer:front-layer:operation:front-polish:tool:edge-polish'
    ],
    '100000.000000000000'
  );
});

test('accepts explicit no-discount evidence without deriving a default', () => {
  const source = approvedPricingSourceFixture();
  (source.contract.contractData as any).discount = {
    enabled: false, baseSubtotal: '1000', percent: '0', amount: '0', currency: 'تومان',
  };
  source.leaf.amount = '12500';
  const version = buildApprovedPricingVersion(source, 1, 'no-discount-version');
  assert.equal(version.discountAmount, '0.000000000000');
  assert.equal(version.netAmount, version.grossAmount);
});

test('reconciles a stale zero-discount basis from canonical rows without changing payable pricing', () => {
  const source = approvedPricingSourceFixture();
  (source.contract.contractData as any).discount = {
    enabled: false, baseSubtotal: '827', percent: '0', amount: '0', currency: 'تومان',
  };
  (source.contract.contractData as any).payment.totalContractAmount = '1250';
  source.leaf.amount = '12500';
  const version = buildApprovedPricingVersion(source, 1, 'zero-discount-stale-base');
  assert.equal(version.discountAmount, '0.000000000000');
  assert.equal(version.netAmount, version.grossAmount);
  assert.deepEqual((version.sourceEvidence.discount as any).evidenceOrigin,
    'EXPLICIT_ZERO_DISCOUNT_CANONICAL_BASE_RECONCILIATION_V1');
  assert.equal((version.sourceEvidence.discount as any).rawBaseSubtotal, '827.000000000000');
  assert.equal((version.sourceEvidence.discount as any).baseSubtotal, '1000.000000000000');

  (source.contract.contractData as any).payment.totalContractAmount = '1249';
  assert.throws(() => buildApprovedPricingVersion(source, 1, 'mismatched-payable'),
    /discount base subtotal conflicts/);
  (source.contract.contractData as any).payment.totalContractAmount = '1250';
  (source.contract.contractData as any).serviceRows = [{ amount: '1' }];
  assert.throws(() => buildApprovedPricingVersion(source, 1, 'hidden-adjustment'),
    /discount base subtotal conflicts/);
});

test('accepts graph-v1 money only through its audited historical storage-scale conversion', () => {
  const source = approvedPricingSourceFixture();
  (source.contract.contractData as any).discount = {
    enabled: false, baseSubtotal: '1000', percent: '0', amount: '0', currency: 'تومان',
  };
  const row = source.contract.productGraph!.rows[0] as any;
  row.totalAmountToman = '1251';
  row.legacyRawTotalAmountToman = '1250.51';
  row.operations[1].amountToman = '101';
  source.contract.productGraph!.schemaVersion = 1;
  source.contract.productGraph!.totalAmountToman = '1251';
  (source.contract.items[0] as any).totalPrice = '1250.51';
  (source.contract.currentItems[0] as any).totalPrice = '1250.51';
  (source.leaf.invoiceItems[0] as any).totalPrice = '12505.10';
  source.leaf.amount = '12505.10';
  const version = buildApprovedPricingVersion(source, 1, 'legacy-money-storage-version');
  assert.equal(version.netAmount, '1251.000000000000');
  assert.deepEqual((version.sourceEvidence.financialAmountNormalizations as any[]).at(-1), {
    scope: 'invoice', rawInvoiceAmount: '12505.1', sealedInvoiceAmount: '12510',
    difference: '4.9', rule: 'LEGACY_GRAPH_V1_AMOUNT_STORAGE_SCALE_TO_CANONICAL_TOMAN',
  });
});

test('seals the 100318-style rounding-v2 residue with complete immutable audit provenance', () => {
  const source = approvedPricingSourceFixture();
  const productRowId = 'contract-row-16ba23bf-810b-4f59-85f0-10e5d47145b1';
  (source.contract.contractData as any).discount = {
    enabled: false, baseSubtotal: '42666667', percent: '0', amount: '0', currency: 'تومان',
  };
  (source.contract.contractData as any).products[0] = {
    ...(source.contract.contractData as any).products[0],
    rowId: productRowId,
    originalTotalPrice: '42666666.66666672',
    totalPrice: '46666666.66666672',
  };
  source.contract.items = [{
    ...source.contract.items[0]!, productRowId, totalPrice: '46666666.67',
  }];
  source.contract.currentItems = source.contract.items.map(item => ({ ...item }));
  source.leaf.invoiceItems = [{
    ...source.leaf.invoiceItems[0]!, totalPrice: '466666666.70',
  }];
  source.leaf.amount = '466666666.70';
  source.contract.productGraph = {
    ...source.contract.productGraph!,
    schemaVersion: 1,
    roundingPolicy: 'rounding-v2',
    totalAmountToman: '46666667',
    compatibility: {
      evidenceOrigin: 'GRAPH_V1_LEGACY_SNAPSHOT_RECONSTRUCTION',
      snapshotOriginallyMissing: false,
      monetaryNormalizations: [{
        productRowId,
        rawTotalAmountToman: '46666666.66666672',
        sealedTotalAmountToman: '46666667',
        difference: '0.33333328',
        rule: 'CANONICAL_WIZARD_GRAPH_V1_ROUNDING_V2_RAW_TOMAN_TO_CANONICAL',
        graphSchemaVersion: 1,
        roundingPolicy: 'rounding-v2',
        producer: 'CANONICAL_WIZARD_SAVE',
        producerVersion: 1,
        graphAuditCommandId: 'wizard-save:contract-1:7:graph-result-hash',
      }],
    },
    rows: [{
      ...source.contract.productGraph!.rows[0]!,
      productRowId,
      baseAmountToman: '42666667',
      totalAmountToman: '46666667',
      legacyRawTotalAmountToman: '46666666.66666672',
      pricingComponents: [
        { id: 'base-material', kind: 'base-material', amountToman: '42666667' },
        { id: 'longitudinal-cut', kind: 'longitudinal-cut', amountToman: '4000000' },
      ],
      operations: [],
    }],
  };

  const version = buildApprovedPricingVersion(source, 1, 'rounding-v2-money-residue-version');
  assert.equal(version.netAmount, '46666667.000000000000');
  assert.deepEqual(version.sourceEvidence.financialAmountNormalizations, [{
    productRowId,
    rawGraphAmountToman: '46666666.66666672',
    rawContractItemAmountToman: '46666666.67',
    rawInvoiceItemAmount: '466666666.7',
    canonicalBaseAmountToman: '42666667',
    sealedAmountToman: '46666667.000000000000',
    sealedInvoiceItemAmount: '466666670',
    differenceToman: '0.33',
    currencyConversionFactor: '10',
    graphSchemaVersion: '1',
    roundingPolicy: 'rounding-v2',
    producer: 'CANONICAL_WIZARD_SAVE',
    producerVersion: '1',
    graphAuditCommandId: 'wizard-save:contract-1:7:graph-result-hash',
    initiatingActor: 'accountant-1',
    action: 'FINANCIAL_APPROVAL',
    rule: 'CANONICAL_WIZARD_GRAPH_V1_ROUNDING_V2_RAW_TOMAN_TO_CANONICAL',
  }, {
    scope: 'invoice',
    rawInvoiceAmount: '466666666.7',
    sealedInvoiceAmount: '466666670',
    difference: '3.3',
    currencyConversionFactor: '10',
    graphSchemaVersion: '1',
    roundingPolicy: 'rounding-v2',
    producer: 'CANONICAL_WIZARD_SAVE',
    producerVersion: '1',
    graphAuditCommandId: 'wizard-save:contract-1:7:graph-result-hash',
    initiatingActor: 'accountant-1',
    action: 'FINANCIAL_APPROVAL',
    normalizedProductRowIds: productRowId,
    rule: 'CANONICAL_WIZARD_GRAPH_V1_ROUNDING_V2_RAW_TOMAN_TO_CANONICAL',
  }]);
  assert.equal(source.contract.items[0]!.totalPrice, '46666666.67');
  assert.equal(source.leaf.amount, '466666666.70');

  source.leaf.metadata = { mode: 'FROM_SELECTED_ITEMS' };
  assert.throws(
    () => buildApprovedPricingVersion(source, 2, 'rounding-v2-selected-items-forgery'),
    /rounding-v2 money normalization provenance conflicts/,
    'a compatibility witness must not be replayed into a selected-items flow',
  );
  source.leaf.metadata = { mode: 'FROM_CONTRACT_TOTAL' };
  source.contract.productGraph!.quantityPolicyProvenance = null;
  assert.throws(
    () => buildApprovedPricingVersion(source, 2, 'rounding-v2-missing-writer-forgery'),
    /rounding-v2 money normalization provenance conflicts/,
    'a compatibility witness must not survive without its audited canonical writer',
  );
});

const optimizerDerivedSourceFixture = () => {
  const source = approvedPricingSourceFixture();
  source.contract.productGraph!.schemaVersion = 1;
  source.contract.productGraph!.roundingPolicy = 'rounding-v1';
  const data = source.contract.contractData as any;
  data.products[0] = {
    ...data.products[0],
    quantity: 0,
    length: 40,
    lengthUnit: 'm',
    smartCutDerivedQuantity: true,
    smartCutPlan: {
      derivedQuantity: true,
      requestedQuantity: 1,
      totalRequestedLengthM: 40,
      productionPieces: [{ lengthM: 40, quantity: 1 }],
    },
  };
  data.deliveries = [{
    products: [{ productRowId: 'row-1', productId: 'product-1', unit: 'meter', quantity: 40 }],
  }];
  (source.contract.items as any)[0] = { ...source.contract.items[0], quantity: '0' };
  (source.contract.currentItems as any)[0] = { ...source.contract.currentItems[0], quantity: '0' };
  (source.contract.productGraph!.rows as any)[0] = {
    ...source.contract.productGraph!.rows[0],
    requestedQuantity: '1',
    requestedLengthMeters: '40',
    requestedAreaSquareMeters: '16',
  };
  source.leaf.sourceSnapshot = {
    id: 'contract-1',
    deliveries: [{
      id: 'delivery-1',
      status: 'SCHEDULED',
      products: [{
        id: 'delivery-product-1', deliveryId: 'delivery-1', productRowId: 'row-1',
        productId: 'product-1', quantity: '40',
      }],
    }],
  };
  (source.leaf.invoiceItems as any)[0] = { ...source.leaf.invoiceItems[0], quantity: '0' };
  return source;
};

for (const rounding of ['rounding-v1', 'rounding-v2'] as const) {
  test(`a signed predecessor retains its evidence while a full edit seals centimetres under ${rounding}`, () => {
    const source = optimizerDerivedSourceFixture();
    const previous = { status: 'SIGNED', partnerKind: null, contractData: source.contract.contractData };
    const data = structuredClone(previous.contractData) as any;
    const raw = '3333.333333333333';
    Object.assign(data.products[0].smartCutPlan, {
      totalRequestedLengthM: raw, productionPieces: [{ lengthM: raw, quantity: 1 }],
    });
    data.deliveries[0].products[0].quantity = '3333.33';
    const submission = { contractData: data, _relations: { deliveries: data.deliveries } };
    const revised = sealEditedContractMetres(data, previous, submission);
    assert.equal(usesCentimetrePolicy(revised), true);
    assert.equal(usesCentimetrePolicy(previous.contractData), false);
    assert.equal(usesCentimetrePolicy(sealEditedContractMetres(revised, previous, {})), false);
    source.contract.contractData = revised;
    source.contract.productGraph!.roundingPolicy = rounding;
    (source.contract.productGraph!.rows as any)[0].requestedLengthMeters = '3333.3333333333333333';
    const invoice = source.leaf.sourceSnapshot as any;
    invoice.longitudinalMetresByRow = accountingMetreWitnesses(revised);
    invoice.deliveries[0].products[0].quantity = '3333.33';
    const version = buildApprovedPricingVersion(source, 1, 'signed-edit-centimetres');
    assert.equal(version.rows[0]?.contractedQuantity, '3333.330');
    const evidence = (version.sourceEvidence.quantityNormalizations as any[])[0];
    assert.equal(evidence.sealedQuantity, '3333.33');
    assert.equal(evidence.compatibility.rawOptimizerQuantity, raw);
    invoice.deliveries[0].products[0].quantity = '3333.34';
    assert.throws(() => buildApprovedPricingVersion(source, 1, 'different-delivery'), /persisted Delivery quantity conflicts/);
  });
}

test('reads the optimizer meter witness from an immutable legacy canonical graph row', () => {
  assert.equal(canonicalOptimizerDerivedLengthWitness({
    productRowId: 'row-1',
    productType: 'longitudinal',
    commercial: {
      legacySnapshot: {
        smartCutDerivedQuantity: true,
        smartCutPlan: { derivedQuantity: true, totalRequestedLengthM: '40' },
      },
    },
  }, undefined), '40');
});

test('resolves only recorded writer versions or the explicit legacy command format', () => {
  const base = {
    graphSchemaVersion: 1,
    roundingPolicy: 'rounding-v1',
    graphAuditCommandId: 'legacy-migration:contract-1:hash',
  };
  assert.equal(optimizerQuantityPolicyProvenanceFromAudit({
    ...base,
    graphAuditCommand: { kind: 'legacy-migration', writerVersion: 1, backupReference: 'verified-backup' },
  })?.producerVersion, 1);
  assert.equal(optimizerQuantityPolicyProvenanceFromAudit({
    ...base,
    graphAuditCommand: { kind: 'legacy-migration', backupReference: 'verified-backup' },
  })?.producerVersion, 0);
  assert.equal(optimizerQuantityPolicyProvenanceFromAudit({
    ...base,
    graphAuditCommand: { kind: 'legacy-migration', writerVersion: 2, backupReference: 'verified-backup' },
  }), null);
});

test('seals an optimizer-derived longitudinal zero sentinel from agreeing frozen witnesses', () => {
  const source = optimizerDerivedSourceFixture();

  const version = buildApprovedPricingVersion(source, 1, 'optimizer-derived-quantity-version');

  assert.equal(version.rows[0]?.contractedQuantity, '40.000');
  assert.equal(version.rows[0]?.unit, 'meter');
  assert.deepEqual(version.sourceEvidence.quantityNormalizations, [{
    evidenceOrigin: 'OPTIMIZER_DERIVED_LONGITUDINAL_ZERO_SENTINEL',
    productRowId: 'row-1',
    rawContractItemQuantity: '0.000',
    rawInvoiceItemQuantity: '0.000',
    sealedQuantity: '40.000',
    unit: 'meter',
    optimizerPlan: {
      totalRequestedLengthMeters: '40.000',
      productionQuantity: '40.000',
    },
    canonicalGraph: { requestedLengthMeters: '40.000' },
    persistedDeliveries: {
      rows: [{ deliveryId: 'delivery-1', deliveryProductId: 'delivery-product-1', rawQuantity: '40', quantity: '40.000' }],
      totalQuantity: '40.000',
    },
    wizardDelivery: {
      present: true,
      rows: [{ deliveryIndex: 0, productIndex: 0, rawQuantity: '40' }],
      totalQuantity: '40.000',
    },
    compatibility: {
      policy: 'CONTRACT_PRODUCT_GRAPH_V1_SCALE_TWO_PERSISTENCE',
      commercialQuantityPolicy: longitudinalCommercialPolicy('rounding-v1'),
      graphSchemaVersion: 1,
      rounding: 'ROUND_HALF_UP',
      sealedScale: 3,
      persistedScale: 2,
      producer: 'CANONICAL_WIZARD_SAVE',
      producerVersion: 1,
      graphAuditCommandId: 'wizard-save:contract-1:7:graph-result-hash',
      rawOptimizerQuantity: '40',
      rawProductionQuantity: '40',
      rawCanonicalGraphQuantity: '40',
      rawPersistedDeliveryTotal: '40',
      sealedQuantity: '40.000',
      persistedComparableQuantity: '40.00',
      persistedDifference: '0',
    },
  }]);
});

test('seals a graph-v1 optimizer float through its recorded scale-two persistence rule', () => {
  const source = optimizerDerivedSourceFixture();
  (source.contract.contractData as any).products[0].smartCutPlan = {
    ...(source.contract.contractData as any).products[0].smartCutPlan,
    requestedAreaSqm: '35.00000000000001',
    requestedWidthCm: '60',
    requestedLengthM: '58.33333333333334',
    totalRequestedLengthM: '58.33333333333334',
    sourceLengthConsumedM: '58.33333333333334',
    productionPieces: [{ lengthM: '58.33333333333334', widthCm: '60', quantity: '1' }],
  };
  (source.contract.productGraph!.rows as any)[0] = {
    ...source.contract.productGraph!.rows[0],
    requestedLengthMeters: '58.333333333333333333',
    requestedWidthMeters: '0.6',
    requestedAreaSquareMeters: '35',
  };
  (source.leaf.sourceSnapshot as any).deliveries[0].products[0].quantity = '58.33';
  (source.contract.contractData as any).deliveries[0].products[0].quantity = '58.33333333333334';

  const version = buildApprovedPricingVersion(source, 1, 'optimizer-derived-graph-v1-float');

  assert.equal(version.rows[0]?.contractedQuantity, '58.333');
  assert.deepEqual((version.sourceEvidence.quantityNormalizations as any[])[0]?.compatibility, {
    policy: 'CONTRACT_PRODUCT_GRAPH_V1_SCALE_TWO_PERSISTENCE',
    commercialQuantityPolicy: longitudinalCommercialPolicy('rounding-v1'),
    graphSchemaVersion: 1,
    rounding: 'ROUND_HALF_UP',
    sealedScale: 3,
    persistedScale: 2,
    producer: 'CANONICAL_WIZARD_SAVE',
    producerVersion: 1,
    graphAuditCommandId: 'wizard-save:contract-1:7:graph-result-hash',
    rawOptimizerQuantity: '58.33333333333334',
    rawProductionQuantity: '58.33333333333334',
    rawCanonicalGraphQuantity: '58.333333333333333333',
    sourceTransformation: 'ROUND_HALF_UP_SCALE_THREE',
    commercialEquivalences: [{
      leftSource: 'PRODUCT_GRAPH',
      rightSource: 'OPTIMIZER_TOTAL',
      rawLeft: '58.333333333333333333',
      rawRight: '58.33333333333334',
      comparableLeft: '58.333',
      comparableRight: '58.333',
      rawDifference: '-6.667e-15',
      rule: 'ROUND_HALF_UP_SCALE_THREE',
    }],
    rawPersistedDeliveryTotal: '58.33',
    sealedQuantity: '58.333',
    persistedComparableQuantity: '58.33',
    persistedDifference: '-0.00333333333334',
  });
});

test('seals a new rounding-v2 optimizer float through audited scale-three persistence', () => {
  const source = optimizerDerivedSourceFixture();
  source.contract.productGraph!.roundingPolicy = 'rounding-v2';
  (source.contract.contractData as any).products[0].smartCutPlan = {
    ...(source.contract.contractData as any).products[0].smartCutPlan,
    totalRequestedLengthM: '58.33333333333334',
    productionPieces: [{ lengthM: '58.33333333333334', quantity: '1' }],
  };
  (source.contract.productGraph!.rows as any)[0] = {
    ...source.contract.productGraph!.rows[0],
    requestedLengthMeters: '58.33333333333334',
  };
  (source.leaf.sourceSnapshot as any).deliveries[0].products[0].quantity = '58.333';
  (source.contract.contractData as any).deliveries[0].products[0].quantity = '58.33333333333334';

  const version = buildApprovedPricingVersion(source, 1, 'optimizer-derived-rounding-v2-float');

  assert.equal(version.rows[0]?.contractedQuantity, '58.333');
  assert.deepEqual((version.sourceEvidence.quantityNormalizations as any[])[0]?.compatibility, {
    policy: 'CONTRACT_PRODUCT_GRAPH_V2_SCALE_THREE_PERSISTENCE',
    commercialQuantityPolicy: longitudinalCommercialPolicy('rounding-v2'),
    graphSchemaVersion: 1,
    rounding: 'ROUND_HALF_UP',
    sealedScale: 3,
    persistedScale: 3,
    producer: 'CANONICAL_WIZARD_SAVE',
    producerVersion: 1,
    graphAuditCommandId: 'wizard-save:contract-1:7:graph-result-hash',
    rawOptimizerQuantity: '58.33333333333334',
    rawProductionQuantity: '58.33333333333334',
    rawCanonicalGraphQuantity: '58.33333333333334',
    rawPersistedDeliveryTotal: '58.333',
    sealedQuantity: '58.333',
    persistedComparableQuantity: '58.333',
    persistedDifference: '-0.00033333333334',
  });
});

test('uses explicit half-up rounding for an exact scale-three tie', () => {
  const source = optimizerDerivedSourceFixture();
  source.contract.productGraph!.roundingPolicy = 'rounding-v2';
  (source.contract.contractData as any).products[0].smartCutPlan = {
    ...(source.contract.contractData as any).products[0].smartCutPlan,
    totalRequestedLengthM: '1.2345',
    productionPieces: [{ lengthM: '1.2345', quantity: '1' }],
  };
  (source.contract.productGraph!.rows as any)[0] = {
    ...source.contract.productGraph!.rows[0],
    requestedLengthMeters: '1.2345',
  };
  (source.leaf.sourceSnapshot as any).deliveries[0].products[0].quantity = '1.235';
  (source.contract.contractData as any).deliveries[0].products[0].quantity = '1.2345';

  const version = buildApprovedPricingVersion(source, 1, 'optimizer-half-up-tie');
  assert.equal(version.rows[0]?.contractedQuantity, '1.235');
  assert.equal(
    (version.sourceEvidence.quantityNormalizations as any[])[0]?.compatibility.rounding,
    'ROUND_HALF_UP',
  );
});

test('treats floating-point residue as equal only after the recorded scale-three commercial conversion', () => {
  const source = optimizerDerivedSourceFixture();
  (source.contract.contractData as any).products[0].smartCutPlan = {
    ...(source.contract.contractData as any).products[0].smartCutPlan,
    totalRequestedLengthM: '50',
    productionPieces: [{ lengthM: '50.00000000000001', quantity: '1' }],
  };
  (source.contract.productGraph!.rows as any)[0].requestedLengthMeters = '50';
  (source.leaf.sourceSnapshot as any).deliveries[0].products[0].quantity = '50';
  (source.contract.contractData as any).deliveries[0].products[0].quantity = '50';

  const version = buildApprovedPricingVersion(source, 1, 'optimizer-floating-residue');
  const normalization = (version.sourceEvidence.quantityNormalizations as any[])[0];
  assert.equal(version.rows[0]?.contractedQuantity, '50.000');
  assert.deepEqual(normalization.compatibility.commercialEquivalences, [{
    leftSource: 'OPTIMIZER_PRODUCTION',
    rightSource: 'OPTIMIZER_TOTAL',
    rawLeft: '50.00000000000001',
    rawRight: '50',
    comparableLeft: '50.000',
    comparableRight: '50.000',
    rawDifference: '1e-14',
    rule: 'ROUND_HALF_UP_SCALE_THREE',
  }]);
});

test('reconciles the frozen 100302-style graph residue under rounding-v2 without guessing quantity', () => {
  const source = optimizerDerivedSourceFixture();
  source.contract.productGraph!.roundingPolicy = 'rounding-v2';
  (source.contract.contractData as any).products[0].smartCutPlan = {
    ...(source.contract.contractData as any).products[0].smartCutPlan,
    totalRequestedLengthM: '16.66666666666667',
    productionPieces: [{ lengthM: '16.66666666666667', quantity: '1' }],
  };
  (source.contract.productGraph!.rows as any)[0].requestedLengthMeters = '16.666666666666666667';
  (source.leaf.sourceSnapshot as any).deliveries[0].products[0].quantity = '16.667';
  (source.contract.contractData as any).deliveries[0].products[0].quantity = '16.66666666666667';

  const version = buildApprovedPricingVersion(source, 1, 'optimizer-100302-residue');
  assert.equal(version.rows[0]?.contractedQuantity, '16.667');
  assert.equal(
    (version.sourceEvidence.quantityNormalizations as any[])[0]
      .compatibility.commercialEquivalences[0].rawDifference,
    '-3.333e-15',
  );
});

test('keeps incomplete or conflicting optimizer-derived quantity evidence fail-closed', () => {
  const cases: readonly [string, (source: ApprovedPricingSource) => void, RegExp][] = [
    ['missing persisted Delivery', source => {
      (source.leaf.sourceSnapshot as any).deliveries = [];
    }, /persisted Delivery evidence is missing/],
    ['partial persisted Delivery', source => {
      (source.leaf.sourceSnapshot as any).deliveries[0].products[0].quantity = '39.99';
    }, /persisted Delivery quantity conflicts/],
    ['duplicate persisted Delivery row', source => {
      const products = (source.leaf.sourceSnapshot as any).deliveries[0].products;
      products.push({ ...products[0], id: 'delivery-product-duplicate' });
    }, /persisted Delivery row is duplicated/],
    ['conflicting wizard copy', source => {
      (source.contract.contractData as any).deliveries[0].products[0].quantity = 39;
    }, /wizard Delivery quantity conflicts/],
    ['incompatible wizard unit', source => {
      (source.contract.contractData as any).deliveries[0].products[0].unit = 'count';
    }, /wizard Delivery identity or unit conflicts/],
    ['conflicting positive invoice quantity', source => {
      (source.leaf.invoiceItems as any)[0] = { ...source.leaf.invoiceItems[0], quantity: '39' };
    }, /invoice quantity conflicts with sealed meters/],
    ['conflicting canonical graph', source => {
      (source.contract.productGraph!.rows as any)[0] = {
        ...source.contract.productGraph!.rows[0], requestedLengthMeters: '41',
      };
    }, /canonical graph quantity conflicts with optimizer plan/],
    ['different after scale-three precision', source => {
      (source.contract.contractData as any).products[0].smartCutPlan.totalRequestedLengthM = '40.0005';
    }, /optimizer quantities conflict/],
  ];

  for (const [label, mutate, expected] of cases) {
    const source = optimizerDerivedSourceFixture();
    mutate(source);
    assert.throws(
      () => buildApprovedPricingVersion(source, 1, `optimizer-derived-conflict-${label}`),
      expected,
      label,
    );
  }
});

test('captures exact raw optimizer conflict evidence without tolerance guessing', () => {
  const source = optimizerDerivedSourceFixture();
  (source.contract.contractData as any).products[0].smartCutPlan.productionPieces[0].quantity = '3';
  assert.throws(
    () => buildApprovedPricingVersion(source, 1, 'optimizer-structured-conflict'),
    (error: unknown) => {
      assert.ok(error instanceof OptimizerQuantityEvidenceConflictError);
      assert.equal(error.evidence?.productRowId, 'row-1');
      assert.equal(error.evidence?.rule, 'CONTRACT_PRODUCT_GRAPH_V1_SCALE_TWO_PERSISTENCE');
      assert.equal(error.evidence?.rawOptimizerQuantity, '40');
      assert.equal(error.evidence?.transformedOptimizerQuantity, '40.000');
      assert.equal(error.evidence?.rawProductionQuantity, '120');
      assert.equal(error.evidence?.transformedProductionQuantity, '120.000');
      assert.equal(error.evidence?.rawCanonicalGraphQuantity, '40');
      assert.equal(error.evidence?.transformedCanonicalGraphQuantity, '40.000');
      assert.equal(error.evidence?.difference, '80');
      assert.equal(error.evidence?.unit, 'meter');
      assert.deepEqual(error.evidence?.rawProductionPieces, [{ lengthM: 40, quantity: '3' }]);
      assert.deepEqual(error.evidence?.rawPersistedDeliveryRows, [{
        deliveryId: 'delivery-1',
        deliveryProductId: 'delivery-product-1',
        rawQuantity: '40',
        transformedQuantity: '40.00',
      }]);
      assert.deepEqual(error.evidence?.comparisonDifferences, [{
        key: 'OPTIMIZER_PRODUCTION_MINUS_OPTIMIZER_TOTAL',
        labelFa: 'اختلاف جمع قطعات تولیدی optimizer با کمیت کل optimizer',
        leftSource: 'OPTIMIZER_PRODUCTION',
        rightSource: 'OPTIMIZER_TOTAL',
        unit: 'meter',
        basis: 'HISTORICAL_TRANSFORMED',
        rule: 'ROUND_HALF_UP_SCALE_THREE',
        leftComparableValue: '120.000',
        rightComparableValue: '40.000',
        value: '80',
      }]);
      assert.match(error.userMessageFa, /مدیر حسابداری.*پروندهٔ بررسی کمیت/);
      assert.doesNotMatch(error.userMessageFa, /optimizer|80/);
      return true;
    },
  );
});

test('captures the exact named difference for graph, persisted Delivery, and invoice conflicts', () => {
  const cases: Array<{
    name: string;
    mutate: (source: ApprovedPricingSource) => void;
    key: string;
    value: string;
    basis: string;
    leftComparableValue: string;
    rightComparableValue: string;
  }> = [
    {
      name: 'Product Graph',
      mutate: source => {
        (source.contract.productGraph!.rows as any)[0].requestedLengthMeters = '41';
      },
      key: 'PRODUCT_GRAPH_MINUS_OPTIMIZER',
      value: '1',
      basis: 'HISTORICAL_TRANSFORMED',
      leftComparableValue: '41.000',
      rightComparableValue: '40.000',
    },
    {
      name: 'persisted Delivery',
      mutate: source => {
        (source.contract.contractData as any).products[0].smartCutPlan.totalRequestedLengthM = '40.005';
        (source.contract.contractData as any).products[0].smartCutPlan.productionPieces[0].lengthM = '40.005';
        (source.contract.productGraph!.rows as any)[0].requestedLengthMeters = '40.005';
        (source.contract.contractData as any).deliveries[0].products[0].quantity = '40.005';
        (source.leaf.sourceSnapshot as any).deliveries[0].products[0].quantity = '40.00';
      },
      key: 'PERSISTED_DELIVERY_MINUS_COMPARABLE_OPTIMIZER',
      value: '-0.01',
      basis: 'HISTORICAL_TRANSFORMED',
      leftComparableValue: '40.00',
      rightComparableValue: '40.01',
    },
    {
      name: 'invoice',
      mutate: source => {
        (source.leaf.invoiceItems as any)[0] = { ...source.leaf.invoiceItems[0], quantity: '39' };
      },
      key: 'INVOICE_MINUS_OPTIMIZER',
      value: '-1',
      basis: 'HISTORICAL_TRANSFORMED',
      leftComparableValue: '39.000',
      rightComparableValue: '40.000',
    },
  ];

  for (const item of cases) {
    const source = optimizerDerivedSourceFixture();
    item.mutate(source);
    assert.throws(
      () => buildApprovedPricingVersion(source, 1, `optimizer-named-difference-${item.name}`),
      (error: unknown) => {
        const evidenceError = asApprovedPricingEvidenceError(error);
        assert.ok(evidenceError, item.name);
        assert.deepEqual(evidenceError.evidence?.comparisonDifferences, [{
          key: item.key,
          labelFa: item.name === 'Product Graph'
            ? 'اختلاف Product Graph با کمیت کل optimizer'
            : item.name === 'persisted Delivery'
              ? 'اختلاف مجموع Delivery با کمیت تبدیل‌شده قابل‌مقایسه'
              : 'اختلاف کمیت پیش‌فاکتور با کمیت کل optimizer',
          leftSource: item.name === 'Product Graph'
            ? 'PRODUCT_GRAPH'
            : item.name === 'persisted Delivery'
              ? 'PERSISTED_DELIVERY_TOTAL'
              : 'INVOICE',
          rightSource: item.name === 'persisted Delivery' ? 'WIZARD_DELIVERY_TOTAL' : 'OPTIMIZER_TOTAL',
          value: item.value,
          unit: 'meter',
          basis: item.basis,
          rule: item.name === 'Product Graph'
            ? 'ROUND_HALF_UP_SCALE_THREE'
            : item.name === 'persisted Delivery'
              ? 'ROUND_HALF_UP_SCALE_TWO_PER_ROW_THEN_SUM'
              : 'ROUND_HALF_UP_SCALE_THREE',
          leftComparableValue: item.leftComparableValue,
          rightComparableValue: item.rightComparableValue,
        }], item.name);
        return true;
      },
    );
  }
});

test('accepts a missing redundant wizard Delivery copy when persisted evidence is complete', () => {
  const source = optimizerDerivedSourceFixture();
  delete (source.contract.contractData as any).deliveries;

  const version = buildApprovedPricingVersion(source, 1, 'optimizer-derived-no-wizard-copy');

  assert.equal(version.rows[0]?.contractedQuantity, '40.000');
  assert.deepEqual((version.sourceEvidence.quantityNormalizations as any[])[0]?.wizardDelivery, { present: false });
});

test('treats an empty legacy wizard Delivery collection as an absent redundant copy', () => {
  const source = optimizerDerivedSourceFixture();
  (source.contract.contractData as any).deliveries = [];

  const version = buildApprovedPricingVersion(source, 1, 'optimizer-derived-empty-wizard-copy');

  assert.equal(version.rows[0]?.contractedQuantity, '40.000');
  assert.deepEqual((version.sourceEvidence.quantityNormalizations as any[])[0]?.wizardDelivery, { present: false });
});

test('rejects ambiguous multi-row persisted conversion when wizard-era row evidence is absent', () => {
  const source = optimizerDerivedSourceFixture();
  delete (source.contract.contractData as any).deliveries;
  const persisted = (source.leaf.sourceSnapshot as any).deliveries[0].products[0];
  persisted.quantity = '20';
  (source.leaf.sourceSnapshot as any).deliveries.push({
    id: 'delivery-2',
    status: 'SCHEDULED',
    products: [{ ...persisted, id: 'delivery-product-2', deliveryId: 'delivery-2', quantity: '20' }],
  });

  assert.throws(
    () => buildApprovedPricingVersion(source, 1, 'optimizer-ambiguous-delivery-conversion'),
    /ambiguous multi-row persisted Delivery conversion/,
  );
});

test('rejects optimizer normalization when producer provenance is not recorded', () => {
  const source = optimizerDerivedSourceFixture();
  source.contract.productGraph!.quantityPolicyProvenance = null;

  assert.throws(
    () => buildApprovedPricingVersion(source, 1, 'optimizer-missing-provenance'),
    (error: unknown) => {
      const evidenceError = asApprovedPricingEvidenceError(error);
      assert.ok(evidenceError);
      assert.match(evidenceError.message, /Unsupported or missing optimizer quantity provenance/);
      assert.equal(evidenceError.evidence?.rule, undefined);
      assert.equal(evidenceError.evidence?.transformedOptimizerQuantity, undefined);
      assert.equal(evidenceError.evidence?.transformedProductionQuantity, undefined);
      assert.equal(evidenceError.evidence?.transformedCanonicalGraphQuantity, undefined);
      assert.equal(evidenceError.evidence?.reportedRoundingPolicy, 'rounding-v1');
      return true;
    },
  );
});

test('normalizes legacy explicit-null no-discount evidence at financial approval', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as any;
  data.discount = null;
  delete data.products[0].meta.isLayer;
  source.leaf.amount = '12500';

  const version = buildApprovedPricingVersion(source, 1, 'legacy-null-no-discount-version');

  assert.equal(version.discountAmount, '0.000000000000');
  assert.equal(version.netAmount, version.grossAmount);
  assert.deepEqual(version.sourceEvidence.discount, {
    enabled: false,
    baseSubtotal: '1000.000000000000',
    percent: '0.000000000000',
    amount: '0.000000000000',
    currency: 'تومان',
    evidenceOrigin: 'LEGACY_WIZARD_NULL',
    selectedBasis: '1000.000000000000',
    selectedAmount: '0.000000000000',
  });
  assert.deepEqual(version.sourceEvidence.discountEligibility, {
    evidenceOrigin: 'LEGACY_WIZARD_MISSING_IS_LAYER_AS_FALSE',
    normalizedNonLayerProductRowIds: ['row-1'],
  });
});

test('keeps malformed legacy discount eligibility fail-closed', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as any;
  data.discount = null;
  data.products[0].meta.isLayer = 'false';
  source.leaf.amount = '12500';

  assert.throws(
    () => buildApprovedPricingVersion(source, 1, 'legacy-malformed-eligibility-version'),
    /discount eligibility evidence is missing/,
  );
});

test('normalizes an absent legacy discount field only when frozen totals reconcile', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as any;
  delete data.discount;
  data.payment.totalContractAmount = '1250';
  source.leaf.amount = '12500';

  const version = buildApprovedPricingVersion(source, 1, 'legacy-absent-no-discount-version');

  assert.equal(version.discountAmount, '0.000000000000');
  assert.deepEqual(version.sourceEvidence.discount, {
    enabled: false,
    baseSubtotal: '1000.000000000000',
    percent: '0.000000000000',
    amount: '0.000000000000',
    currency: 'تومان',
    evidenceOrigin: 'LEGACY_WIZARD_ABSENT_RECONCILED',
    reconciledPayableTotal: '1250.000000000000',
    reconciledGrossTotal: '1250.000000000000',
    selectedBasis: '1000.000000000000',
    selectedAmount: '0.000000000000',
  });
});

test('keeps an unreconciled absent legacy discount field fail-closed', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as any;
  delete data.discount;
  data.payment.totalContractAmount = '1249';
  source.leaf.amount = '12500';

  assert.throws(
    () => buildApprovedPricingVersion(source, 1, 'legacy-absent-conflict-version'),
    /without discount evidence does not reconcile to zero discount/,
  );
});

test('keeps equal legacy totals fail-closed when non-product adjustments could hide a discount', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as any;
  delete data.discount;
  data.payment.totalContractAmount = '1250';
  data.serviceRows = [{ serviceRowId: 'service-1', totalPrice: '100' }];
  data.discountAmount = '100';
  source.leaf.amount = '12500';

  assert.throws(
    () => buildApprovedPricingVersion(source, 1, 'legacy-absent-hidden-discount-version'),
    /conflicting discount or non-product adjustment evidence/,
  );
});

test('keeps malformed legacy adjustment evidence fail-closed', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as any;
  delete data.discount;
  data.payment.totalContractAmount = '1250';
  data.discountAmount = 'unknown';
  source.leaf.amount = '12500';

  assert.throws(
    () => buildApprovedPricingVersion(source, 1, 'legacy-absent-malformed-adjustment-version'),
    /conflicting discount or non-product adjustment evidence/,
  );
});

test('keeps malformed legacy service-row containers and entries fail-closed', () => {
  for (const serviceRows of [
    { totalPrice: '0' },
    [null],
    [{}],
    [{ totalPrice: null }],
    [{ amount: undefined }],
    [{ totalPrice: '' }],
  ]) {
    const source = approvedPricingSourceFixture();
    const data = source.contract.contractData as any;
    delete data.discount;
    data.payment.totalContractAmount = '1250';
    data.serviceRows = serviceRows;
    source.leaf.amount = '12500';

    assert.throws(
      () => buildApprovedPricingVersion(source, 1, 'legacy-malformed-service-row-version'),
      /conflicting discount or non-product adjustment evidence/,
    );
  }
});

test('freezes a zero discount basis for a non-eligible row', () => {
  const source = approvedPricingSourceFixture();
  (source.contract.contractData as any).products[0].meta.isLayer = true;
  (source.contract.contractData as any).discount = {
    enabled: false, baseSubtotal: '0', percent: '0', amount: '0', currency: 'تومان',
  };
  source.leaf.amount = '12500';
  const version = buildApprovedPricingVersion(source, 1, 'non-eligible-version');
  assert.equal(version.rows[0]?.discountEligible, false);
  assert.equal(version.rows[0]?.componentEvidence.discountBasis, '0.000000000000');
});

test('seals an exact toman discount entered within a percentage range', () => {
  const source = approvedPricingSourceFixture();
  (source.contract.contractData as any).discount = {
    ...(source.contract.contractData as any).discount,
    inputMode: 'AMOUNT_TOMAN', amount: '101', percent: '10.100000000001',
  };
  source.leaf.amount = '11490';
  const version = buildApprovedPricingVersion(source, 1, 'amount-discount-version');
  assert.equal(version.discountAmount, '101.000000000000');
  assert.equal(version.netAmount, '1149.000000000000');

  (source.contract.contractData as any).discount.amount = '121';
  assert.throws(() => buildApprovedPricingVersion(source, 1), /toman amount conflicts with approved range/);
});

test('FROM_SELECTED_ITEMS seals only the financially approved subset and allocates its discount', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as any;
  data.discount = {
    ...data.discount, baseSubtotal: '1500', amount: '150',
  };
  data.products.push({
    rowId: 'row-2', productId: 'product-2', productType: 'prepared',
    preparedUnit: 'count', preparedQuantity: '2', quantity: '2', meta: { isLayer: false },
  });
  source.contract.items = [...source.contract.items, {
    id: 'item-2', productId: 'product-2', productRowId: 'row-2', productType: 'prepared',
    quantity: '2', totalPrice: '600',
  }];
  source.contract.currentItems = [...source.contract.currentItems, {
    id: 'item-2', productId: 'product-2', productRowId: 'row-2', productType: 'prepared',
    quantity: '2', totalPrice: '600',
  }];
  source.contract.productGraph = {
    ...source.contract.productGraph!,
    totalAmountToman: '1850',
    rows: [...source.contract.productGraph!.rows, {
      productRowId: 'row-2', catalogProductId: 'product-2', contractualTitle: 'قطعه آماده',
      productType: 'prepared', baseAmountToman: '500', totalAmountToman: '600',
      requestedQuantity: '2', requestedLengthMeters: null, requestedAreaSquareMeters: null,
      operations: [{ id: 'finish-2', kind: 'finishing', amountToman: '100' }],
    }],
  };
  source.leaf.metadata = { mode: 'FROM_SELECTED_ITEMS' };
  source.leaf.invoiceItems = [{
    id: 'invoice-item-2', contractItemId: 'item-2', productId: 'product-2', quantity: '2', totalPrice: '6000',
  }];
  source.leaf.amount = '5500';

  const version = buildApprovedPricingVersion(source, 1, 'selected-version');
  assert.deepEqual(version.rows.map(row => row.contractItemId), ['item-2']);
  assert.equal(version.grossAmount, '600.000000000000');
  assert.equal(version.discountAmount, '50.000000000000');
  assert.equal(version.netAmount, '550.000000000000');

  data.discount.amount = '150.6';
  data.discount.percent = '10.04';
  data.payment.totalContractAmount = '1699';
  data.monetaryRounding = roundContractPayableTotal('1699.4', 'تومان');
  source.leaf.amount = '5498';
  const preciseSubset = buildApprovedPricingVersion(source, 1, 'precise-selected-version');
  assert.equal(preciseSubset.netAmount, '549.800000000000');
  data.serviceRows = [{ id: 'independent-service', totalPrice: '100' }];
  data.payment.totalContractAmount = '1799';
  data.monetaryRounding = roundContractPayableTotal('1799.4', 'تومان');
  const subsetWithService = buildApprovedPricingVersion(source, 1, 'selected-with-service');
  assert.equal(subsetWithService.netAmount, '549.800000000000');
  assert.equal(approvedPricingInvoiceObligation(subsetWithService), '549.800000000000');
  assert.equal((subsetWithService.sourceEvidence.financialApproval as any).payable, undefined);
});

test('financial-record evidence and post-candidate contract edits fail closed', () => {
  const amountConflict = approvedPricingSourceFixture();
  amountConflict.leaf.amount = '11499';
  assert.throws(() => buildApprovedPricingVersion(amountConflict, 1, 'amount-conflict'), /invoice amount conflicts/);

  const invoiceItemConflict = approvedPricingSourceFixture();
  invoiceItemConflict.leaf.invoiceItems = [{ ...invoiceItemConflict.leaf.invoiceItems[0]!, totalPrice: '12499' }];
  assert.throws(() => buildApprovedPricingVersion(invoiceItemConflict, 1, 'item-conflict'), /invoice item total conflicts/);

  const mutableEdit = approvedPricingSourceFixture();
  mutableEdit.contract.currentItems = [{ ...mutableEdit.contract.currentItems[0]!, totalPrice: '1251' }];
  assert.throws(() => buildApprovedPricingVersion(mutableEdit, 1, 'mutable-edit'), /changed after invoice candidate/);

  const manualMode = approvedPricingSourceFixture();
  manualMode.leaf.metadata = { mode: 'MANUAL' };
  assert.throws(() => buildApprovedPricingVersion(manualMode, 1, 'manual'), /cannot produce approved pricing/);
});

test('discount eligibility is explicit and collaboration sale has a valid no-project destination', () => {
  const missingEligibility = approvedPricingSourceFixture();
  delete (missingEligibility.contract.contractData as any).products[0].meta;
  assert.throws(() => buildApprovedPricingVersion(missingEligibility, 1, 'missing-eligibility'), /discount metadata is missing or null/);

  const collaboration = approvedPricingSourceFixture();
  const data = collaboration.contract.contractData as any;
  data.contractKind = 'collaboration';
  data.projectId = '';
  data.project = null;
  const version = buildApprovedPricingVersion(collaboration, 1, 'collaboration');
  assert.equal(version.sourceEvidence.project, null);
  assert.deepEqual(version.sourceEvidence.destination, {
    kind: 'COLLABORATION_SALE', projectId: null, address: null,
  });
});

test('canonical hash is independent of object key insertion order', () => {
  assert.equal(canonicalApprovedPricingHash({ b: 2, a: { d: 4, c: 3 } }), canonicalApprovedPricingHash({ a: { c: 3, d: 4 }, b: 2 }));
});

test('equal commercial content creates distinct immutable version identities', async () => {
  const first = approvedPricingSourceFixture();
  const second = approvedPricingSourceFixture();
  second.leaf = { ...second.leaf, id: 'invoice-approved-2', financiallyApprovedAt: new Date('2026-08-10T08:30:00.000Z') };
  const repository = new MemoryRepository(new Map([[first.leaf.id, first], [second.leaf.id, second]]));
  const one = await sealApprovedPricing(repository, first.leaf.id, () => 'version-1');
  const two = await sealApprovedPricing(repository, second.leaf.id, () => 'version-2');
  assert.equal(one.outcome, 'SEALED');
  assert.equal(two.outcome, 'SEALED');
  assert.equal(two.version.versionNumber, 2);
  assert.notEqual(one.version.id, two.version.id);
  assert.notEqual(one.version.integrityHash, two.version.integrityHash);
});

test('retry and concurrent retry return the one existing version', async () => {
  const source = approvedPricingSourceFixture();
  const repository = new MemoryRepository(new Map([[source.leaf.id, source]]));
  const [first, second] = await Promise.all([
    sealApprovedPricing(repository, source.leaf.id, () => 'one-version'),
    sealApprovedPricing(repository, source.leaf.id, () => 'must-not-be-used'),
  ]);
  assert.deepEqual(new Set([first.outcome, second.outcome]), new Set(['SEALED', 'REPLAYED']));
  assert.equal(repository.versions.length, 1);
  assert.equal(first.version.id, second.version.id);
});

test('invalid leaf fails before any repository mutation', async () => {
  const source = approvedPricingSourceFixture();
  source.leaf = { ...source.leaf, kind: FinancialRecordKind.RECEIVABLE, status: AccountingRecordStatus.POSTED };
  const repository = new MemoryRepository(new Map([[source.leaf.id, source]]));
  await assert.rejects(() => sealApprovedPricing(repository, source.leaf.id), /valid approved invoice leaf/);
  assert.equal(repository.versions.length, 0);
});

test('missing and conflicting evidence fail closed', () => {
  const missingDiscount = approvedPricingSourceFixture();
  delete (missingDiscount.contract.contractData as any).discount;
  assert.throws(() => buildApprovedPricingVersion(missingDiscount, 1, 'v1'), /Legacy contract payable total.*valid decimal/);

  const missingDestination = approvedPricingSourceFixture();
  (missingDestination.contract.contractData as any).project.address = null;
  assert.throws(() => buildApprovedPricingVersion(missingDestination, 1, 'v1'), /destination.*missing or null/);

  const missingCurrencyEvidence = approvedPricingSourceFixture();
  (missingCurrencyEvidence.contract.contractData as any).payment = null;
  assert.throws(() => buildApprovedPricingVersion(missingCurrencyEvidence, 1, 'v1'), /payment evidence.*missing or null/);

  const conflictingProduct = approvedPricingSourceFixture();
  conflictingProduct.contract.productGraph = {
    ...conflictingProduct.contract.productGraph!,
    rows: [{ ...conflictingProduct.contract.productGraph!.rows[0]!, catalogProductId: 'other-product' }],
  };
  assert.throws(() => buildApprovedPricingVersion(conflictingProduct, 1, 'v1'), /product identities conflict/);

  const conflictingComponents = approvedPricingSourceFixture();
  conflictingComponents.contract.productGraph = {
    ...conflictingComponents.contract.productGraph!,
    rows: [{ ...conflictingComponents.contract.productGraph!.rows[0]!, totalAmountToman: '1251' }],
  };
  assert.throws(() => buildApprovedPricingVersion(conflictingComponents, 1, 'v1'), /component evidence conflicts/);

  const conflictingProjectedOperation = approvedPricingSourceFixture();
  conflictingProjectedOperation.contract.productGraph = {
    ...conflictingProjectedOperation.contract.productGraph!,
    rows: [{
      ...conflictingProjectedOperation.contract.productGraph!.rows[0]!,
      pricingComponents: [{
        id: 'base-material', kind: 'base-material', amountToman: '1000',
      }, {
        id: 'tool-1', kind: 'tool', amountToman: '149',
      }, {
        id: 'finish-1', kind: 'finishing', amountToman: '100',
      }],
    } as any],
  };
  assert.throws(
    () => buildApprovedPricingVersion(conflictingProjectedOperation, 1, 'projected-operation-conflict'),
    /attached component evidence conflicts with pricing components/
  );

  const disguisedBase = approvedPricingSourceFixture();
  disguisedBase.contract.productGraph = {
    ...disguisedBase.contract.productGraph!,
    rows: [{
      ...disguisedBase.contract.productGraph!.rows[0]!,
      pricingComponents: [{
        id: 'corrupt-base', kind: 'base-material', amountToman: '1000',
      }, {
        id: 'tool-1', kind: 'tool', amountToman: '150',
      }, {
        id: 'finish-1', kind: 'finishing', amountToman: '100',
      }],
    }],
  };
  assert.throws(
    () => buildApprovedPricingVersion(disguisedBase, 1, 'disguised-base'),
    /canonical base component conflicts/
  );

  const conflictingGraphTotal = approvedPricingSourceFixture();
  conflictingGraphTotal.contract.productGraph = {
    ...conflictingGraphTotal.contract.productGraph!, totalAmountToman: '1251',
  };
  assert.throws(() => buildApprovedPricingVersion(conflictingGraphTotal, 1, 'v1'), /graph total conflicts/);

  const conflictingQuantity = approvedPricingSourceFixture();
  conflictingQuantity.contract.productGraph = {
    ...conflictingQuantity.contract.productGraph!,
    rows: [{ ...conflictingQuantity.contract.productGraph!.rows[0]!, requestedQuantity: '5' }],
  };
  assert.throws(() => buildApprovedPricingVersion(conflictingQuantity, 1, 'v1'), /canonical quantity conflicts/);
});

const explicitZeroMissingEligibilitySource = () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as any;
  delete data.products[0].meta.isLayer;
  data.discount = { enabled: false, amount: 0, percent: 0, currency: 'تومان', baseSubtotal: '0' };
  data.payment.totalContractAmount = '1250';
  source.leaf.amount = '12500';
  return source;
};

test('reconciles explicit zero discount with omitted legacy eligibility and stale basis (100566)', () => {
  const source = explicitZeroMissingEligibilitySource();
  const original = structuredClone(source.contract.contractData);
  const version = buildApprovedPricingVersion(source, 1, 'explicit-zero-recovered');
  assert.equal(version.discountAmount, '0.000000000000');
  assert.equal(version.netAmount, '1250.000000000000');
  assert.equal(version.rows[0]?.discountEligible, true);
  const discount = version.sourceEvidence.discount as Record<string, unknown>;
  assert.equal(discount.baseSubtotal, '1000.000000000000');
  assert.equal(discount.rawBaseSubtotal, '0.000000000000');
  assert.equal(discount.evidenceOrigin, 'LEGACY_WIZARD_EXPLICIT_ZERO_RECONCILED');
  assert.deepEqual((version.sourceEvidence.discountEligibility as Record<string, unknown>).normalizedNonLayerProductRowIds, ['row-1']);
  assert.deepEqual(source.contract.contractData, original);
});

test('explicit-zero eligibility recovery rejects unreconciled totals and conflicting evidence', () => {
  for (const mutate of [
    (data: any) => { data.payment.totalContractAmount = '1200'; },
    (data: any) => { data.discountAmount = '100'; },
    (data: any) => { data.products[0].meta.isLayer = 'false'; },
    (data: any) => { data.products[0].meta.layerInfo = {}; },
    (data: any) => { data.discount.baseSubtotal = '-1'; },
    (data: any) => { data.discount.enabled = true; data.discount.amount = '100'; data.discount.percent = '10'; },
  ]) {
    const source = explicitZeroMissingEligibilitySource();
    mutate(source.contract.contractData);
    assert.throws(() => buildApprovedPricingVersion(source, 1, 'invalid-zero-recovery'));
  }
});

test('explicit zero-discount recovery preserves explicit layer exclusions and selected-item approval', () => {
  const source = explicitZeroMissingEligibilitySource();
  const data = source.contract.contractData as any;
  data.products.push({ ...data.products[0], rowId: 'layer-row', meta: { isLayer: true } });
  source.contract.items = [...source.contract.items, { ...source.contract.items[0]!, id: 'layer-item', productRowId: 'layer-row' }];
  source.contract.currentItems = structuredClone(source.contract.items);
  source.contract.productGraph!.rows = [...source.contract.productGraph!.rows, { ...source.contract.productGraph!.rows[0]!, productRowId: 'layer-row' }];
  source.contract.productGraph!.totalAmountToman = '2500';
  data.payment.totalContractAmount = '2500';
  source.leaf.amount = '25000';
  source.leaf.invoiceItems = [...source.leaf.invoiceItems, { ...source.leaf.invoiceItems[0]!, id: 'layer-invoice-item', contractItemId: 'layer-item' }];
  const full = buildApprovedPricingVersion(source, 1, 'zero-full');
  assert.equal(full.rows[1]?.discountEligible, false);
  assert.equal((full.sourceEvidence.discount as Record<string, unknown>).baseSubtotal, '1000.000000000000');
  source.leaf.metadata = { mode: 'FROM_SELECTED_ITEMS', selectedContractItemIds: ['item-1'] };
  source.leaf.invoiceItems = [source.leaf.invoiceItems[0]!];
  source.leaf.amount = '12500';
  const selected = buildApprovedPricingVersion(source, 1, 'zero-selected');
  assert.equal(selected.rows.length, 1);
  assert.equal(selected.netAmount, '1250.000000000000');
});

const recoverActiveDiscountFixture = (source: ApprovedPricingSource) => {
  const graph = source.contract.productGraph!;
  const recovered = recoverAuditedDiscountEligibility({
    contractData: source.contract.contractData,
    graphRows: graph.rows,
    layerRowIds: [],
    graphAuditCommandId: graph.quantityPolicyProvenance?.graphAuditCommandId ?? null,
  });
  source.contract.contractData = recovered.contractData;
  return recovered;
};

test('recovers omitted eligibility for active discount using audited graph evidence (100579)', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as any;
  delete data.products[0].meta.isLayer;
  const before = structuredClone(data);
  const recovered = recoverActiveDiscountFixture(source);
  const version = buildApprovedPricingVersion(source, 1, 'active-discount-recovered');
  assert.equal(version.discountAmount, '100.000000000000');
  assert.equal(version.netAmount, '1150.000000000000');
  assert.equal(version.rows[0]?.discountEligible, true);
  assert.deepEqual(recovered.assignments, [{ productRowId: 'row-1', rawIsLayer: null,
    sealedIsLayer: false, graphAuditCommandId: 'wizard-save:contract-1:7:graph-result-hash',
    rule: 'AUDITED_CANONICAL_GRAPH_DISCOUNT_ELIGIBILITY_V1' }]);
  assert.deepEqual(data, before);
});

test('audited active-discount recovery rejects absent audit, malformed flags and conflicting identities', () => {
  const initial = approvedPricingSourceFixture();
  const data = initial.contract.contractData as any;
  delete data.products[0].meta.isLayer;
  const input = { contractData: data, graphRows: initial.contract.productGraph!.rows,
    layerRowIds: [], graphAuditCommandId: 'matching-audit' };
  assert.throws(() => recoverAuditedDiscountEligibility({ ...input, graphAuditCommandId: null }), /no matching graph audit/);
  for (const mutate of [
    (product: any) => { product.meta.isLayer = 'false'; },
    (product: any) => { product.meta.layerInfo = {}; },
    (product: any) => { product.productId = 'wrong'; },
    (product: any) => { product.rowId = 'wrong'; },
    (product: any) => { product.productRowId = 'wrong'; },
    (product: any) => { product.meta = null; },
  ]) {
    const snapshot = structuredClone(data);
    mutate(snapshot.products[0]);
    assert.throws(() => recoverAuditedDiscountEligibility({ ...input, contractData: snapshot }));
  }
});

test('active-discount recovery keeps discount basis, amount and approved range validation strict', () => {
  for (const mutate of [
    (data: any) => { data.discount.baseSubtotal = '900'; },
    (data: any) => { data.discount.amount = '99'; },
    (data: any) => { data.discount.maxDiscountPercent = '5'; },
  ]) {
    const source = approvedPricingSourceFixture();
    const data = source.contract.contractData as any;
    delete data.products[0].meta.isLayer;
    mutate(data);
    recoverActiveDiscountFixture(source);
    assert.throws(() => buildApprovedPricingVersion(source, 1, 'bad-discount-evidence'));
  }
});

test('audited recovery identifies omitted layers and rejects contradictory explicit flags', () => {
  const input = { contractData: { products: [
    { rowId: 'main', productId: 'stone', productType: 'stair', meta: {} },
    { rowId: 'layer', productId: 'stone', productType: 'stair', meta: { layerInfo: {} } },
  ] }, graphRows: [
    { productRowId: 'main', catalogProductId: 'stone', productType: 'stair' },
    { productRowId: 'layer', catalogProductId: 'stone', productType: 'stair' },
  ], layerRowIds: ['layer'], graphAuditCommandId: 'matching-audit' };
  const recovered = recoverAuditedDiscountEligibility(input);
  assert.deepEqual(recovered.assignments.map(row => row.sealedIsLayer), [false, true]);
  const conflicting = structuredClone(input.contractData) as any;
  conflicting.products[1].meta.isLayer = false;
  assert.throws(() => recoverAuditedDiscountEligibility({ ...input, contractData: conflicting }), /canonical layer evidence/);
});

test('100579 monetary witnesses reconcile after audited eligibility recovery', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as any;
  delete data.products[0].meta.isLayer;
  data.discount = { enabled: true, amount: '250000', percent: '1.098901098901', baseSubtotal: '22750000',
    maxDiscountPercent: '5.5', rangeId: 'saved-range', appliedAt: '2026-09-28T13:22:44.092Z',
    inputMode: 'AMOUNT_TOMAN', currency: 'تومان' };
  data.payment.totalContractAmount = '26000000';
  source.leaf.amount = '260000000';
  source.leaf.invoiceItems = [{ ...source.leaf.invoiceItems[0]!, totalPrice: '262500000' }];
  source.contract.items = [{ ...source.contract.items[0]!, totalPrice: '26250000' }];
  source.contract.currentItems = structuredClone(source.contract.items);
  source.contract.productGraph!.totalAmountToman = '26250000';
  source.contract.productGraph!.rows = [{ ...source.contract.productGraph!.rows[0]!, baseAmountToman: '22750000',
    totalAmountToman: '26250000', operations: [{ id: 'tool', kind: 'tool', amountToman: '3500000' }] }];
  recoverActiveDiscountFixture(source);
  const version = buildApprovedPricingVersion(source, 1, '100579-witnesses');
  assert.equal(version.netAmount, '26000000.000000000000');
  assert.equal(version.discountAmount, '250000.000000000000');
});

test('current contract write normalization prevents omitted eligibility without changing discounts or layers', () => {
  const data = { discount: { enabled: true, amount: 250000 }, products: [
    { productType: 'longitudinal', meta: {} },
    { productType: 'stair', meta: { isLayer: true, layerInfo: {} } },
    { productType: 'stair', meta: { layerInfo: {} } },
    { productType: 'longitudinal', meta: { isLayer: 'false' } },
  ] };
  const original = structuredClone(data);
  const normalized = normalizeCurrentContractDiscountEligibilityEvidence(data) as typeof data;
  assert.equal((normalized.products[0]!.meta as any).isLayer, false);
  assert.equal(normalized.products[1]!.meta.isLayer, true);
  assert.equal(normalized.products[2]!.meta.isLayer, undefined);
  assert.equal(normalized.products[3]!.meta.isLayer, 'false');
  assert.deepEqual(normalized.discount, data.discount);
  assert.deepEqual(data, original);
});

test('audited active-discount recovery preserves selected-item discount allocation', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as any;
  delete data.products[0].meta.isLayer;
  data.products.push({ ...data.products[0], rowId: 'row-2', meta: {} });
  source.contract.items = [...source.contract.items, { ...source.contract.items[0]!, id: 'item-2', productRowId: 'row-2' }];
  source.contract.currentItems = structuredClone(source.contract.items);
  source.contract.productGraph!.rows = [...source.contract.productGraph!.rows,
    { ...source.contract.productGraph!.rows[0]!, productRowId: 'row-2' }];
  source.contract.productGraph!.totalAmountToman = '2500';
  data.discount.baseSubtotal = '2000'; data.discount.amount = '200';
  source.leaf.metadata = { mode: 'FROM_SELECTED_ITEMS', selectedContractItemIds: ['item-1'] };
  recoverActiveDiscountFixture(source);
  const version = buildApprovedPricingVersion(source, 1, 'active-selected');
  assert.equal(version.rows.length, 1);
  assert.equal(version.discountAmount, '100.000000000000');
  assert.equal(version.netAmount, '1150.000000000000');
});

test('current full approvals seal independent service shares separately from the approved product amount', () => {
  const source = approvedPricingSourceFixture();
  const data = source.contract.contractData as Record<string, any>;
  data.discount = { enabled: false, baseSubtotal: '1000', percent: '0', amount: '0', currency: 'تومان' };
  data.serviceRows = [{ id: 'cutting', title: 'برش مستقل', totalPrice: '1500000' }];
  data.payment.totalContractAmount = '1501250';
  data.monetaryRounding = roundContractPayableTotal('1501250', 'تومان', true);
  source.leaf.amount = '15012500';
  const version = buildApprovedPricingVersion(source, 1, 'independent-cumulative');
  const billing = version.sourceEvidence.billing as { serviceTarget: string }[];
  assert.equal(billing.reduce((sum, row) => sum.plus(row.serviceTarget), new Prisma.Decimal(version.netAmount)).toFixed(),
    new Prisma.Decimal(approvedPricingInvoiceObligation(version)).toFixed());
  assert.equal(billing[0].serviceTarget, '1500000');
});
