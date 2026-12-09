const assert = require('node:assert/strict');
const test = require('node:test');
const { scaleE2ETimeout } = require('./e2e-timeout.cjs');

test('scales an E2E timeout by a valid hosted-runner multiplier', () => {
  assert.equal(scaleE2ETimeout(120_000, '4'), 480_000);
});

test('falls back to the original timeout for invalid multipliers', () => {
  for (const multiplier of [undefined, '', '0', '-1', '1.5', '5', 'nope', 'Infinity']) {
    assert.equal(scaleE2ETimeout(120_000, multiplier), 120_000, String(multiplier));
  }
});
