import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getHeatmapData } from '../src/engine.ts';

test('heatmap can exclude unassigned reviews without restricting counties', () => {
  const reviewLog = ['2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z'];
  const state = { cards: {}, reviewLog, reviewCountries: { 1: 'kent' } };
  assert.deepEqual(getHeatmapData(state).reviews, reviewLog.map(at => ({ at })));
  assert.deepEqual(getHeatmapData(state, undefined, { includeUnassigned: false }).reviews, [{ at: reviewLog[1] }]);
});
