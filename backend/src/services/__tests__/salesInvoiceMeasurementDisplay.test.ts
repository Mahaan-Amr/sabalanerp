import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invoiceMeasurement, invoiceQuantity } from '../salesDispatchInvoice/measurementDisplay';
import { salesInvoiceDisplayData } from '../salesDispatchInvoice/render';

test('invoice 249: display metres and area without changing the issued amounts or quantity', () => {
  const amounts = { grossAmount: '59577600.000000006960', netAmount: '59577600.000000006960', discountAmount: '0' };
  const line = Object.freeze({ ...amounts, key: 'row', contractNumber: '101225', project: '', productRowId: 'product',
    code: '', label: 'طولی', length: '', width: '0.4', quantity: '85.60000000000001', unit: 'meter',
    details: [], driverId: 'driver' });
  const data = salesInvoiceDisplayData({ ...amounts, currency: 'TOMAN', issuedAt: '2026-12-22T08:00:00Z',
    lines: [line], drivers: [{ id: 'driver', name: '', plate: '', waybillNumber: '251' }] });
  const row = data.groups[0].rows[0];
  assert.equal(row.linearMeasurement, '85٫6');
  assert.equal(row.squareMeasurement, '34٫24');
  assert.match(data.transport[0][3], /۸۵٫۶ متر طول/);
  assert.equal(row.total, '۵۹۵٬۷۷۶٬۰۰۰');
  assert.equal(data.totals.at(-1)?.[1], row.total);
});

test('preserve meaningful precision, grouped digits, very small quantities and non-measurements', () => {
  assert.equal(invoiceMeasurement('0.29999999999999999'), '0٫3');
  assert.equal(invoiceMeasurement('۱٬۲۳۴٫۵۰۰۰'), '۱٬۲۳۴٫۵');
  assert.equal(invoiceQuantity('0.0000000000000001', 'm2'), '0٫0000000000000001');
  assert.equal(invoiceQuantity('1.234567890123456', 'meter'), '1٫234567890123456');
  assert.equal(invoiceQuantity('1.0000000000001', 'meter'), '1٫0000000000001');
  assert.equal(invoiceQuantity('3.0000000000000004', 'count'), '3.0000000000000004');
  assert.equal(invoiceMeasurement('—'), '—');
});
