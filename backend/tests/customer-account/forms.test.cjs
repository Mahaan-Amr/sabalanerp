const test = require('node:test');
const fixture = require('./fixture.cjs');
const operations = require('./operations.cjs');
test('customer treasury operations and competing writers', async (t) =>
  fixture(async (ctx) => {
    await t.test('authenticated allocation races', (t) => require('./races.cjs')(t, ctx));
    await t.test('reservation errors identify the affected contract', () => require('./reservationFields.cjs')(ctx));
    await t.test('bank, mixed card payment and fee', () => operations(ctx, require('./receipts.cjs')));
    await t.test('cheque, cash, correction, refund, set balance, debit and credit', () =>
      operations(ctx, require('./extra.cjs')),
    );
    await t.test('opening, partial collection and dishonour', () => operations(ctx, require('./forms.cjs')));
  }));
