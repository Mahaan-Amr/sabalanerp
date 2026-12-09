import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { readSalesProductPriceHistory, searchSalesProductPriceHistoryProducts } from '../salesProductPriceHistory';

test('price history keeps actual saved line rates across the whole authorized result', async () => {
  const url = new URL(process.env.DATABASE_URL || '');
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.port, '55432');
  assert.equal(url.pathname, '/sabalanerp');
  const id = 'price-history-' + randomUUID();
  const sellerId = id + '-seller';
  const filter = { from: '2026-03-21', to: '2026-03-21', productId: id };
  const access = { userId: id, role: 'MANAGER', departmentId: id, canManage: true, canCompany: false, canOpenSalesSource: true };
  const rollback = new Error('roll back fixture');
  await assert.rejects(prisma.$transaction(async tx => {
    await tx.department.create({ data: { id, name: id, namePersian: id } });
    for (const userId of [id, sellerId]) {
      await tx.user.create({ data: { id: userId, username: userId, email: userId + '@example.invalid', firstName: 'Sales',
        lastName: userId === sellerId ? 'Credited' : 'Manager', password: 'no-login', role: 'MANAGER', departmentId: id } });
      await tx.workspacePermission.create({ data: { userId, workspace: 'sales', permissionLevel: 'admin' } });
    }
    await tx.crmCustomer.create({ data: { id, firstName: 'Test', lastName: 'Buyer', ownerUserId: id } });
    await tx.product.create({ data: {
      id, code: id, name: 'Stone', namePersian: 'سنگ آزمایشی', cuttingDimensionCode: 'a', cuttingDimensionName: 'A',
      cuttingDimensionNamePersian: 'A', stoneTypeCode: 'a', stoneTypeName: 'A', stoneTypeNamePersian: 'A', widthCode: 'a',
      widthValue: 20, widthName: 'A', thicknessCode: 'a', thicknessValue: 2, thicknessName: 'A', mineCode: 'a',
      mineName: 'A', mineNamePersian: 'A', finishCode: 'a', finishName: 'A', finishNamePersian: 'A', colorCode: 'a',
      colorName: 'A', colorNamePersian: 'A', qualityCode: 'a', qualityName: 'A', qualityNamePersian: 'A', basePrice: 89000,
    } });
    async function seed(suffix: string, rate: string | null, settings: {
      stamp?: Date | null; status?: 'SIGNED' | 'CANCELLED'; partnerKind?: string; type?: string;
      catalogProductId?: string; currency?: string; legacyRate?: string; paidRemainder?: boolean;
      savedProducts?: Prisma.InputJsonArray; withoutGraph?: boolean; itemRowId?: null; duplicateItem?: boolean;
    } = {}) {
      const key = id + '-' + suffix;
      const stamp = settings.stamp === undefined ? new Date('2026-03-20T20:30:00Z') : settings.stamp;
      const type = settings.type ?? 'longitudinal';
      const commercial = { ...(rate === null ? {} : { baseRateToman: rate }),
        ...(settings.paidRemainder && { calculationSnapshot: { materialPricing: { reason: 'paid-in-source-product' } } }),
        legacySnapshot: { pricePerSquareMeter: settings.legacyRate ?? '8000', preparedUnit: 'count' } };
      const row = { catalogProductId: settings.catalogProductId ?? id, productRowId: key, productType: type, commercial };
      const integrityHash = 'sha256-v1:' + 'a'.repeat(64);
      if (settings.partnerKind) {
        await tx.partnerProfile.create({ data: { id: key, userId: sellerId, state: 'ACTIVE' } });
        await tx.partnerCommercialAccount.create({ data: { id: key, profileId: key } });
        await tx.partnerSaleCase.create({ data: { id: key, caseNumber: key + '-case-number', profileId: key, customerId: id,
          internalRecordId: key + '-internal', customerContractId: key, headRevision: 1, integrityHash } });
        await tx.partnerCaseRevision.create({ data: { caseId: key, revision: 1, integrityHash, graphHash: integrityHash,
          graph: { rows: [row] }, partySnapshots: {}, wholesaleEnvelope: {}, retailEnvelope: {}, paymentEvidence: {}, customerContent: {},
          internalProjection: {}, customerProjection: {}, actorId: id, commandId: key } });
        await tx.sabalanToPartnerSaleRecord.create({ data: { id: key + '-internal', caseId: key, recordNumber: key + '-internal-number',
          commercialAccountId: key, expectedRevision: 1, integrityHash } });
      }
      await tx.salesContract.create({ data: {
        id: key, contractNumber: key, title: 'test', titlePersian: 'test', content: 'test',
        status: settings.status ?? 'SIGNED', commercialFlowVersion: settings.partnerKind ? 2 : 1, partnerKind: settings.partnerKind,
        ...(settings.partnerKind && { partnerCaseId: key, partnerRevision: 1, partnerIntegrityHash: integrityHash }),
        customerId: id, departmentId: id, createdBy: id, responsibleSellerId: id, realizedSellerId: sellerId,
        realizedAt: stamp, currency: settings.currency ?? 'تومان',
        ...(settings.savedProducts && { contractData: { products: settings.savedProducts } }),
        ...(!settings.partnerKind && !settings.withoutGraph && { productGraphState: { create: { schemaVersion: 1, revision: 1,
          graph: { rows: [row] }, policySnapshot: {}, inputHash: 'test', resultHash: 'test', totalAmountToman: 42100 } } }),
        ...(!settings.partnerKind && { items: { create: [
          { id: key, productId: id, productRowId: settings.itemRowId === null ? null : key, productType: type,
            quantity: 3, unitPrice: 44444, totalPrice: 99999 },
          ...(settings.duplicateItem ? [{ id: key + '-duplicate', productId: id, productRowId: null, productType: type,
            quantity: 1, unitPrice: 55555, totalPrice: 55555 }] : []),
        ] } }),
      } });
    }
    await seed('a', '800');
    await seed('b', '800');
    await seed('c', null, { currency: 'ریال' });
    await seed('zero', '0');
    await seed('paid-remainder', '0', { paidRemainder: true });
    await seed('pending', '800', { stamp: null });
    await seed('cancelled', '800', { status: 'CANCELLED' });
    await seed('outside', '800', { stamp: new Date('2026-03-20T20:29:59.999Z') });
    await seed('partner', '800', { partnerKind: 'PARTNER_CUSTOMER' });
    await seed('non-area', '800', { type: 'prepared' });
    await seed('wrong-product', '800', { catalogProductId: sellerId });
    const first = await readSalesProductPriceHistory(access, { ...filter, sellerId }, { page: 1, pageSize: 1 }, tx);
    assert.doesNotThrow(() => JSON.stringify(first));
    assert.equal(first.page, 1);
    assert.deepEqual(first.distribution, [
      { minRate: '0', maxRate: '0', count: 1 }, { minRate: '800', maxRate: '800', count: 3 },
    ]);
    assert.deepEqual([first.total, first.totalPages, first.rows.length], [4, 4, 1]);
    assert.deepEqual([first.rows[0].baseRateToman, first.rows[0].customer, first.rows[0].sellerName, first.rows[0].canOpenSource],
      ['800', 'Test Buyer', 'Sales Credited', true]);
    assert.equal(new Date(first.rows[0].soldAt).toISOString(), '2026-03-20T20:30:00.000Z');
    await tx.featurePermission.create({ data: { userId: id, workspace: 'sales', feature: 'sales_contracts_view', permissionLevel: 'none' } });
    const disabled = await readSalesProductPriceHistory(access, filter, { page: 1, pageSize: 1 }, tx);
    assert.deepEqual([disabled.total, disabled.rows[0].canOpenSource], [4, false]);
    await tx.featurePermission.deleteMany({ where: { userId: id } });
    const partner = await readSalesProductPriceHistory({ ...access, userId: sellerId }, filter, { page: 1, pageSize: 1 }, tx);
    assert.deepEqual([partner.total, partner.rows[0].canOpenSource], [4, false]);
    const exact = await readSalesProductPriceHistory(access, { ...filter, minRate: '800', maxRate: '800' }, { page: 3, pageSize: 1 }, tx);
    assert.deepEqual([exact.total, exact.rows[0].baseRateToman], [3, '800']);
    const wrongSeller = await readSalesProductPriceHistory(access, { ...filter, sellerId: id }, { page: 1, pageSize: 1 }, tx);
    assert.equal(wrongSeller.total, 0);
    const foreign = { ...access, departmentId: 'other', userId: 'other', canManage: false };
    assert.equal((await readSalesProductPriceHistory(foreign, filter, { page: 1, pageSize: 1 }, tx)).total, 0);
    assert.deepEqual((await searchSalesProductPriceHistoryProducts(access, { ...filter, search: 'سنگ' }, tx)).products,
      [{ id, code: id, name: 'سنگ آزمایشی' }]);
    assert.deepEqual((await searchSalesProductPriceHistoryProducts(foreign, { ...filter, search: 'سنگ' }, tx)).products, []);
    for (let rate = 1; rate <= 25; rate++) await seed('varied-' + rate, String(rate));
    const grouped = await readSalesProductPriceHistory(access, filter, { page: 2, pageSize: 1 }, tx);
    assert.ok(grouped.grouped);
    assert.ok(grouped.distribution.length <= 12);
    assert.equal(grouped.distribution.reduce((sum, band) => sum + band.count, 0), 29);
    assert.deepEqual(grouped.distribution.at(-1), { minRate: '800', maxRate: '800', count: 3 });
    const saved = { productId: id, pricePerSquareMeter: '12345.6', currency: 'ریال' };
    await seed('legacy-row', null, { withoutGraph: true, savedProducts: [{ ...saved, rowId: id + '-legacy-row' }] });
    await seed('legacy-product', null, { withoutGraph: true, itemRowId: null, type: 'prepared',
      savedProducts: [{ id, preparedUnit: 'متر مربع', currency: 'تومان', pricePerSquareMeter: '1234.560' }] });
    await seed('legacy-ambiguous', null, { withoutGraph: true, savedProducts: [saved, saved] });
    await seed('legacy-duplicate-items', null, { withoutGraph: true, duplicateItem: true, savedProducts: [saved] });
    await seed('legacy-conflicting', null, { withoutGraph: true,
      savedProducts: [{ ...saved, rowId: id + '-legacy-conflicting', productRowId: 'other' }] });
    await seed('legacy-unmatched', null, { withoutGraph: true, savedProducts: [{ ...saved, rowId: 'other' }] });
    await seed('graph-legacy-item', '1234.56', { itemRowId: null, savedProducts: [{ ...saved, pricePerSquareMeter: '32000' }] });
    await seed('graph-ambiguous-legacy-item', '1234.56', { itemRowId: null, duplicateItem: true, savedProducts: [saved] });
    await seed('canonical-with-legacy', '700', { savedProducts: [{ ...saved, rowId: id + '-canonical-with-legacy' }] });
    await seed('paid-remainder-with-legacy', null, { paidRemainder: true,
      savedProducts: [{ ...saved, rowId: id + '-paid-remainder-with-legacy' }] });
    const legacy = await readSalesProductPriceHistory(access, { ...filter, minRate: '1234.56' }, { page: 1, pageSize: 10 }, tx);
    assert.deepEqual(legacy.rows.map(row => [row.id, row.baseRateToman]), [
      [id + '-graph-legacy-item', '1234.56'], [id + '-legacy-product', '1234.56'], [id + '-legacy-row', '1234.56'],
    ]);
    assert.deepEqual(legacy.distribution, [{ minRate: '1234.56', maxRate: '1234.56', count: 3 }]);
    throw rollback;
  }, { timeout: 20_000 }), error => error === rollback);
});
