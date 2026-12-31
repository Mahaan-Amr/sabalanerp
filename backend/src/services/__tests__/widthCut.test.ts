import assert from 'node:assert/strict';
import { test } from 'node:test';
import { widthCutGross, widthCutShare } from '../widthCut';
import { projectLoadedMaterialRows } from '../salesDispatchInvoice/materialQuantities';
import { loadedProductMeasurements } from '../../documents/dispatch/dispatchPrintLayout';

const cut = { rounding: 'width-ceil-v2' as const, width: '0.4', lengthNumerator: '300', divisor: '3', area: '40' };
const first = { contractedQuantity: '300', beforeQuantity: '0', afterQuantity: '200' };
const last = { contractedQuantity: '300', beforeQuantity: '200', afterQuantity: '300' };

test('width 13 charges cumulative mother area while services follow finished length', () => {
  const values = [first, last].map(interval => {
    const part = widthCutShare(cut, interval);
    return [part.length.toFixed(), part.area.toFixed(),
      widthCutGross(cut, interval, '1010000000', '920000000', 'IRR').toFixed()];
  });
  assert.deepEqual(values, [['66.667', '26.667', '673341000'], ['33.333', '13.333', '336659000']]);
  const { rounding, ...legacy } = cut;
  assert.equal(widthCutShare(legacy, first).area.toFixed(), '26.67');
  const smaller = { ...cut, lengthNumerator: '200', area: '26.667' };
  const end = { contractedQuantity: '200', beforeQuantity: '0', afterQuantity: '150' };
  assert.equal(widthCutShare(smaller, end).area.toFixed(), '20');
});

test('bulk product length and loaded material area do not require a mother piece count', () => {
  const loaded = { unit: 'meter', quantity: '200', width: '0.13' };
  assert.equal(loadedProductMeasurements(loaded).linearMeasurement, '200');
  const [stone] = projectLoadedMaterialRows([{ category: 'سنگ مصرفی', code: '', description: '',
    count: '1', length: '100', width: '0.4', linearMeasurement: '', squareMeasurement: '40',
    rate: '23000000', total: '920000000' }], { smartCutPlan: { widthCut: cut } }, loaded, first);
  assert.equal(stone.linearMeasurement, '۶۶٫۶۶۷');
  assert.equal(stone.squareMeasurement, '۲۶٫۶۶۷');
  assert.equal(stone.loadedMaterialAmount, '613341000');
});
