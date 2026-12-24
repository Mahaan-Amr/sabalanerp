import assert from 'node:assert/strict';
import {
  renderDispatchDocumentHtml,
  renderDispatchDocumentHeaderTemplate,
  type DispatchDocumentRenderData,
} from '../dispatchDocumentPdf';

const common = {
  schemaVersion: 1,
  documentId: 'document-1',
  templateVersion: 'dispatch-v1',
  waybillNumber: 'WB-1405-0042',
  issuedAt: '2026-08-09T08:30:00.000Z',
  customerName: 'شرکت سنگ‌آرای سپید سبلان',
  projectOrDestination: 'تهران، بلوار آفریقا، پروژه مجتمع اداری نیایش',
  vehiclePlate: 'ایران ۱۱ ـ ۴۲ب ـ ۳۶۵',
} as const;

const statement: DispatchDocumentRenderData = {
  ...common,
  kind: 'STATEMENT',
  payload: {
    currency: 'ریال',
    contracts: [{
      contractId: 'contract-1',
      contractNumber: 'SC-10042',
      lines: [{
        contractItemId: 'contract-item-1',
        productRowId: 'row-stable-1',
        label: 'سنگ تراورتن عباس‌آباد شامل خدمات متصل',
        quantity: '12.375',
        unit: 'متر مربع',
        grossAmount: '123456789012.500000000000',
        allocatedDiscount: '3456789.500000000000',
        netAmount: '123453332223.000000000000',
      }],
      grossAmount: '123456789012.500000000000',
      allocatedDiscount: '3456789.500000000000',
      netAmount: '123453332223.000000000000',
    }],
    grossAmount: '123456789012.500000000000',
    allocatedDiscount: '3456789.500000000000',
    netAmount: '123453332223.000000000000',
  },
};
if ('sourceKind' in statement.payload) throw new Error('ordinary statement fixture became a Partner document');

const confirmedWaybill = renderDispatchDocumentHtml({
  ...common, kind: 'WAYBILL', buyerDelivery: { confirmed: 1, total: 1 },
  print: { loadingNumber: '100', contacts: [], rows: {} },
  payload: { allocationRevisionId: 'revision-1', contracts: [] },
});
assert.match(confirmedWaybill, /<header>[\s\S]*<strong>تأیید خریدار<\/strong> ثبت شده<\/div>[\s\S]*<\/header>/);

const statementHtml = renderDispatchDocumentHtml(statement, {
  logoDataUri: 'data:image/jpeg;base64,official-logo',
  fontFacesCss: "@font-face{font-family:'Yekan Bakh';src:url(data:font/woff2;base64,regular)}",
});
assert.match(statementHtml, /<html lang="fa" dir="rtl">/);
assert.match(statementHtml, /data:image\/jpeg;base64,official-logo/);
assert.match(statementHtml, /Yekan Bakh/);
assert.match(statementHtml, /صورت‌حساب محموله مشتری/);
assert.match(statementHtml, /WB-1405-0042/);
assert.match(statementHtml, /SC-10042/);
assert.doesNotMatch(statementHtml, /row-stable-1/);
assert.match(statementHtml, /شامل خدمات متصل/);
assert.match(statementHtml, /<thead>/);
assert.match(statementHtml, /display:\s*table-header-group/);
assert.ok(statementHtml.indexOf('جمع کل محموله') > statementHtml.indexOf('</table>'));
assert.doesNotMatch(statementHtml, /مانده مشتری|سوابق پرداخت|سپیدار|امضا|مهر|مالیات بر ارزش افزوده/);

