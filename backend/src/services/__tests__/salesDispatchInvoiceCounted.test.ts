import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDispatchProductRows } from '../../utils/printTemplate';
import { countedMeasurements } from '../salesDispatchInvoice/countedMeasurements';
import { projectLoadedServiceRows } from '../salesDispatchInvoice/serviceQuantities';
import { projectLoadedMaterialRows } from '../salesDispatchInvoice/materialQuantities';
import { salesInvoiceDisplayData, renderSalesInvoice, type IssuedInvoiceSnapshot } from '../salesDispatchInvoice/render';

const stair = { rowId: 'stair', productType: 'stair', stoneName: 'کف پله آزمایشی', quantity: 6,
  length: 1.5, lengthUnit: 'm', width: 33, widthUnit: 'cm', squareMeters: 2.97 };
const layer = { ...stair, rowId: 'layer', width: 10, squareMeters: 1.296, totalPrice: 64800,
  meta: { isLayer: true, layerEdges: { front: true, left: true, right: true },
    layerType: { name: 'دوبل', pricePerLayer: 50000, totalCost: 64800 },
    layerInfo: { parentProductRowId: 'stair', layerSetQuantity: 6, pricingQuantity: 1.296, calculationUnit: 'squareMeter' } } };
const rows = createDispatchProductRows({ products: [stair, layer] },
  { currency: 'TOMAN', siblingDispatchRows: new Set(['stair', 'layer']) });

export function countedSample(count: number, before = 0): IssuedInvoiceSnapshot {
  const basis = { beforeQuantity: String(before), afterQuantity: String(before + count), contractedQuantity: '6' };
  const quantity = String(count);
  const loaded = { quantity, unit: 'count' };
  const material = { code: '', description: 'سنگ مصرفی', category: 'سنگ مصرفی', length: '1٫7', width: '0٫33',
    count: '6', squareMeasurement: '3٫366', linearMeasurement: '', rate: '6300000', total: '21205800' };
  const products = [stair, layer];
  const saved = [[{ ...rows('stair')[0], rate: '', total: '' }, material], rows('layer')];
  const lines = products.map((product, index) => {
    const gross = (index ? 10800 : 3534300) * count;
    return { ...loaded, key: product.rowId, productRowId: product.rowId, contractNumber: '101207',
      contractRowNumber: index + 1, project: '', code: '', label: product.stoneName, driverId: 'driver',
      details: [], length: '1.5', width: index ? '0.1' : '0.33',
      grossAmount: String(gross), discountAmount: String(count * 100), netAmount: String(gross - count * 100) };
  });
  return { schemaVersion: 1, number: '237', replacesNumber: null, issuedAt: '2026-12-21T09:00:00Z',
    loadingId: 'sample', loadingNumber: 'آزمایشی', customerId: 'sample', customerName: 'نمونه آزمایشی فاقد اعتبار',
    counterparty: 'نمونه دو قلم', currency: 'TOMAN', evidence: [], lines,
    drivers: [{ id: 'driver', name: 'آزمون', plate: '—', waybillNumber: '1' }],
    grossAmount: String(3545100 * count), discountAmount: String(200 * count), netAmount: String(3544900 * count),
    print: { contacts: [], contractedGross: { stair: '21205800', layer: '64800' },
      rows: Object.fromEntries(products.map((p, i) => [p.rowId, projectLoadedServiceRows(
        projectLoadedMaterialRows(saved[i], p, loaded, basis), p, basis)])),
      countedMeasurements: Object.fromEntries(products.map((p, i) => [p.rowId, countedMeasurements(loaded, saved[i], p, basis)!])) } };
}

for (const [count, before, stairArea, layerArea] of [
  [6, 0, '۲٫۹۷', '۱٫۲۹۶'], [3, 0, '۱٫۴۸۵', '۰٫۶۴۸'], [3, 3, '۱٫۴۸۵', '۰٫۶۴۸'],
  [2, 0, '۰٫۹۹', '۰٫۴۳۲'], [4, 2, '۱٫۹۸', '۰٫۸۶۴'],
] as const) test(`counted invoice: ${count} after ${before}`, () => {
  const sample = countedSample(count, before);
  const html = renderSalesInvoice(sample);
  const cells = [...html.matchAll(/<tr class="product">([\s\S]*?)<\/tr>/g)]
    .map(row => [...row[1].matchAll(/<td[^>]*>(.*?)<\/td>/g)].map(cell => cell[1]));
  assert.deepEqual(cells.map(row => row[8]), [stairArea, layerArea]);
  const fa = (value: number) => value.toLocaleString('fa-IR');
  assert.deepEqual(cells[1].slice(9), [fa(500000), fa(count * 108000)]);
  const display = salesInvoiceDisplayData(sample);
  assert.equal(display.groups[0].rows[1].total, fa(count * 35343000));
  assert.deepEqual(display.totals.map(row => row[1]), [fa(count * 35451000), '—', fa(count * 2000), '—', fa(count * 35449000)]);
  delete sample.print!.countedMeasurements;
  assert.equal(renderSalesInvoice(sample), html, 'historical rows with loaded strip areas');
});

test('three successive quantities preserve the rounding remainder', () => {
  const shares = [0, 1, 2].map(n => countedMeasurements({ quantity: '1', unit: 'count' }, [], { squareMeters: 1 },
    { contractedQuantity: '3', beforeQuantity: String(n), afterQuantity: String(n + 1) })?.squareMeasurement);
  assert.deepEqual(shares, ['0٫3333', '0٫3334', '0٫3333']);
});
