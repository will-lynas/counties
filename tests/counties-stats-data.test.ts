import assert from 'node:assert/strict';
import test from 'node:test';
import { createEmptyCard, fsrs, Rating } from 'ts-fsrs';
import { counties } from '../src/counties.ts';
import { getStats } from '../src/stats-data.ts';

const now = new Date('2026-05-03T12:00:00Z');

test('England statuses and due-now count use only the supplied mode snapshot and catalogued counties', () => {
  const yesterday = new Date('2026-05-02T12:00:00Z');
  const tomorrow = new Date('2026-05-04T12:00:00Z');
  const scheduler = fsrs({ enable_fuzz: false });
  const reviewed = scheduler.next(createEmptyCard(yesterday), yesterday, Rating.Good).card;
  const state = { cards: {
    cornwall: { ...reviewed, difficulty: 4.04, scheduled_days: 14, due: now },
    kent: { ...reviewed, difficulty: 4.01, scheduled_days: 13, due: tomorrow },
    devon: createEmptyCard(yesterday),
    'greater-london': { ...reviewed, stability: 1e-10, difficulty: 11, last_review: now, due: tomorrow },
    'not-an-english-county': { ...reviewed, due: yesterday },
  } };
  const before = JSON.stringify(state);
  const stats = getStats(state, now);
  assert.equal(stats.total, counties.length);
  assert.deepEqual(stats.counts, { 'Not started': counties.length - 3, Learning: 2, Learnt: 1 });
  assert.equal(stats.dueNow, 1);
  assert.deepEqual(stats.rows.map(({ county }) => county.name), counties.map(({ name }) => name).sort((a, b) => a.localeCompare(b, 'en')));
  const rows = new Map(stats.rows.map(row => [row.county.code, row]));
  assert.deepEqual([rows.get('cornwall')?.status, rows.get('kent')?.status], ['Learnt', 'Learning']);
  assert.deepEqual([rows.get('devon')?.status, rows.get('devon')?.due, rows.get('devon')?.difficulty, rows.get('devon')?.recall], ['Not started', null, null, null]);
  assert.equal(rows.get('cornwall')?.due, now);
  assert.equal(rows.get('cornwall')?.difficulty, 4.04);
  assert.equal(rows.get('cornwall')?.recall, scheduler.get_retrievability(state.cards.cornwall, now, false));
  assert.equal(rows.get('greater-london')?.difficulty, null);
  assert.equal(rows.get('greater-london')?.recall, null);
  assert.equal(getStats({ cards: {} }, now).dueNow, 0);
  assert.equal(JSON.stringify(state), before);
});
