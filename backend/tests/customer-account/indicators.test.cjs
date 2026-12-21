const test = require('node:test');
const fixture = require('./fixture.cjs');
test('one receipt, eleven measures, independent reservation and manager reversal', () =>
  fixture((ctx) => require('./allocation.cjs')(ctx, 'indicators')));
