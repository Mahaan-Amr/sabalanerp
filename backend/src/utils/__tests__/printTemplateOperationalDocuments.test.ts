import assert from 'node:assert/strict';
import {renderContractHtml} from '../printTemplate';
import {renderSalesInvoice,type IssuedInvoiceSnapshot} from '../../services/salesDispatchInvoice/render';
import {validFinancialRecord} from '../../services/salesDispatchInvoice/source';
import {createPartnerFixtures} from '@sabalanerp/partner-sales-contracts/testing';
import {projectPartnerCustomerDispatchInvoice, renderPartnerCustomerDispatchInvoice} from '../../services/salesDispatchInvoice/partnerCustomerInvoice';
const contract:any={id:'sample',contractNumber:'1024',createdAt:new Date('2026-10-27'),currency:'تومان',totalAmount:1000,
  customer:{firstName:'علی',lastName:'آزمایشی'},items:[{id:'row-1',productRowId:'row-1',product:{namePersian:'سنگ تراورتن'},quantity:2,unitPrice:500,totalPrice:1000}],
  contractData:{project:{projectName:'آفتاب',address:'نشانی آزمایشی'},payment:{payments:[{method:'CASH',amount:1000}]},deliveries:[{deliveryDate:'1405/08/08',products:[{productIndex:0,amount:2,unit:'count'}]}]}};
const production=renderContractHtml(contract,{variant:'production'});
assert.match(production,/قرارداد فروش سنگ/);assert.match(production,/برنامه تحویل/);assert.match(production,/نرخ - ریال/);
assert.ok(!production.includes('برنامه پرداخت'));assert.ok(!production.includes('<h2>امضاها'));
const workshop=renderContractHtml(contract,{variant:'workshop'});
for (const document of [production, workshop]) {
  assert.equal((document.match(/class="first-page-header"/g) || []).length, 1);
  assert.ok(!document.includes('position:fixed'));
}
assert.match(workshop,/برنامه تحویل/);assert.ok(!workshop.includes('برنامه پرداخت'));
assert.ok(!workshop.includes('ریال'));assert.ok(!workshop.includes('تومان'));
assert.ok(!workshop.includes('جمع کل فاکتور'));assert.match(workshop,/نام مشتری/);
assert.equal(validFinancialRecord({kind:'INVOICE_CANDIDATE',status:'DRAFT',financiallyApprovedAt:new Date()}),false);
assert.equal(validFinancialRecord({kind:'INVOICE_CANDIDATE',status:'VOIDED',financiallyApprovedAt:new Date()}),false);
assert.equal(validFinancialRecord({kind:'INVOICE_CANDIDATE',status:'ISSUED',financiallyApprovedAt:null}),false);
assert.equal(validFinancialRecord({kind:'INVOICE_CANDIDATE',status:'POSTED',financiallyApprovedAt:new Date()}),true);
const invoice:IssuedInvoiceSnapshot={schemaVersion:1,loadingId:'loading',loadingNumber:'27',customerId:'customer',customerName:'مشتری <script>',counterparty:'طرف‌حساب',currency:'TOMAN',grossAmount:'12.500000000000',discountAmount:'2.500000000000',netAmount:'10.000000000000',number:'1',issuedAt:'2026-10-27T08:00:00Z',replacesNumber:null,evidence:[],drivers:[{id:'driver',name:'راننده',plate:'۱۲ ب ۳۴۵',waybillNumber:'3'}],lines:[{key:'line',contractNumber:'1024',project:'آفتاب',productRowId:'stable',code:'ST-1',label:'سنگ',length:'1.2',width:'0.4',quantity:'1.25',unit:'m2',grossAmount:'12.500000000000',discountAmount:'2.500000000000',netAmount:'10.000000000000',details:['برش و ابزار'],driverId:'driver'}]};
const html=renderSalesInvoice(invoice);
assert.equal((html.match(/<header>/g) || []).length, 1);
assert.match(html,/شماره فاکتور/);
assert.doesNotMatch(html, /شماره فاکتور سپیدار/);
assert.doesNotMatch(html, /تأیید خریدار/);
const partiallyConfirmed = renderSalesInvoice(invoice, undefined, [], { confirmed: 1, total: 2 });
assert.match(partiallyConfirmed, /<header>[\s\S]*<strong>تأیید خریدار<\/strong> ثبت نشده<\/div>[\s\S]*<\/header>/);
const supplemental = renderSalesInvoice(invoice, undefined, ['003658', '3659', '3660', '3661']);
assert.match(supplemental, /<strong>شماره فاکتور<\/strong>[\s\S]*<strong>شماره فاکتور سپیدار<\/strong>[\s\S]*۰۰۳۶۵۸[\s\S]*۳۶۵۹[\s\S]*<\/header>/);
assert.match(supplemental, /<\/header>[\s\S]*شماره فاکتور سپیدار \(ادامه\)[\s\S]*۳۶۶۱/);
assert.match(html,/<img /);
assert.ok(!html.includes('برنامه پرداخت'));assert.ok(!html.includes('برنامه تحویل'));
assert.ok(!html.includes('<script>'));assert.match(html,/&lt;script&gt;/);
assert.match(html,/مبلغ پرداختنی<\/td><td>۱۰۰<\/td>/);assert.match(html,/مشخصات راننده/);
assert.match(renderSalesInvoice({...invoice,currency:'toman'}),/جمع کل<\/td><td>۱۲۵<\/td>/);
assert.match(renderSalesInvoice({...invoice,replacesNumber:'3'},'ابطال آزمایشی'),/باطل‌شده/);

