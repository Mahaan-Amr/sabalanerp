const test = require('node:test');
const fixture = require('./fixture.cjs');
test('prior dishonour stays linked and invoice stays settled', () =>
  fixture((ctx) => require('./allocation.cjs')(ctx, 'cheque')));
