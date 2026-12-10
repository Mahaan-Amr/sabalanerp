import assert from 'node:assert/strict';
import test from 'node:test';
import { Prisma } from '@prisma/client';
import { readCustomerBuyerItems } from '../customerBuyerItems';

test('buyer items retain repeat purchases in different contract states and compare only stone prices', async () => {
  const product = { namePersian: 'نام کاتالوگ' };
  const contractData = { products: [
    { rowId: 'row-1', stoneName: 'نام قرارداد', productType: 'longitudinal', length: 250, lengthUnit: 'cm',
      quantity: 4, squareMeters: '3.25', currency: 'IRR', pricePerSquareMeter: '367.5' },
  ] };
  const base = {
    createdAt: new Date('2026-11-25T08:00:00Z'), currency: 'ریال', commercialFlowVersion: 0,
    isInactive: false, productGraphState: null,
  };
  const rows = [
    { ...base, id: 'draft', status: 'DRAFT', contractNumber: '100', contractData,
      items: [{ id: 'draft-item', productRowId: 'row-1', productId: 'same-stone', product,
        quantity: new Prisma.Decimal(4), isMandatory: true, mandatoryPercentage: new Prisma.Decimal(20),
        originalTotalPrice: new Prisma.Decimal(1000), totalPrice: new Prisma.Decimal(1500) }] },
    { ...base, id: 'cancelled', status: 'CANCELLED', contractNumber: '99',
      contractData: { products: [{ rowId: 'row-2', unit: 'squareMeter' }] },
      items: [{ id: 'cancelled-item', productRowId: 'row-2', productId: 'same-stone', product,
        quantity: new Prisma.Decimal('7.5'), isMandatory: false, mandatoryPercentage: null,
        originalTotalPrice: null, totalPrice: new Prisma.Decimal(1100) }] },
  ];
  const tx = { salesContract: { findMany: async (args: Prisma.SalesContractFindManyArgs) => {
    assert.equal(args.where?.customerId, 'customer');
    assert.equal(args.where?.status, undefined);
    assert.deepEqual(args.select?.items && typeof args.select.items === 'object' && args.select.items.where, { retiredAt: null });
    return rows;
  } } } as unknown as Prisma.TransactionClient;
  const result = await readCustomerBuyerItems(tx, {
    customerId: 'customer', actor: { id: 'viewer', role: 'ADMIN' }, includeOrdinary: true, correlationId: 'test',
  });

  assert.deepEqual(result.map(row => [row.id, row.productKey, row.contract.status]), [
    ['draft-item', 'same-stone', 'DRAFT'], ['cancelled-item', 'same-stone', 'CANCELLED'],
  ]);
  assert.deepEqual([result[0].name, result[0].squareMeters, result[0].linearMeters, result[0].pieceCount],
    ['نام قرارداد', '3.25', '10', '4']);
  assert.deepEqual([result[0].beforeToman, result[0].afterToman, result[0].totalToman], ['100', '120', '150']);
  assert.equal(result[0].baseRatePerSquareMeterToman, '36.75');
  assert.equal(result[1].baseRatePerSquareMeterToman, null);
  assert.deepEqual([result[1].squareMeters, result[1].linearMeters, result[1].pieceCount, result[1].beforeToman],
    ['7.5', null, null, null]);
});