const linearInvoice = (quantity: string, length: string, count: string, loadedCount?: string, sourceWidth = '0.4') =>
  renderSalesInvoice({
    ...invoice,
    lines: [{ ...invoice.lines[0], length, width: sourceWidth, quantity, unit: 'm' }],
    print: {
      contacts: [],
      contractedGross: {},
      rows: { line: [{ code: 'ST-1', description: 'سنگ', category: 'محصول',
        length, width: '۰٫۴', count, linearMeasurement: '', squareMeasurement: '', rate: '', total: '' }] },
      loadedPieceCounts: loadedCount ? { line: loadedCount } : undefined,
    },
  });
assert.match(linearInvoice('4.200', '2.1', '۲', undefined, '40'), /<td>۲[٫.]۱<\/td><td>۰٫۴<\/td><td>۲<\/td><td>۴٫۲۰۰<\/td><td>۱٫۶۸<\/td>/);
assert.match(linearInvoice('104', '1', '۷۵۰'), /<td>۱<\/td><td>۰٫۴<\/td><td>۱۰۴<\/td><td>۱۰۴<\/td><td>۴۱٫۶<\/td>/);
assert.match(linearInvoice('6', '1٫5', '۲۰', '4'), /<td>۱٫۵<\/td><td>۰٫۴<\/td><td>۴<\/td><td>۶<\/td><td>۲٫۴<\/td>/);
assert.match(linearInvoice('76', '375', ''), /<td>—<\/td><td>۰٫۴<\/td><td>—<\/td><td>۷۶<\/td><td>۳۰٫۴<\/td>/);
assert.match(linearInvoice('76.2', '375', '', '80'), /<td>—<\/td><td>۰٫۴<\/td><td>۸۰<\/td><td>۷۶٫۲<\/td><td>۳۰٫۴۸<\/td>/);
assert.doesNotMatch(linearInvoice('76', '375', ''), /۳۷۵/);
assert.match(linearInvoice('76', '375', ''), /مبلغ پرداختنی<\/td><td>۱۰۰<\/td>/);
const retail = createPartnerFixtures().customer;
retail.products[0].lengthMeters = '1';
retail.products[0].widthMeters = '0.4';
retail.products[0].count = '2';
const partnerLoading = { ...invoice, lines: [{ ...invoice.lines[0],
  productRowId: retail.products[0].productRowId, quantity: '2', unit: 'm', label: 'PRIVATE-WHOLESALE-LABEL' }] };
const partnerInvoice = projectPartnerCustomerDispatchInvoice(partnerLoading, retail, '7');
const partnerHtml = renderPartnerCustomerDispatchInvoice(partnerInvoice, partnerLoading, retail.products);
for (const label of ['صورتحساب فروش کالا و خدمات', 'مشخصات فروشنده', 'مشخصات خریدار و پروژه',
  'مشخصات کالا یا خدمات مورد معامله', 'مبلغ به حروف', 'مشخصات راننده و سهم بار', 'امضای تحویل‌گیرنده']) {
  assert.ok(html.includes(label) && partnerHtml.includes(label), label);
}
assert.match(partnerHtml, /همکار آزمایشی/);
assert.match(partnerHtml, /<td>۱<\/td><td>۰.۴<\/td><td>۲<\/td><td>۲<\/td><td>۰٫۸<\/td><td>۱٬۰۰۰<\/td><td>۲٬۰۰۰<\/td>/);
assert.match(partnerHtml, /مبلغ پرداختنی<\/td><td>۲٬۰۰۰<\/td>/);
assert.doesNotMatch(partnerHtml, /PRIVATE-WHOLESALE-LABEL|سنگ سبلان|بلوار دکتر حسابی|شماره فاکتور سپیدار/);
console.log('operational PDF content, currency, workshop confidentiality and escaped invoice rendering: PASS');
