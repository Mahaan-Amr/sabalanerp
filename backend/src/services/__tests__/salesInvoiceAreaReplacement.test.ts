import assert from 'node:assert/strict';
import { test } from 'node:test';
import { correctInvoiceArea } from '../salesDispatchInvoice/service';
import { invoiceSourceHash, type InvoiceSource } from '../salesDispatchInvoice/source';

const source: InvoiceSource = {
  schemaVersion: 1, loadingId: 'loading', loadingNumber: '5', customerId: 'customer',
  customerName: 'مشتری', counterparty: 'همکار', currency: 'IRR', drivers: [], evidence: [],
  grossAmount: '201180000.000000000000', discountAmount: '0.000000000000', netAmount: '201180000.000000000000',
  lines: [{
    key: 'allocation', contractNumber: '100999', productRowId: 'product', code: '', label: 'سنگ',
    project: '', length: '', width: '', details: [], quantity: '95.800', unit: 'squareMeter',
    grossAmount: '201180000.000000000000', discountAmount: '0.000000000000',
    netAmount: '201180000.000000000000', driverId: 'driver',
  }],
};
const correction = { basisHash: invoiceSourceHash(source), widthCm: '40', reason: 'اندازه تأییدشده' };

test('replacement converts 95.8 metres at 40 cm to 38.32 m² at the frozen rate', () => {
  const corrected = correctInvoiceArea(source, correction);
  assert.equal(corrected.lines[0].quantity, '38.32');
  assert.equal(corrected.lines[0].width, '0.4');
  assert.equal(corrected.netAmount, '80472000.000000000000');
  assert.equal(corrected.areaCorrection, correction);
  assert.equal(source.lines[0].quantity, '95.800');
  assert.equal(corrected.evidence, source.evidence);
  assert.notEqual(invoiceSourceHash(corrected), correction.basisHash);
});

test('replacement rejects stale pricing or a non-reducing area', () => {
  assert.throws(() => correctInvoiceArea(source, { ...correction, basisHash: 'stale' }), /مبنای مصوب/);
  assert.throws(() => correctInvoiceArea(source, { ...correction, widthCm: '100' }), /مساحت اصلاح‌شده/);
});
