import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listLocalDispatchSms, localDispatchSmsInboxEnabled } from '../localDispatchSmsInbox';

test('captures driver and buyer messages in the local sandbox and replaces the previous code on resend', async () => {
  const local = { NODE_ENV: 'development', COMPOSE_PROJECT_NAME: 'sabalanerp-local',
    SMS_IR_ENVIRONMENT: 'sandbox', LOCAL_DISPATCH_SMS_INBOX: '1',
    SMS_IR_API_KEY: '', SMS_IR_SALES_INVOICE_BUYER_TEMPLATE_ID: '488762' };
  assert.equal(localDispatchSmsInboxEnabled(local), true);
  assert.equal(localDispatchSmsInboxEnabled({ ...local, NODE_ENV: 'production' }), false);
  assert.equal(localDispatchSmsInboxEnabled({ ...local, COMPOSE_PROJECT_NAME: 'sabalanerp' }), false);
  assert.equal(localDispatchSmsInboxEnabled({ ...local, SMS_IR_ENVIRONMENT: 'production' }), false);
  const previous = Object.fromEntries(Object.keys(local).map(key => [key, process.env[key]]));
  Object.assign(process.env, local);
  try {
    const { default: sms } = await import('../smsService');
    const phoneNumber = '09120000000';
    const token = '7hP2mN8qL4vR9xT6cK3sWQ';
    assert.equal((await sms.sendDispatchConfirmationOtp({ phoneNumber, dispatchNumber: '17', code: '123456' })).success, true);
    assert.equal((await sms.sendDispatchConfirmationOtp({ phoneNumber, dispatchNumber: '17', code: '654321' })).success, true);
    assert.equal((await sms.sendSalesInvoiceBuyerConfirmation({ phoneNumber, invoiceNumber: '9', token, code: '082731' })).success, true);
    assert.deepEqual(listLocalDispatchSms().map(({ kind, reference, code, buyerPath, recipient }) =>
      ({ kind, reference, code, buyerPath, recipient })), [
      { kind: 'BUYER', reference: '9', code: '082731', buyerPath: `/f/${token}`, recipient: '0912••••00' },
      { kind: 'DRIVER', reference: '17', code: '654321', buyerPath: undefined, recipient: '0912••••00' },
    ]);
    await sms.sendDispatchConfirmationOtp({ phoneNumber, dispatchNumber: '17', code: '654321', expiresAt: new Date(0) });
    assert.equal(listLocalDispatchSms().some(message => message.kind === 'DRIVER'), false);
    process.env.LOCAL_DISPATCH_SMS_INBOX = '0';
    assert.deepEqual(listLocalDispatchSms(), []);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
