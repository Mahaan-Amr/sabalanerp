import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ExactQuantityDecimal as D } from '../exactQuantity';
import { allocateCutArea, cutAreaShare, remainingFinished } from '../partnerSales/fulfillment/cutArea';
import { cutAreaAmount } from '../partnerSales/fulfillment/cutAreaAmount';
import { verifyAreaCalculation } from '../partnerSales/fulfillment/allocationDraft';
import { loadedProductMeasurements } from '../../documents/dispatch/dispatchPrintLayout';
import { projectPartnerCustomerDispatchInvoice } from '../salesDispatchInvoice/partnerCustomerInvoice';
import type { CustomerContractOutput } from '@sabalanerp/partner-sales-contracts';

function basis(finished = '1.3509', material = '1.9', count = '9'): Parameters<typeof allocateCutArea>[0] {
  return { finished: new D(finished), material: new D(material), count: new D(count),
    plannedFinished: new D(finished), plannedMaterial: new D(material), pieceArea: new D(finished).div(count),
    usedFinished: new D(0), usedMaterial: new D(0), usedCount: new D(0),
    deliveryFinished: new D(0), deliveryMaterial: new D(0) };
}

test('a complete riser order loads nine finished pieces and closes all five source stones', () => {
  const calculation = { khatRas: '0.95', pieceCount: '9', plus: '0', minus: '0' };
  const measurement = verifyAreaCalculation(calculation, '0.158', '1.3509');
  assert.equal(verifyAreaCalculation(calculation, '0.158', '1.9'), undefined);
  const state = basis();
  const cutArea = allocateCutArea(state, new D('1.3509'), measurement?.pieceCount)!;
  assert.equal(cutArea.material, '1.9');
  assert.equal(cutArea.pieceCount, '9');
  assert.equal(remainingFinished(state, '0'), '0');
  assert.equal(cutAreaAmount('4816500', 'IRT', cutArea).toFixed(), '4816500');
  assert.throws(() => cutAreaShare({ cutArea }, '1.3509'));
  const line = { key: 'riser', productRowId: 'row', unit: 'squareMeter', quantity: cutArea.material, cutArea,
    contractNumber: 'C', driverId: 'D', project: '', label: 'خیز', length: '0.95', width: '0.158',
    details: [], code: '', grossAmount: '4816500', netAmount: '4816500', discountAmount: '0' };
  const invoice = projectPartnerCustomerDispatchInvoice({ lines: [line], issuedAt: '', loadingNumber: 'L' }, {
    contractNumber: 'C', revision: 1, products: [{ productRowId: 'row', description: 'خیز', unit: 'squareMeter',
      quantity: '1.9', retailLineTotal: '6640500', retailUnitPrice: '3495000' }],
    totals: { currency: 'IRT', net: '6640500', discount: '0', tax: '0', charges: '0' },
  } as CustomerContractOutput, '1');
  assert.equal(invoice.netRials, '66405000');
  assert.equal(invoice.rows[0].finishedArea, '1.3509');
  assert.equal(invoice.rows[0].pieceCount, '9');
  assert.ok(!JSON.stringify(invoice).includes('4816500'));
});

test('multiple drivers and later trips consume residual area and rials exactly once', () => {
  const state = basis();
  const first = allocateCutArea(state, new D('0.3002'), '2')!;
  const second = allocateCutArea(state, new D('0.4503'))!;
  assert.equal(second.pieceCount, '3');
  assert.equal(remainingFinished(state, state.material.minus(state.usedMaterial).toFixed()), '0.6004');
  assert.equal(allocateCutArea(state, new D('0.6005')), undefined);
  const last = allocateCutArea(state, new D('0.6004'), '4')!;
  assert.equal(allocateCutArea(state, new D('0.1501')), undefined);
  const all = [first, second, last];
  assert.equal(all.reduce((sum, area) => sum.plus(area.material), new D(0)).toFixed(), '1.9');
  for (const [amount, currency] of [['4816500', 'IRT'], ['66405000', 'IRR'], ['100', 'IRR']]) {
    const parts = all.map(area => cutAreaAmount(amount, currency, area));
    assert.equal(parts.reduce((sum, part) => sum.plus(part), new D(0)).toFixed(), amount);
  }
});

test('full and partial slab areas retain their exact count, including direct entry', () => {
  const state = basis('15.4875', '20', '3');
  const first = allocateCutArea(state, new D('5.1625'))!;
  assert.equal(first.pieceCount, '1');
  const other = allocateCutArea(state, new D('10.325'))!;
  assert.equal(other.pieceCount, '2');
  const saved = { length: '2.95', width: '1.75', count: '3', productType: 'slab' };
  assert.equal(loadedProductMeasurements({ unit: 'squareMeter', quantity: other.finished }, saved).count, '2');
  assert.equal(loadedProductMeasurements({ unit: 'squareMeter', quantity: '1' }, saved).count, '');
  assert.equal(loadedProductMeasurements({ unit: 'squareMeter', quantity: '1.3509' },
    { ...saved, productType: 'stair' }, '9').count, '9');
});

test('bulk longitudinal area keeps unknown counts and disputed historical balances stay closed', () => {
  const state = basis('1.5', '4');
  delete state.count;
  delete state.pieceArea;
  assert.equal(allocateCutArea(state, new D('0.75'))?.pieceCount, undefined);
  state.conflict = true;
  assert.equal(remainingFinished(state, '2'), '0');
  assert.equal(allocateCutArea(state, new D('0.75')), undefined);
});
