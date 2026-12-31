import assert from 'node:assert/strict';
import { test } from 'node:test';
import { salesAmountToman, salesQuantity, roundContractPayableTotal, verifyContractMonetaryRounding } from '@sabalanerp/contract-product-graph';
import { partnerRetailCharges } from '../salesDispatchInvoice/partnerRetailCharges';
import { partnerServiceComponents, distributeSalesAmount, runningAmount } from '../salesRounding';
import { cutAreaAmount } from '../partnerSales/fulfillment/cutAreaAmount';

test('sales round material upward, services half up and money to a rial', () => {
  assert.equal(salesQuantity('2.00101', true), '2.002');
  assert.equal(salesQuantity('2.00101'), '2.001');
  assert.equal(salesQuantity('2.0015'), '2.002');
  assert.equal(salesAmountToman('100.05'), '100.1');
  for (const [current, expected] of [[true, '100.1'], [false, '100']] as const) {
    const evidence = roundContractPayableTotal('100.05', 'IRT', current);
    assert.equal(verifyContractMonetaryRounding('100.05', 'IRT', evidence), expected);
  }
});

test('three equal shipments telescope across half-up money and measured services', () => {
  const thirds = [0, 1, 2].map(n => ({ beforeQuantity: String(n), afterQuantity: String(n + 1), contractedQuantity: '3' }));
  assert.deepEqual(thirds.map(q => runningAmount('100', 'IRR', q).toFixed()), ['33', '34', '33']);
  const components = [{ material: true, quantity: '1', amount: '1000' }, { material: false, quantity: '1', amount: '1000' }];
  assert.deepEqual(thirds.map(q => runningAmount('2000', 'IRR', q, components).toFixed()), ['667', '667', '666']);
});

test('partner service follows delivered product even when billed stone is rounded up', () => {
  const first = { version: 1 as const, salesRounding: true, beforeFinished: '0', beforeMaterial: '0',
    totalFinished: '3', totalMaterial: '1', finished: '1', material: '0.334' };
  const last = { ...first, beforeFinished: '1', beforeMaterial: '0.334', finished: '2', material: '0.666' };
  assert.deepEqual([first, last].map(part => cutAreaAmount('4000', 'IRR', part, '1000').toFixed()), ['1334', '2666']);
});


test('fractional width-13 shipments bill rounded service quantities on both sides without artificial adjustments', () => {
  const projection = { productRowId: '308', materialAmount: '92000000', materialRate: '2300000',
    mandatory: [], sources: [], operations: [
      { id: 'cut', name: 'برش طولی', category: 'برش', quantity: '300', unit: 'meter', rate: '30000', amount: '9000000' },
      { id: 'finish', name: 'ساب صفر', category: 'پرداخت سنگ', quantity: '39', unit: 'squareMeter', rate: '130000', amount: '5070000' },
    ] };
  const first = { version: 1 as const, salesRounding: true, totalMaterial: '40', totalFinished: '39',
    beforeMaterial: '0', material: '13.335', beforeFinished: '0', finished: '13.0013' };
  const last = { ...first, beforeMaterial: first.material, beforeFinished: first.finished, material: '26.665', finished: '25.9987' };
  const shipments = [first, last].map(area => {
    const gross = cutAreaAmount('1060700000', 'IRR', area, '920000000', partnerServiceComponents(projection.operations, 10));
    const wholesale = cutAreaAmount('106070000', 'IRT', area, '92000000', partnerServiceComponents(projection.operations));
    assert.ok(wholesale.mul(10).eq(gross));
    const parts = partnerRetailCharges(projection, area, 'IRT', '92000000', '1060700000', gross.toFixed())!;
    assert.equal(parts.reduce((sum, item) => sum + Number(item.total), 0), gross.toNumber());
    return parts.map(item => item.total);
  });
  assert.deepEqual(shipments, [['306705000', '30003000', '16901300'], ['613295000', '59997000', '33798700']]);
});

test('zero bases receive no discount and cumulative shares preserve the rial', () => {
  const rows = ['1', '0', '1', '1'].map((basis, i) => ({ productRowId: String(i), basis }));
  assert.deepEqual([...distributeSalesAmount('10', 'IRT', rows).values()], ['3.3','0','3.4','3.3']);
});
