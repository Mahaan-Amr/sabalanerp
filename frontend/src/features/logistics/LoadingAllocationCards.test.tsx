import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import assert from 'node:assert/strict';
import test from 'node:test';
import { LoadingAllocationCards } from './LoadingAllocationCards';

test('each driver shows its own allocation quantity, source line and evidenced exit', () => {
  const html = renderToStaticMarkup(<LoadingAllocationCards loading={{
    status: 'FINALIZED', lines: [
      { id: 'loading-line', sourceContractItemId: 'item', productSnapshot: { name: 'سنگ پروژه' } },
    ],
    canonicalAllocationRevisions: [
      { id: 'allocation-a', revisionNumber: 1, queueTurn: { driverSource: 'PERSONAL_PICKUP' },
        physicalExit: { occurredAt: '2026-10-05T05:30:00Z' },
        lines: [{ productRowId: 'row', sourceContractItemId: 'item', quantity: '3.25', unit: 'meter' }] },
      { id: 'allocation-b', revisionNumber: 1, queueTurn: { driverSource: 'EXTERNAL', admissionSnapshot: { driver: { firstName: 'رضا' } } },
        lines: [{ productRowId: 'row', sourceContractItemId: 'item', quantity: '7', unit: 'meter' }] },
    ],
  }} />);
  assert.match(html, /۳٫۲۵ متر طول/);
  assert.match(html, /۷ متر طول/);
  assert.equal(html.split('خروج ثبت‌شده').length - 1, 1);
  assert.equal(html.split('سنگ پروژه').length - 1, 2);
});

test('partner allocations resolve the product row from the same case', () => {
  const html = renderToStaticMarkup(<LoadingAllocationCards loading={{
    sourceKind: 'PARTNER_CASE', status: 'FINALIZED',
    lines: [{ id: 'other', productSnapshot: { name: 'قلم دیگر' } }, { id: 'chosen', productSnapshot: { name: 'سنگ منتخب' } }],
    drivers: [{ firstName: 'راننده', vehiclePlate: null, vehicleType: null, phone: null,
      allocation: { id: 'allocation', revisionNumber: 2, exitedAt: null, waybillNumbers: ['123'],
        lines: [{ productRowId: 'chosen', quantity: '1.75', unit: 'squareMeter' }] } }],
  }} />);
  assert.match(html, /۱٫۷۵ متر مربع/);
  assert.match(html, /سنگ منتخب/);
  assert.doesNotMatch(html, /قلم دیگر|خروج ثبت‌شده/);
});
