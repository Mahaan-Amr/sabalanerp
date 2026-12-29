import assert from 'node:assert/strict';
import test from 'node:test';
import { parseProjectReturnItems, projectReturnVersionItem } from '../projectReturnReceipts';
import { partnerProjectReturnDetails, projectReturnConfigurationKey } from '../projectReturnProductDetails';

const rows = [{ length: '1.2', pieceCount: '3' }, { length: '0.8', pieceCount: '3' }];
const productId = 'stone';
const productDetails = partnerProjectReturnDetails('order', {
  rows: [{ productRowId: 'order', commercial: { requestedWidthMeters: '0.3', calculationSnapshot: { motherWidthMeters: '0.4' } } }],
}, 'squareMeter');
const configurationKey = projectReturnConfigurationKey(productDetails);

function measured(unit: string, values: Record<string, unknown>, suggestedWidthMeters: string | null = null) {
  const [item] = parseProjectReturnItems({
    projectIds: ['project'], items: [{ productId, configurationKey, unit, ...values }],
  }).items;
  return projectReturnVersionItem({
    productId, unit: item.unit, configurationKey, productName: 'سنگ', productCode: '1', contractSources: [],
    suggestedWidthMeters, ...(unit === 'squareMeter' && { productDetails }),
  }, item);
}

test('partner area returns use the mother width and recompute lengths independently of direct quantities', () => {
  assert.equal(productDetails.requestedWidthMeters, '0.3');
  assert.equal(productDetails.motherWidthMeters, '0.4');
  assert.equal(projectReturnConfigurationKey({ ...productDetails, requestedWidthMeters: '0.2' }), configurationKey);
  const values = { healthyCalculation: { rows, lengthMeters: '999', pieceCount: '999' }, damagedQuantity: '0.5' };
  const area = measured('squareMeter', values, productDetails.motherWidthMeters);
  assert.equal(area.healthyQuantity, '2.4');
  assert.equal(area.healthyAreaSquareMeters, '2.4');
  assert.equal(area.damagedAreaSquareMeters, '0.5');
  assert.deepEqual(area.healthyCalculation, { rows, lengthMeters: '6', pieceCount: '6' });
  assert.throws(() => measured('squareMeter', values));
  assert.throws(() => measured('squareMeter', { ...values, effectiveWidthMeters: '0.3' }, '0.4'));
  const damaged = measured('squareMeter', { healthyQuantity: '1', damagedCalculation: { rows }, effectiveWidthMeters: '0.5' });
  assert.equal(damaged.healthyQuantity, '1');
  assert.equal(damaged.damagedQuantity, '3');
});

test('metre returns keep the measured length and the calculated area', () => {
  const values = { healthyCalculation: { rows: [rows[0]] }, damagedQuantity: '0' };
  const item = measured('meter', values, '0.4');
  assert.equal(item.healthyQuantity, '3.6');
  assert.equal(item.healthyAreaSquareMeters, '1.44');
});

test('count and tonne returns require direct quantities for healthy and damaged stock', () => {
  for (const [unit, amount] of [['ton', '0.42'], ['count', '3']]) {
    const direct = measured(unit, { healthyQuantity: amount, damagedQuantity: amount });
    assert.equal(direct.healthyQuantity, amount);
    assert.equal(direct.damagedQuantity, amount);
    const calculation = { rows, weightTons: '0.42' };
    assert.throws(() => measured(unit, { healthyCalculation: calculation, damagedQuantity: '0' }), /مستقیم/);
    assert.throws(() => measured(unit, { healthyQuantity: '0', damagedCalculation: calculation }), /مستقیم/);
  }
  assert.throws(() => measured('count', { healthyQuantity: '1.5', damagedQuantity: '0' }));
});