const waybillHtml = renderDispatchDocumentHtml({
  ...common,
  kind: 'WAYBILL',
  payload: {
    allocationRevisionId: 'allocation-revision-1',
    contracts: statement.payload.contracts.map(({ contractId, contractNumber, lines }) => ({
      contractId,
      contractNumber,
      lines: lines.map(({ contractItemId, productRowId, label, quantity, unit }) => ({
        contractItemId, productRowId, label, quantity, unit,
      })),
    })),
  },
});
assert.match(waybillHtml, /بارنامه خروج محموله/);
assert.doesNotMatch(waybillHtml, /row-stable-1|شناسه ردیف/);
const englishUnitWaybill = renderDispatchDocumentHtml({ ...common, kind: 'WAYBILL', payload: { allocationRevisionId: 'revision', contracts: [{ contractId: 'contract', contractNumber: '۱۰۰', lines: [{ contractItemId: 'item', productRowId: 'contract-row-123', label: 'سنگ', quantity: '2', unit: 'meter' }] }] } });
assert.match(englishUnitWaybill, /متر طول/);
assert.doesNotMatch(englishUnitWaybill, /contract-row-123|>meter</);
assert.doesNotMatch(waybillHtml, /مبلغ ناخالص|تخفیف تخصیص‌یافته|مبلغ خالص|ریال/);
const measuredWaybill = renderDispatchDocumentHtml({
  ...common, kind: 'WAYBILL',
  print: {
    loadingNumber: 'L-0042', contacts: [],
    loadedPieceCounts: { 'contract:recorded': '80' },
    rows: Object.fromEntries([
      ['fixed', '1', '750'], ['bulk', '375', ''], ['recorded', '375', ''],
    ].map(([id, length, count]) => [`contract:${id}`, [{
      code: '', description: 'سنگ طولی', category: 'محصول',
      length, width: '۰٫۴', count, linearMeasurement: '', squareMeasurement: '',
    }]])),
  },
  payload: { allocationRevisionId: 'revision', contracts: [{
    contractId: 'contract', contractNumber: '100',
    lines: [['fixed', '104'], ['bulk', '76'], ['recorded', '76.2']].map(([productRowId, quantity]) => ({
      contractItemId: productRowId, productRowId, quantity, label: 'سنگ طولی', unit: 'm',
    })),
  }] },
});
assert.ok(measuredWaybill.includes('<td>۱</td><td>۰٫۴</td><td>۱۰۴</td><td>۱۰۴</td><td>۴۱٫۶</td>'));
assert.ok(measuredWaybill.includes('<td>—</td><td>۰٫۴</td><td>—</td><td>۷۶</td><td>۳۰٫۴</td>'));
assert.ok(measuredWaybill.includes('<td>—</td><td>۰٫۴</td><td>۸۰</td><td>۷۶٫۲</td><td>۳۰٫۴۸</td>'));
assert.doesNotMatch(measuredWaybill, /<td>(۷۵۰|۳۷۵)<\/td>|مبلغ کل|نرخ - ریال/);
// The partner contract's total length must not become the length of one
// piece. Both allocation units describe the same 230 m of 15 cm stone.
const partnerLongitudinal = renderDispatchDocumentHtml({
  ...common, kind: 'WAYBILL',
  print: { loadingNumber: 'L-0042', contacts: [], rows: {
    stone: [{ code: '', description: 'طولی گرانیت', category: 'محصول', productType: 'longitudinal',
      length: '۱٬۳۳۳٫۳۳۳۳', width: '۰٫۱۵', count: '', linearMeasurement: '', squareMeasurement: '۲۰۰' }],
  } },
  payload: { sourceKind: 'PARTNER_CASE', allocationRevisionId: 'revision', caseNumber: 'P',
    deliveryReference: 'تحویل', lines: [{ productRowId: 'stone', label: 'طولی گرانیت', unit: 'm2', quantity: '34.500' }] },
});
assert.ok(partnerLongitudinal.includes('<td>—</td><td>۰٫۱۵</td><td>—</td><td>۲۳۰</td><td>۳۴٫۵</td>'));
assert.doesNotMatch(partnerLongitudinal, /۱٬۳۳۳٫۳۳۳۳/);

const reconstructedInput: DispatchDocumentRenderData = { ...common, kind: 'WAYBILL', reconstructionLabel: 'LEGACY_RECONSTRUCTED',
  payload: { allocationRevisionId: 'revision', contracts: [] } };
const reconstructed = renderDispatchDocumentHtml(reconstructedInput);
assert.doesNotMatch(reconstructed, /فایل اصلی بازیابی نشده است|نشان رسمی سبلان/);
assert.match(renderDispatchDocumentHeaderTemplate(reconstructedInput), /نسخه بازسازی‌شده/);
assert.match(reconstructed, /<\/table><section class="recipient-signature">امضای تحویل‌گیرنده/);
assert.doesNotMatch(waybillHtml, /نسخه بازسازی‌شده/);

const adjustmentHtml = renderDispatchDocumentHtml({
  ...common,
  kind: 'STATEMENT_ADJUSTMENT',
  payload: {
    sequence: 2,
    originalStatementDocumentId: 'statement-1',
    reason: 'اصلاح وزن ثبت‌شده پس از خروج',
    currency: 'ریال',
    lines: [{
      contractId: 'contract-1',
      contractItemId: 'contract-item-1',
      productRowId: 'row-stable-1',
      label: 'سنگ تراورتن عباس‌آباد شامل خدمات متصل',
      quantityDelta: '-1.250',
      unit: 'متر مربع',
      grossAmountDelta: '-1200000.000000000000',
      discountDelta: '50000.000000000000',
      netAmountDelta: '-1150000.000000000000',
    }],
    grossAmountDelta: '-1200000.000000000000',
    discountDelta: '50000.000000000000',
    netAmountDelta: '-1150000.000000000000',
  },
});
assert.match(adjustmentHtml, /WB-1405-0042 \/ اصلاحیه ۲/);
assert.match(adjustmentHtml, /−۱٫۲۵۰/);
assert.match(adjustmentHtml, /جمع خالص اصلاحیه/);
assert.match(adjustmentHtml, /contract-1/);
assert.match(adjustmentHtml, /contract-item-1/);
assert.doesNotMatch(adjustmentHtml, /row-stable-2|جمع کل محموله/);

