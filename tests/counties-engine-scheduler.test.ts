import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEmptyCard, fsrs, Rating, State } from 'ts-fsrs';
import * as engine from '../src/engine.ts';
import type { Progress } from '../src/engine.ts';

const now = new Date('2026-01-01T12:00:00Z');
const empty: Progress = { version: 1, cards: {} };
const codes = ['cornwall', 'cornwall', 'kent', 'greater-london', 'devon', 'north-yorkshire', 'bristol', 'shropshire'];
const firstFive = ['cornwall', 'kent', 'greater-london', 'devon', 'north-yorkshire'];

function card(state: Progress, code: string) {
  const result = state.cards[code];
  assert.ok(result, `Missing FSRS card for ${code}`);
  return result;
}

test('enrolls up to five unseen counties in order, due immediately (Flags parity)', () => {
  assert.equal(typeof engine.addFive, 'function', 'Enrollment not implemented');
  const first = engine.addFive(empty, codes, now);
  assert.deepEqual(engine.knownCodes(empty), []);
  assert.deepEqual(engine.getDue(empty, now), []);
  assert.equal(engine.nextDue(empty), null);
  assert.deepEqual(engine.knownCodes(first), firstFive);
  assert.deepEqual(engine.getDue(first, now), firstFive);
  assert.deepEqual(engine.getDue(first, new Date(+now - 1)), []);
  assert.deepEqual(engine.nextDue(first), now);
  assert.deepEqual(card(first, 'cornwall'), createEmptyCard(now));

  const later = new Date('2026-01-02T12:00:00Z');
  const second = engine.addFive(first, codes, later);
  assert.deepEqual(engine.knownCodes(second), [...firstFive, 'bristol', 'shropshire']);
  assert.deepEqual(engine.getDue(second, now), firstFive);
  assert.deepEqual(engine.getDue(second, later), engine.knownCodes(second));
  assert.deepEqual(engine.addFive(second, codes, later), second);
  const allowed = new Set(['bristol', 'shropshire']);
  assert.deepEqual(engine.getDue(second, later, allowed), ['bristol', 'shropshire']);
  assert.deepEqual(engine.nextDue(second, allowed), later);
});

const tenMinutesLater = new Date('2026-01-01T12:10:00Z');
const scheduler = fsrs({ enable_fuzz: false, learning_steps: ['10m'], relearning_steps: ['10m'], request_retention: 0.9 });

test('first Good schedules a review in two days', () => {
  const enrolled = engine.addFive(empty, ['cornwall'], now);
  const graded = engine.recordAttempt(enrolled, 'cornwall', true, now);
  const good = card(graded, 'cornwall');
  assert.equal(good.due.toISOString(), '2026-01-03T12:00:00.000Z');
  assert.equal(good.state, State.Review);
  assert.deepEqual(good, scheduler.next(card(enrolled, 'cornwall'), now, Rating.Good).card);
  assert.deepEqual(graded.reviewLog, [now.toISOString()]);
  assert.strictEqual(engine.recordAttempt(graded, 'bristol', false, now), graded);
});

test('Again schedules ten minutes on each learning miss and logs each answer', () => {
  const enrolled = engine.addFive(empty, ['cornwall'], now);
  const first = engine.recordAttempt(enrolled, 'cornwall', false, now);
  const again = card(first, 'cornwall');
  assert.equal(again.due.toISOString(), tenMinutesLater.toISOString());
  assert.equal(again.state, State.Learning);
  assert.deepEqual(again, scheduler.next(card(enrolled, 'cornwall'), now, Rating.Again).card);
  assert.deepEqual(engine.getDue(first, new Date(+tenMinutesLater - 1)), []);
  assert.deepEqual(engine.getDue(first, tenMinutesLater), ['cornwall']);
  const second = engine.recordAttempt(first, 'cornwall', false, tenMinutesLater);
  const repeated = card(second, 'cornwall');
  assert.equal(repeated.due.toISOString(), '2026-01-01T12:20:00.000Z');
  assert.deepEqual(repeated, scheduler.next(again, tenMinutesLater, Rating.Again).card);
  assert.equal(second.retryQueue, undefined);
  assert.deepEqual(second.reviewLog, [now.toISOString(), tenMinutesLater.toISOString()]);
  assert.deepEqual(second.reviewCountries, { 0: 'cornwall', 1: 'cornwall' });
});

