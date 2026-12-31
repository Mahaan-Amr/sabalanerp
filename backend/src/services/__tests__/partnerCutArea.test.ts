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

for (const [areas, expected] of [
  [['26', '13'], ['707141000', '353559000']],
  [['13.0013', '25.9987'], ['353609300', '707090700']],
] as const) test('308 customer invoice separates stone, longitudinal cutting and polish for ' + areas.join(' + '), () => {
  const productRowId = 'stone308';
  const state = basis('39', '40');
  delete state.count;
  delete state.pieceArea;
  state.salesRounding = true;
  state.widthCut = { rounding: 'width-ceil-v2', width: '0.4', lengthNumerator: '300', divisor: '3', area: '40' };
  const graph = {
    rows: [{ productRowId, productType: 'longitudinal', commercial: {
      baseRateToman: '2300000', baseAmountToman: '92000000', totalAmountToman: '106070000',
      calculationSnapshot: { pricingLines: [{ lineId: 'longitudinal-cut', quantity: '300',
        rateToman: '30000', amountToman: '9000000' }] },
    } }],
    operationGroups: [{ productRowId, operationGroupId: 'group' }],
    finishingSelections: [{ operationGroupId: 'group', finishingSelectionId: 'polish', name: 'ساب صفر',
      unit: 'squareMeter', finalQuantity: '39', rateToman: '130000', amountToman: '5070000' }],
  };
  const contract = { contractNumber: '101260', revision: 1, products: [{ productRowId, description: 'ترامیت',
    unit: 'squareMeter', quantity: '40', retailUnitPrice: '2651750', retailLineTotal: '106070000', retailMaterialAmount: '92000000',
    retailServices: [{ quantity: '300', amount: '9000000' }, { quantity: '39', amount: '5070000' }] }],
    totals: { currency: 'IRT', net: '106070000', discount: '0', tax: '0', charges: '0',
      monetaryRounding: { policyVersion: 'sales-milli-rial-v1', currency: 'IRT', sourceAmount: '106070000',
        roundedAmount: '106070000', difference: '0' } },
  } as CustomerContractOutput;
  const invoices = areas.map(finished => {
    const cutArea = allocateCutArea(state, new D(finished))!;
    const line = { key: finished, productRowId, unit: 'squareMeter', quantity: cutArea.material, cutArea,
      contractNumber: '101260', driverId: 'D', project: '', label: '', length: '', width: '0.13',
      details: [], code: '', grossAmount: '999999', netAmount: '999999', discountAmount: '0' };
    const source = { lines: [line], issuedAt: '', loadingNumber: finished };
    const invoice = projectPartnerCustomerDispatchInvoice(source, contract, '308', graph);
    const charges = invoice.rows[0].charges!;
    assert.deepEqual(charges.map(c => c.category), ['سنگ مصرفی', 'برش', 'پرداخت سنگ']);
    for (const charge of charges) assert.equal(new D(charge.quantity).mul(charge.rate).toFixed(), charge.total);
    assert.equal(charges.reduce((sum, c) => sum.plus(c.total), new D(0)).toFixed(), invoice.netRials);
    assert.equal(projectPartnerCustomerDispatchInvoice(source, contract, '308').rows[0].charges, undefined);
    return invoice;
  });
  assert.deepEqual(invoices.map(i => i.netRials), expected);
  assert.equal(new D(invoices[0].netRials).plus(invoices[1].netRials).toFixed(), '1060700000');
});
