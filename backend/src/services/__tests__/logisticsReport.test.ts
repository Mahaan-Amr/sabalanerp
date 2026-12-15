import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { groupLogisticsReportContracts, readLogisticsReport } from '../logisticsReport';
import { canReadLogisticsReport } from '../logisticsReportAccess';
import { shipmentQuantityEvidenceIntegrityHash } from '../shipmentQuantityProjectionStore';
import type { ShipmentQuantityEvidence } from '../shipmentQuantityProjection';
import { logisticsReportPdfOptions, renderLogisticsReportPdf } from '../../utils/logisticsReportPdf';
import { getPrintTemplateLogoDataUri } from '../../utils/printTemplate';

const signedAt = new Date('2026-10-04T10:00:00Z');
const exitAt = new Date('2026-10-06T21:15:00Z'); // October 7 in Tehran
const product = { code: '120', namePersian: 'تراورتن & کرم', stoneTypeCode: 'TR', stoneTypeNamePersian: 'تراورتن', mineCode: 'Y', mineNamePersian: 'یزد' };
const sale = {
  id: 'a', contractNumber: '1050', customer: { firstName: 'علی', lastName: 'رضایی' }, wonCrmPotentialProject: { title: 'پروژه یک' },
  status: 'SIGNED', commercialFlowVersion: 1, commercialRevision: 4, salesApprovalRevision: 4, customerAcceptanceRevision: 4,
  isInactive: false, signedAt, createdAt: signedAt, contractData: { products: [{ rowId: 'row', quantity: '100', unit: 'squareMeter' }] },
  logisticsLoadingLines: [],
  items: [{ id: 'item', productId: 'stone', productRowId: 'row', productType: 'slab', quantity: new Prisma.Decimal(100), product }],
};

function event(kind: ShipmentQuantityEvidence['kind'], quantity: string, effectiveAt: Date) {
  const fact: ShipmentQuantityEvidence = {
    id: kind, contractId: sale.id, contractItemId: 'item', productRowId: 'row', unit: 'squareMeter',
    kind, quantity, effectiveAt: effectiveAt.toISOString(), recordedAt: effectiveAt.toISOString(), sourceType: kind,
    sourceId: kind, sourceVersion: 1, integrityHash: '',
    metadata: kind === 'PHYSICAL_EXIT' ? { loadingId: 'load', waybillId: 'waybill' } : {},
  };
  return { ...fact, effectiveAt, recordedAt: effectiveAt, integrityHash: shipmentQuantityEvidenceIntegrityHash(fact) };
}

function fixture(corrupt = false) {
  const exit = event('PHYSICAL_EXIT', '40.000', exitAt);
  if (corrupt) exit.integrityHash = 'bad';
  const empty = { findMany: async () => [] };
  return {
    salesContract: { findMany: async () => [sale] },
    partnerSaleCase: empty,
    accountingFinancialRecord: empty,
    shipmentQuantityEvidence: { findMany: async () => [event('ALLOCATION_FINALIZED', '60.000', signedAt), exit] },
    shipmentQuantityProjection: empty,
    contractApprovedPricingVersion: empty,
    logisticsLoadingLine: empty,
    logisticsLoading: { findMany: async () => [{ id: 'load', loadingNumber: '200', driverSnapshot: {} }] },
    accountingDispatchWaybill: { findMany: async () => [{ id: 'waybill', number: 87n, candidate: { allocationRevision: { snapshot: {
      queueTurn: { admissionSnapshot: { driver: { firstName: 'حسن', lastName: 'احمدی' } } },
    } } } }] },
  } as unknown as Prisma.TransactionClient;
}