test('a due Good after the first miss graduates in one day', () => {
  const enrolled = engine.addFive(empty, ['cornwall'], now);
  const first = engine.recordAttempt(enrolled, 'cornwall', false, now);
  const scheduledAt = card(first, 'cornwall').due;
  const second = engine.recordAttempt(first, 'cornwall', true, scheduledAt);
  assert.equal(card(second, 'cornwall').due.toISOString(), '2026-01-02T12:10:00.000Z');
  assert.equal(card(second, 'cornwall').state, State.Review);
  assert.deepEqual(second.reviewLog, [now.toISOString(), scheduledAt.toISOString()]);
});

test('legacy Learning step one counts a scheduled Again without changing the saved input card', () => {
  const legacy = fsrs({ enable_fuzz: false }).next(createEmptyCard(now), now, Rating.Good).card;
  assert.equal(legacy.state, State.Learning);
  assert.equal(legacy.learning_steps, 1);
  const snapshot = { version: 1, cards: { cornwall: legacy }, retryQueue: ['cornwall'] } satisfies Progress;
  const before = JSON.stringify(snapshot);
  const graded = engine.recordAttempt(snapshot, 'cornwall', false, legacy.due);
  const again = card(graded, 'cornwall');
  assert.equal(again.due.toISOString(), '2026-01-01T12:20:00.000Z');
  assert.equal(again.state, State.Learning);
  assert.equal(again.learning_steps, 0);
  assert.deepEqual(again, scheduler.next({ ...legacy, learning_steps: 0 }, legacy.due, Rating.Again).card);
  assert.deepEqual(graded.retryQueue, ['cornwall']);
  assert.equal(JSON.stringify(snapshot), before);
});

test('heatmap counts every attempt but displays only the latest scheduled due for each reviewed county', () => {
  assert.equal(typeof engine.getHeatmapData, 'function', 'Calendar projection not implemented');
  const enrolled = engine.addFive(empty, firstFive, now);
  assert.deepEqual(engine.getHeatmapData(enrolled), { reviews: [], due: [] });
  const missed = engine.recordAttempt(enrolled, 'cornwall', false, now);
  const reviewedKent = engine.recordAttempt(missed, 'kent', true, now);
  const reviewTime = card(reviewedKent, 'cornwall').due;
  const rescheduled = engine.recordAttempt(reviewedKent, 'cornwall', true, reviewTime);
  assert.deepEqual(engine.getHeatmapData(rescheduled), {
    reviews: [{ at: now.toISOString() }, { at: now.toISOString() }, { at: reviewTime.toISOString() }],
    due: [{ at: card(rescheduled, 'cornwall').due }, { at: card(rescheduled, 'kent').due }],
  });
  assert.deepEqual(engine.getHeatmapData(rescheduled, new Set(['kent'])), {
    reviews: [{ at: now.toISOString() }], due: [{ at: card(rescheduled, 'kent').due }],
  });
});

test('recall is absent for new cards and uses the Flags FSRS retrievability for reviewed cards', () => {
  assert.equal(typeof engine.getRecallNow, 'function', 'Recall projection not implemented');
  const enrolled = engine.addFive(empty, firstFive, now);
  const first = engine.recordAttempt(enrolled, 'cornwall', true, now);
  const graduated = engine.recordAttempt(first, 'cornwall', true, card(first, 'cornwall').due);
  const learned = card(graduated, 'cornwall');
  assert.equal(engine.getRecallNow(card(enrolled, 'cornwall'), now), null);
  assert.equal(engine.getRecallNow(learned, learned.due), fsrs({ enable_fuzz: false }).get_retrievability(learned, learned.due, false));
});
