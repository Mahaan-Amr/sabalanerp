const test = require('node:test');
const fixture = require('./fixture.cjs');
test('predecessor commit recovered in current browser', () =>
  fixture((ctx) => require('./allocation.cjs')(ctx, 'previous')));