test('reports outstanding commercial quantity independently of reservation and Tehran exit-date filters', async () => {
  const db = fixture();
  const report = await readLogisticsReport(db, { q: 'تراورتن ۱۰۵۰', status: 'partial', from: '2026-10-07', to: '2026-10-07' });
  assert.equal(report.contractCount, 1);
  assert.deepEqual(report.rows.map(row => [row.contracted, row.shipped, row.remaining, row.reserved, row.unallocated, row.periodShipped]),
    [['100.000', '40.000', '60.000', '20.000', '40.000', '40.000']]);
  assert.equal(report.rows[0].contract.financialPending, true);
  assert.equal(report.byProduct[0].remaining, '60.000');
  assert.equal((await readLogisticsReport(db, { product: '12' })).rows.length, 0);
  const dayBefore = await readLogisticsReport(db, { from: '2026-10-06', to: '2026-10-06' }, 'sale:a');
  assert.equal(dayBefore.rows[0].periodShipped, '0.000');
  assert.equal(dayBefore.rows[0].remaining, '60.000');
  assert.deepEqual(dayBefore.rows[0].movements, []);
  const detail = await readLogisticsReport(db, {}, 'sale:a');
  assert.equal(detail.rows[0].movements?.[0].driver, 'حسن احمدی');
  assert.match(renderLogisticsReportPdf(detail, true), /حسن احمدی/);
  assert.match(renderLogisticsReportPdf(report, false), /تراورتن &amp; کرم/);
  for (const [view, contractDetail] of [[report, false], [detail, true]] as const) {
    const options = logisticsReportPdfOptions(view, contractDetail);
    assert.ok(getPrintTemplateLogoDataUri().startsWith('data:image/jpeg;base64,'));
    assert.ok(options.headerTemplate.includes(getPrintTemplateLogoDataUri()));
    assert.match(options.headerTemplate, /class="pageNumber"/);
    assert.equal(options.margin.top, '34mm');
  }
});

test('missing verified quantity stays visible without creating a zero or complete subtotal', async () => {
  const report = await readLogisticsReport(fixture(true), { status: 'review' });
  assert.equal(report.reviewCount, 1);
  assert.equal(report.rows[0].remaining, null);
  assert.equal(report.byStone[0].remaining, null);
});

test('mine is visible and searchable, lightweight views do not load unrelated sections', async () => {
  const db = fixture();
  const summary = await readLogisticsReport(db, { q: 'یزد', mineKey: 'code:Y' }, undefined, 'stone');
  assert.equal(summary.byStone[0].mineName, 'یزد');
  assert.deepEqual(summary.byProduct, []);
  assert.equal((await readLogisticsReport(db, { mineKey: 'code:OTHER' }, undefined, 'stone')).rows.length, 0);
  const items = await readLogisticsReport(db, {}, 'sale:a', 'items');
  assert.equal(items.rows[0].movements, undefined);
  const history = await readLogisticsReport(db, {}, 'sale:a', 'history');
  assert.equal(history.rows[0].movements?.[0].driver, 'حسن احمدی');
});

test('one contract row keeps different units separate and never presents a partial unit total as complete', async () => {
  const [row] = (await readLogisticsReport(fixture(), {})).rows;
  const [contract] = groupLogisticsReportContracts([
    row, { ...row, id: 'matching-item', remaining: '12.125' },
    { ...row, id: 'another-unit', unit: 'meter', remaining: '7.000' },
    { ...row, id: 'unknown', unit: 'meter', remaining: null, health: 'review' },
  ], {});
  assert.equal(contract.contract.key, row.contract.key);
  assert.deepEqual(contract.amounts.map(({ unit, remaining }) => [unit, remaining]), [
    ['meter', null], ['squareMeter', '72.125'],
  ]);
});

test('generic logistics manager cannot read the report unless explicitly assigned company management', async () => {
  const actor = { id: 'manager', role: 'MANAGER' };
  const lookup = (result: unknown) => ({ findFirst: async () => result });
  const database = {
    hrBusinessAuthorityGrant: lookup(null), hrNamedResponsibility: lookup(null), hrHiringAuthority: lookup(null),
  };
  assert.equal(await canReadLogisticsReport(database as unknown as Prisma.TransactionClient, actor), false);
  assert.equal(await canReadLogisticsReport(database as unknown as Prisma.TransactionClient, { ...actor, role: 'ADMIN' }), true);
  const companyDb = { ...database, hrNamedResponsibility: lookup({ id: 'explicit' }) };
  assert.equal(await canReadLogisticsReport(companyDb as unknown as Prisma.TransactionClient, actor), true);
});
