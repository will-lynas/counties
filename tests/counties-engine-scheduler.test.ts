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

test('practices missed counties FIFO without rescheduling early retries, but grades at the due boundary', () => {
  assert.equal(typeof engine.recordAttempt, 'function', 'Attempt/retry workflow not implemented');
  const scheduler = fsrs({ enable_fuzz: false });
  const enrolled = engine.addFive(empty, firstFive, now);
  const firstGood = engine.recordAttempt(enrolled, 'greater-london', true, now);
  const wrongCornwall = engine.recordAttempt(firstGood, 'cornwall', false, now);
  const wrongKent = engine.recordAttempt(wrongCornwall, 'kent', false, now);
  const good = scheduler.next(createEmptyCard(now), now, Rating.Good).card;
  const again = scheduler.next(createEmptyCard(now), now, Rating.Again).card;
  assert.deepEqual(card(wrongKent, 'greater-london'), good);
  assert.deepEqual(card(wrongKent, 'cornwall'), again);
  assert.deepEqual(card(wrongKent, 'kent'), again);
  assert.ok(now < again.due && again.due < good.due);
  assert.deepEqual(engine.getPracticeQueues(wrongKent, now), {
    due: ['devon', 'north-yorkshire'], retries: ['cornwall', 'kent'],
  });
  const retryWrong = engine.recordAttempt(wrongKent, 'cornwall', false, now);
  assert.deepEqual(retryWrong.retryQueue, ['kent', 'cornwall']);
  assert.deepEqual(card(retryWrong, 'cornwall'), again);
  const retryRight = engine.recordAttempt(retryWrong, 'kent', true, now);
  assert.deepEqual(retryRight.retryQueue, ['cornwall']);
  assert.deepEqual(card(retryRight, 'kent'), again);
  assert.deepEqual(engine.getPracticeQueues(retryRight, again.due, new Set(['cornwall', 'kent'])), {
    due: ['kent'], retries: ['cornwall'],
  });
  const dueRetry = engine.recordAttempt(retryRight, 'cornwall', true, again.due);
  assert.deepEqual(card(dueRetry, 'cornwall'), scheduler.next(again, again.due, Rating.Good).card);
  assert.deepEqual(dueRetry.retryQueue, []);
  const graduated = engine.recordAttempt(dueRetry, 'greater-london', true, good.due);
  assert.deepEqual(card(graduated, 'greater-london'), scheduler.next(good, good.due, Rating.Good).card);
  assert.equal(card(graduated, 'greater-london').state, State.Review);
  assert.deepEqual(graduated.reviewLog, Array(5).fill(now.toISOString()).concat(again.due.toISOString(), good.due.toISOString()));
  assert.deepEqual(graduated.reviewCountries, {
    0: 'greater-london', 1: 'cornwall', 2: 'kent', 3: 'cornwall', 4: 'kent', 5: 'cornwall', 6: 'greater-london',
  });
  assert.strictEqual(engine.recordAttempt(graduated, 'bristol', false, now), graduated);
});

test('heatmap counts every attempt but displays only the latest scheduled due for each reviewed county', () => {
  assert.equal(typeof engine.getHeatmapData, 'function', 'Calendar projection not implemented');
  const enrolled = engine.addFive(empty, firstFive, now);
  assert.deepEqual(engine.getHeatmapData(enrolled), { reviews: [], due: [] });
  const missed = engine.recordAttempt(enrolled, 'cornwall', false, now);
  const corrected = engine.recordAttempt(missed, 'cornwall', true, now);
  const reviewedKent = engine.recordAttempt(corrected, 'kent', true, now);
  const reviewTime = card(reviewedKent, 'cornwall').due;
  const rescheduled = engine.recordAttempt(reviewedKent, 'cornwall', true, reviewTime);
  assert.deepEqual(engine.getHeatmapData(rescheduled), {
    reviews: [...Array.from({ length: 3 }, () => ({ at: now.toISOString() })), { at: reviewTime.toISOString() }],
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
