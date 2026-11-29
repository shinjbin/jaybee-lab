import test from 'node:test';
import assert from 'node:assert/strict';
import { cumulativeFlow } from '../src/investorTrendData.mjs';

test('sorts dates and accumulates net purchases including sales and flat days', () => {
  assert.deepEqual(cumulativeFlow([
    { date: '2026-11-03', netQuantity: '-40' },
    { date: '2026-11-01', netQuantity: '100' },
    { date: '2026-11-02', netQuantity: '0' },
  ], 'netQuantity'), [
    { time: '2026-11-01', value: 100 },
    { time: '2026-11-02', value: 100 },
    { time: '2026-11-03', value: 60 },
  ]);
});
test('does not turn unavailable quantities into zero and uses the requested field', () => {
  const rows = [{ date: '2026-11-01', netQuantity: null, netAmount: '300000000' },
    { date: '2026-11-02', netQuantity: 'invalid', netAmount: '-500000000' }];
  assert.deepEqual(cumulativeFlow(rows, 'netQuantity'), []);
  assert.deepEqual(cumulativeFlow(rows, 'netAmount').map((row) => row.value), [300000000, -200000000]);
});