const pageHeader = renderDispatchDocumentHeaderTemplate(statement, {
  logoDataUri: 'data:image/jpeg;base64,official-logo',
  fontFacesCss: "@font-face{font-family:'Yekan Bakh';src:url(data:font/woff2;base64,regular)}",
});
assert.match(pageHeader, /official-logo/);
assert.match(pageHeader, /صنایع سنگ سبلان/);
assert.match(pageHeader, /WB-1405-0042/);
assert.match(pageHeader, /class="pageNumber"/);
assert.match(pageHeader, /class="totalPages"/);

const positiveAdjustmentHtml = renderDispatchDocumentHtml({
  ...common,
  kind: 'STATEMENT_ADJUSTMENT',
  payload: {
    sequence: 3,
    originalStatementDocumentId: 'statement-1',
    reason: 'افزایش مقدار قطعی محموله',
    currency: 'ریال',
    lines: [{
      contractId: 'contract-1', contractItemId: 'contract-item-1', productRowId: 'row-stable-1',
      label: 'سنگ تراورتن عباس‌آباد شامل خدمات متصل', unit: 'متر مربع', quantityDelta: '+1.250',
      grossAmountDelta: '+1200000.000000000000', discountDelta: '+50000.000000000000', netAmountDelta: '+1150000.000000000000',
    }],
    grossAmountDelta: '+1200000.000000000000',
    discountDelta: '+50000.000000000000',
    netAmountDelta: '+1150000.000000000000',
  },
});
assert.match(positiveAdjustmentHtml, /\+۱٬۱۵۰٬۰۰۰/);

const partnerWaybillHtml = renderDispatchDocumentHtml({
  ...common,
  kind: 'WAYBILL',
  payload: {
    sourceKind: 'PARTNER_CASE',
    allocationRevisionId: 'partner-allocation-revision-1',
    caseNumber: 'PC-1405-0042',
    deliveryReference: 'تحویل شهریور',
    lines: [{ productRowId: 'partner-row-1', label: 'سنگ تراورتن عمده', unit: 'متر مربع', quantity: '7.250' }],
  },
});
assert.match(partnerWaybillHtml, /PC-1405-0042/);
assert.match(partnerWaybillHtml, /تحویل شهریور/);
assert.doesNotMatch(partnerWaybillHtml, /partner-row-1/);
assert.doesNotMatch(partnerWaybillHtml,
  /مبلغ|قیمت|ناخالص|تخفیف|خالص|ریال|wholesale|financialApproval|internalRecord|contractItem/i,
  'the Partner customer waybill must remain price-free and must not expose internal wholesale evidence');

const partnerStatementHtml = renderDispatchDocumentHtml({
  ...common,
  kind: 'STATEMENT',
  payload: {
    sourceKind: 'PARTNER_CASE',
    caseNumber: 'PC-1405-0042',
    deliveryReference: 'تحویل شهریور',
    currency: 'ریال',
    lines: [{ productRowId: 'partner-row-1', label: 'سنگ تراورتن عمده', unit: 'متر مربع', quantity: '7.250',
      grossAmount: '7250000.000000000000', allocatedDiscount: '0.000000000000', netAmount: '7250000.000000000000' }],
    grossAmount: '7250000.000000000000', allocatedDiscount: '0.000000000000', netAmount: '7250000.000000000000',
  },
});
assert.match(partnerStatementHtml, /۷٬۲۵۰٬۰۰۰/);
assert.match(partnerStatementHtml, /صورت‌حساب محموله مشتری/);

const localizedWaybill = renderDispatchDocumentHtml({
  ...common,
  kind: 'WAYBILL',
  print: { loadingNumber: 'L-0042', contacts: [], rows: {} },
  payload: { allocationRevisionId: 'revision', contracts: [{
    contractId: 'contract', contractNumber: '۱۰۰',
    lines: [
      { contractItemId: 'item', productRowId: 'internal-product-key', label: 'internal-product-key', quantity: '2', unit: 'unknownUnit' },
      { contractItemId: 'item-2', productRowId: 'row-2', label: 'سنگ با ضخامت 3cm', quantity: '2', unit: 'physicalPiece' },
    ],
  }] },
});
assert.match(localizedWaybill, /شرح کالا ثبت نشده/);
assert.match(localizedWaybill, /واحد نامشخص/);
assert.match(localizedWaybill, /ضخامت ۳ سانتی‌متر/);
assert.doesNotMatch(localizedWaybill, /internal-product-key|unknownUnit|physicalPiece|3cm/);

console.log('Dispatch document HTML template tests passed.');
