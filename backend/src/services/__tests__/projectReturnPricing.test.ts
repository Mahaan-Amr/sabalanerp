import assert from 'node:assert/strict';
import test from 'node:test';
import type { Prisma } from '@prisma/client';
import { renderProjectReturnInvoice } from '../../documents/projectReturn/projectReturnInvoicePdf';
import { projectReturnPricing } from '../projectReturnPricing';
import { directProjectReturnServiceRates } from '../projectReturnServiceRates';

test('a project return prints five stone and service pairs and reconciles the full return amount', async () => {
  const serviceRates = await directProjectReturnServiceRates({} as Prisma.TransactionClient, {
    tools: [{ name: 'پرداخت اسکراچ عرض ۴۰', pricePerMeter: 300000 }],
  }, 'IRT');
  const source = { financialRecordId: 'approved', financialLineId: 'line' };
  const input = {
    unit: 'meter', effectiveWidthMeters: '0.4', allocatedQuantity: '63', rate: '15600000',
    healthyCalculation: { rows: [['1.6', '3'], ['1.4', '13'], ['1.2', '15'], ['1', '11'], ['1.1', '10']]
      .map(([length, pieceCount]) => ({ length, pieceCount })), pieceCount: '52' },
    candidates: [{ ...source, originalInvoicedQuantity: '64', mandatory: [{ percent: '20' }], serviceRates }],
    rows: [{ ...source, quantity: '63' }], complete: true, legacy: false,
  };
  const pricing = projectReturnPricing(input);
  assert.equal(pricing.amount, '582120000');
  assert.deepEqual(pricing.lines.map(row => [row.length, row.count, row.quantity, row.amount, row.services[0].quantity, row.services[0].amount]), [
    ['1.6', '3', '1.92', '29952000', '4.8', '14400000'],
    ['1.4', '13', '7.28', '113568000', '18.2', '54600000'],
    ['1.2', '15', '7.2', '112320000', '18', '54000000'],
    ['1', '11', '4.4', '68640000', '11', '33000000'],
    ['1.1', '10', '4.4', '68640000', '11', '33000000'],
  ]);
  const html = renderProjectReturnInvoice({
    number: 'QA-RETURN', issuedAt: new Date('2026-12-02T12:00Z'), buyer: { name: 'مشتری آزمون' },
    sellers: [], projects: [], visit: null,
    rows: pricing.lines.map(row => ({ ...row, name: 'سنگ مرمریت', code: 'QA', references: [], width: '0.4', rate: input.rate })),
  });
  assert.equal(html.match(/سنگ مرمریت · حکمی ۲۰٪/g)?.length, 5);
  assert.equal(html.match(/class="return-service"/g)?.length, 5);
  assert.match(html, /۵۸۲[٬,]۱۲۰[٬,]۰۰۰/);
  assert.doesNotMatch(html, /جمع سنگ|جمع پرداخت/);
  assert.equal(projectReturnPricing({ ...input, legacy: true }).amount, '393120000');
  assert.equal(projectReturnPricing({
    ...input, candidates: [{ ...input.candidates[0], serviceRates: [{ ...serviceRates[0], rate: null }] }],
  }).amount, null);
});

test('area-based work uses mother width and fractional charges reconcile on the invoice', () => {
  const source = { financialRecordId: 'approved', financialLineId: 'line' };
  const result = projectReturnPricing({
    unit: 'meter', effectiveWidthMeters: '0.4', allocatedQuantity: '2', rate: '1.25',
    healthyCalculation: { rows: [{ length: '1', pieceCount: '1' }, { length: '1', pieceCount: '1' }] },
    candidates: [{ ...source, originalInvoicedQuantity: '10',
      serviceRates: [{ name: 'پرداخت', unit: 'squareMeter', rate: '1.25', soldQuantity: '3' }] }],
    rows: [{ ...source, quantity: '2' }], complete: true, legacy: false,
  });
  assert.equal(result.amount, '2');
  assert.deepEqual(result.lines.map(row => [row.amount, row.services[0].quantity, row.services[0].amount]), [
    ['1', '0.4', '1'], ['0', '0.4', '0'],
  ]);
});

test('healthy lengths use each original net area price and only chosen services', () => {
  const source = { financialRecordId: 'approved', financialLineId: 'one' };
  const second = { ...source, financialLineId: 'two' };
  const pricing = projectReturnPricing({
    unit: 'meter', effectiveWidthMeters: '0.4', allocatedQuantity: '5', healthyCalculation: {},
    candidates: [], complete: true, legacy: false, rate: null,
    rows: [
      { ...source, quantity: '2', netRateRials: '100', selectedServices: [{ name: 'ابزار', unit: 'meter', rate: '10' }], soldQuantity: '1' },
      { ...second, quantity: '3', netRateRials: '150', selectedServices: [], soldQuantity: '2' },
    ],
  });
  assert.equal(pricing.amount, '280');
  assert.deepEqual(pricing.lines.map(line => [line.rate, line.amount]), [['100','80'],['150','180']]);
});

test('sealed discount applies only to eligible material before area conversion', async () => {
  const { netMaterialRate } = await import('../projectReturnPricing');
  assert.equal(netMaterialRate({ material: '800', mandatory: '100', sold: '10', width: '0.4',
    discount: '300', eligibleBases: ['800', '400'], index: 0 }), '175');
});

test('only service indexes belonging to the selected sale can be saved', async () => {
  const { selectReturnServices } = await import('../projectReturnPricing');
  const services = [{ name: 'الف', unit: 'meter', rate: '10' }, { name: 'ب', unit: 'meter', rate: '12' }];
  assert.deepEqual(selectReturnServices(services, [1]), [services[1]]);
  assert.throws(() => selectReturnServices(services, [0,0]));
  assert.throws(() => selectReturnServices(services, [2]));
});

test('legacy receipt credit uses the proven net portions without a negotiated rate', async () => {
  const { originalStoneReturnCredit } = await import('../stoneReturnOriginalAmounts');
  assert.equal(originalStoneReturnCredit([{ netRials: 18000000n }, { netRials: 42000000n }]), 60000000n);
});
