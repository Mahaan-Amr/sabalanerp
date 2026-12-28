import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import axios from 'axios';
import smsService, { type SmsTemplateParameter } from '../smsService';
import { smsSubmissionIsUnknown } from '../smsSubmission';

const phoneNumber = '09120000000';
const Constructor = smsService.constructor as new () => typeof smsService;

function offlineGateway(t: TestContext) {
  const saved = process.env;
  process.env = {
    ...saved, NODE_ENV: 'test', SMS_IR_ENVIRONMENT: 'sandbox', SMS_IR_API_KEY: 'test-only',
    SMS_IR_API_URL: 'https://sms.invalid', SMS_IR_DISPATCH_EXIT_MANUAL_RETRY_TEMPLATE_ID: '',
    SMS_IR_SALES_INVOICE_BUYER_TEMPLATE_ID: '123', SMS_IR_DISPATCH_DELIVERY_RECEIPT_TEMPLATE_ID: '456',
  };
  t.after(() => { process.env = saved; });
  const requests: { templateId: number; parameters: SmsTemplateParameter[] }[] = [];
  t.mock.method(axios, 'post', async (_url: string, body: typeof requests[number]) => {
    requests.push(body);
    return { data: { status: 1, data: { messageId: 321 } } };
  });
  return { gateway: new Constructor(), requests };
}

test('overlong contract numbers fail definitively without transmitting or exposing the value', async t => {
  const { gateway, requests } = offlineGateway(t);
  const contractNumber = '9'.repeat(26);
  const result = await gateway.sendContractConfirmationMessage({ phoneNumber, contractNumber, customerName: 'رضا', code: '123456' });
  assert.equal(requests.length, 0);
  assert.equal(result.success, false);
  assert.equal(smsSubmissionIsUnknown(result), false);
  assert.match(result.error!, /^SMS_PARAMETER_LIMIT/);
  assert.ok(!JSON.stringify(result).includes(contractNumber));
});

test('contract confirmation preserves 25 characters and substitutes only a longer customer name', async t => {
  const { gateway, requests } = offlineGateway(t);
  const contractNumber = '1'.repeat(25);
  for (const customerName of ['ب'.repeat(25), 'ب'.repeat(26)]) {
    const result = await gateway.sendContractConfirmationMessage({ phoneNumber, contractNumber, customerName, code: '123456' });
    assert.equal(result.messageId, 321);
  }
  assert.equal(requests[0].parameters[0].value, 'ب'.repeat(25));
  assert.deepEqual(requests[1].parameters, [
    { name: 'Name', value: 'مشتری گرامی' },
    { name: 'ContractNumber', value: contractNumber },
    { name: 'Code', value: '123456' },
  ]);
});

test('manual exit retries default to the approved template with the original dispatch number and plate', async t => {
  const { gateway, requests } = offlineGateway(t);
  await gateway.sendDispatchExitManualRetryNotice({ phoneNumber, dispatchNumber: '123', vehiclePlate: '12ع345 ایران 11' });
  assert.equal(requests[0].templateId, 342946);
  assert.deepEqual(requests[0].parameters, [
    { name: 'DNO', value: '123' }, { name: 'PLATE', value: '12ع345 ایران 11' },
  ]);
});

test('long invoice numbers, receipt descriptions and hiring details all stop before HTTP', async t => {
  const { gateway, requests } = offlineGateway(t);
  const long = 'الف'.repeat(10);
  const results = [
    await gateway.sendDispatchDeliveryReceipt({
      phoneNumber, reference: '123', code: '123456', expiresAt: new Date(), driverName: null,
      vehiclePlate: null, projectName: long, invoiceNumber: '123',
    }),
    await gateway.sendHiringCorrection({ phoneNumber, details: long, replacementCode: '123456' }),
    await gateway.sendSalesInvoiceBuyerConfirmation({
      phoneNumber, invoiceNumber: long, token: '7hP2mN8qL4vR9xT6cK3sWQ', code: '123456',
    }),
  ];
  for (const result of results) {
    assert.equal(result.success, false);
    assert.equal(smsSubmissionIsUnknown(result), false);
    assert.match(result.error!, /^SMS_PARAMETER_LIMIT/);
  }
  assert.equal(requests.length, 0);
});

test('deployed legacy override resolves to the approved manual retry template', async t => {
  const { requests } = offlineGateway(t);
  process.env.SMS_IR_DISPATCH_EXIT_MANUAL_RETRY_TEMPLATE_ID = '3429496';
  await new Constructor().sendDispatchExitManualRetryNotice({ phoneNumber, dispatchNumber: '123', vehiclePlate: '12ع345 ایران 11' });
  assert.equal(requests[0].templateId, 342946);
});

test('missing manual retry, cancellation, receipt and invoice templates return a classified rejection without posting', async t => {
  const { requests } = offlineGateway(t);
  process.env.SMS_IR_DISPATCH_DELIVERY_RECEIPT_TEMPLATE_ID = '';
  process.env.SMS_IR_CONTRACT_CANCEL_TEMPLATE_ID = '-1';
  process.env.SMS_IR_DISPATCH_EXIT_MANUAL_RETRY_TEMPLATE_ID = 'invalid';
  process.env.SMS_IR_SALES_INVOICE_BUYER_TEMPLATE_ID = 'invalid';
  const gateway = new Constructor();
  const results = [
    await gateway.sendDispatchExitManualRetryNotice({ phoneNumber, dispatchNumber: '123', vehiclePlate: '12ع345 ایران 11' }),
    await gateway.sendContractCancellationMessage({ phoneNumber, contractNumber: '123' }),
    await gateway.sendDispatchDeliveryReceipt({
      phoneNumber, reference: '123', code: '123456', expiresAt: new Date(), driverName: null,
      vehiclePlate: null, projectName: null, invoiceNumber: '123',
    }),
    await gateway.sendSalesInvoiceBuyerConfirmation({
      phoneNumber, invoiceNumber: '123', token: '7hP2mN8qL4vR9xT6cK3sWQ', code: '123456',
    }),
  ];
  assert.equal(requests.length, 0);
  for (const result of results) {
    assert.equal(result.submissionSkipped, true);
    assert.equal(result.errorCode, 'SMS_TEMPLATE_MISSING');
  }
});