test('buyer items identify the contract project and preserve each saved requested width', async () => {
  const product = { namePersian: 'سنگ عرض ۴۰' };
  const items = ['graph', 'legacy', 'cut', 'stock-only'].map(id => ({
    id, productRowId: id, productId: 'stone', product, productType: 'longitudinal',
    quantity: 1, unitPrice: 1, totalPrice: 1, isMandatory: false,
  }));
  const base = {
    createdAt: new Date('2026-11-25T08:00:00Z'), currency: 'تومان', commercialFlowVersion: 0,
    isInactive: false, status: 'DRAFT', partnerKind: null, productGraphState: null,
  };
  const contracts = [
    { ...base, id: 'contract-with-snapshot', contractNumber: '100', contractData: {
      projectId: 'renamed-project', project: { projectName: 'پروژه زمان قرارداد' }, products: [
        { rowId: 'graph', width: 40, widthUnit: 'cm' },
        { rowId: 'legacy', width: '21.5', widthUnit: 'cm' },
        { rowId: 'cut', productType: 'longitudinal', width: 40, widthUnit: 'cm', smartCutDerivedQuantity: true,
          smartCutPlan: { derivedQuantity: true, totalRequestedLengthM: '3', requestedWidthCm: '12' } },
        { rowId: 'stock-only', originalWidth: 40 },
      ],
    }, productGraphState: { graph: { rows: [{ productRowId: 'graph', commercial: { requestedWidthMeters: '0.16' } }] } }, items },
    { ...base, id: 'linked-contract', contractNumber: '101', contractData: { projectId: 'legacy-project' }, items: [items[3]] },
    { ...base, id: 'other-customer-link', contractNumber: '102', contractData: { projectId: 'unrelated-project' }, items: [items[3]] },
  ];
  const tx = {
    salesContract: { findMany: async () => contracts },
    projectAddress: { findMany: async ({ where }: Prisma.ProjectAddressFindManyArgs) => {
      assert.equal(where?.customerId, 'customer');
      assert.deepEqual(where?.id, { in: ['legacy-project', 'unrelated-project'] });
      return [{ id: 'legacy-project', projectName: 'پروژه قدیمی' }];
    } },
  } as unknown as Prisma.TransactionClient;
  const rows = await readCustomerBuyerItems(tx, {
    customerId: 'customer', actor: { id: 'viewer', role: 'ADMIN' }, includeOrdinary: true, correlationId: 'test',
  });

  assert.deepEqual(rows.map(row => [row.contract.id, row.contract.projectName, row.requestedWidthMeters]), [
    ['contract-with-snapshot', 'پروژه زمان قرارداد', '0.16'],
    ['contract-with-snapshot', 'پروژه زمان قرارداد', '0.215'],
    ['contract-with-snapshot', 'پروژه زمان قرارداد', '0.12'],
    ['contract-with-snapshot', 'پروژه زمان قرارداد', null],
    ['linked-contract', 'پروژه قدیمی', null],
    ['other-customer-link', null, null],
  ]);
});

test('buyer items restore saved legacy widths when the catalog match identifies the correct row', async () => {
  const contracts = [
    { id: 'legacy-null', productRowId: null, productType: 'longitudinal', snapshot: { rowId: 'snapshot-row', width: '21.5' } },
    { id: 'conflicting-row', productRowId: 'retained-row', productType: 'longitudinal', snapshot: { rowId: 'other-row', width: 35 } },
    { id: 'catalog-id-only', productRowId: 'relational-row', productType: 'longitudinal', snapshot: { id: 'stone', width: 28 } },
    { id: 'slab', productRowId: 'saved-row', productType: 'slab', snapshot: { rowId: 'saved-row', width: '175' } },
    { id: 'stair', productRowId: 'saved-row', productType: 'stair', snapshot: { rowId: 'saved-row', width: 30 } },
    { id: 'cut-without-width', productRowId: 'saved-row', productType: 'longitudinal', snapshot: {
      rowId: 'saved-row', width: '19.5', smartCutDerivedQuantity: true,
      smartCutPlan: { derivedQuantity: true, totalRequestedLengthM: '3' },
    } },
  ].map(({ id, productRowId, productType, snapshot }) => ({
    id, contractNumber: '100', status: 'DRAFT', createdAt: new Date('2026-11-25T08:00:00Z'),
    currency: 'تومان', commercialFlowVersion: 0, isInactive: false, productGraphState: null,
    contractData: { products: [{ productId: 'stone', ...snapshot }] },
    items: [{ id, productRowId, productId: 'stone', productType, product: { namePersian: 'سنگ' },
      quantity: 1, unitPrice: 1, totalPrice: 1, isMandatory: false }],
  }));
  const tx = { salesContract: { findMany: async () => contracts } } as unknown as Prisma.TransactionClient;
  const rows = await readCustomerBuyerItems(tx, {
    customerId: 'customer', actor: { id: 'viewer', role: 'ADMIN' }, includeOrdinary: true, correlationId: 'test',
  });

  assert.deepEqual(rows.map(row => [row.id, row.requestedWidthMeters]), [
    ['legacy-null', '0.215'],
    ['conflicting-row', null],
    ['catalog-id-only', '0.28'],
    ['slab', '1.75'],
    ['stair', '0.3'],
    ['cut-without-width', '0.195'],
  ]);
});
