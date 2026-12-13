import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import * as engine from '../src/engine.ts';
import { addFive, loadMode, recordAttempt, saveMode } from '../src/engine.ts';

const MODE_KEY = 'county-trainer:mode:v1';
const NAME_KEY = 'county-trainer:progress:v1:name';
const FIND_KEY = 'county-trainer:progress:v1:find';
const now = new Date('2026-01-01T12:00:00Z');

class MemoryStorage implements Storage {
  readonly entries = new Map<string, string>();
  failReads = false;
  failWrites = false;
  failNextReadback = false;
  private readbackDenied = false;
  writes = 0;

  get length(): number { return this.entries.size; }
  clear(): void { this.entries.clear(); }
  key(index: number): string | null { return [...this.entries.keys()][index] ?? null; }
  removeItem(key: string): void { this.entries.delete(key); }
  getItem(key: string): string | null {
    if (this.failReads || this.readbackDenied) {
      this.readbackDenied = false;
      throw new Error('Storage read denied');
    }
    return this.entries.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (this.failWrites) throw new Error('Storage quota reached');
    this.writes++;
    this.entries.set(key, value);
    if (this.failNextReadback) {
      this.failNextReadback = false;
      this.readbackDenied = true;
    }
  }
}

function installStorage(t: TestContext): MemoryStorage {
  const storage = new MemoryStorage();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  return storage;
}

test('loads the default mode without a write and persists only an explicit preference', (t) => {
  const storage = installStorage(t);
  assert.equal(loadMode(), 'name');
  assert.equal(storage.writes, 0);
  assert.equal(saveMode('find'), true);
  assert.equal(storage.getItem(MODE_KEY), 'find');
  assert.equal(loadMode(), 'find');
  assert.equal(saveMode('name'), true);
  assert.equal(loadMode(), 'name');
});

test('an unsupported mode preference defaults safely without overwriting its original bytes', t => {
  const storage = installStorage(t);
  const unknownMode = '{"version":2,"mode":"something-new"}';
  storage.entries.set(MODE_KEY, unknownMode);
  assert.equal(loadMode(), 'name');
  assert.equal(saveMode('find'), false);
  assert.equal(storage.getItem(MODE_KEY), unknownMode);
  assert.equal(storage.writes, 0);
});

test('unreadable progress throws and cannot be written through a cached snapshot', async t => {
  const storage = installStorage(t);
  const start = engine.loadProgress('name');
  storage.failReads = true;
  assert.throws(() => engine.loadProgress('name'), /read denied/);
  assert.equal(await engine.saveProgress('name', start, addFive(start, ['cornwall'], now)), false);
  assert.equal(storage.writes, 0);
});

test('persists each mode in its own versioned key, rehydrating FSRS dates on reload', async (t) => {
  const storage = installStorage(t);
  assert.equal(typeof engine.loadProgress, 'function', 'Progress storage not implemented');
  const priorName = engine.loadProgress('name');
  const priorFind = engine.loadProgress('find');
  const enrolled = addFive(priorName, ['cornwall', 'kent'], now);
  assert.deepEqual(engine.loadProgress('name'), priorName);
  assert.equal(storage.writes, 0);
  assert.equal(await engine.saveProgress('name', priorName, enrolled), true);
  const wrong = recordAttempt(enrolled, 'cornwall', false, now);
  assert.equal(await engine.saveProgress('name', enrolled, wrong), true);
  assert.equal(storage.writes, 2);
  assert.deepEqual(engine.loadProgress('find'), priorFind);
  assert.equal(storage.getItem(FIND_KEY), null);
  const nameBytes = storage.getItem(NAME_KEY);
  assert.ok(nameBytes);
  assert.ok(nameBytes.includes('"version":1'));
  const reloaded = engine.loadProgress('name');
  assert.deepEqual(reloaded, wrong);
  assert.ok(reloaded.cards.cornwall?.due instanceof Date);
  assert.ok(reloaded.cards.cornwall?.last_review instanceof Date);
  assert.notStrictEqual(reloaded.cards.cornwall?.due, wrong.cards.cornwall?.due);
  const find = addFive(priorFind, ['devon'], now);
  assert.equal(await engine.saveProgress('find', priorFind, find), true);
  assert.deepEqual(engine.loadProgress('find'), find);
  assert.equal(storage.getItem(NAME_KEY), nameBytes);
});

test('rejects malformed or unsupported progress without resetting or changing its exact bytes', async (t) => {
  const storage = installStorage(t);
  const empty = engine.loadProgress('name');
  const fresh = addFive(empty, ['cornwall', 'kent'], now);
  const graded = recordAttempt(fresh, 'cornwall', false, now);
  const invalid = [
    '{',
    JSON.stringify({ ...graded, version: 2 }),
    JSON.stringify({ ...graded, cards: { ...graded.cards, kent: { ...graded.cards.kent, due: 'bad date' } } }),
    JSON.stringify({ ...graded, cards: { CORNWALL: graded.cards.cornwall } }),
    JSON.stringify({ ...graded, reviewLog: 'not an array' }),
    JSON.stringify({ ...graded, reviewLog: ['2026-02-31T12:00:00.000Z'] }),
    JSON.stringify({ ...graded, reviewCountries: { '01': 'cornwall' } }),
    JSON.stringify({ ...graded, reviewCountries: { 1: 'cornwall' } }),
    JSON.stringify({ ...graded, reviewCountries: { 0: 'CORNWALL' } }),
    JSON.stringify({ ...graded, retryQueue: ['cornwall', 'cornwall'] }),
    JSON.stringify({ ...graded, retryQueue: ['kent'] }),
    JSON.stringify({ ...graded, retryQueue: ['devon'] }),
  ];
  for (const raw of invalid) {
    storage.entries.set(NAME_KEY, raw);
    assert.throws(() => engine.loadProgress('name'), `Accepted bad bytes: ${raw}`);
    assert.equal(await engine.saveProgress('name', empty, fresh), false);
    assert.equal(storage.getItem(NAME_KEY), raw);
    assert.deepEqual(engine.knownCodes(engine.loadProgress('find')), []);
  }
  assert.equal(storage.writes, 0);
});

test('a refused attempt save leaves the pre-grade state intact across reload and is safe to retry', async (t) => {
  const storage = installStorage(t);
  const empty = engine.loadProgress('name');
  const enrolled = addFive(empty, ['cornwall'], now);
  assert.equal(await engine.saveProgress('name', empty, enrolled), true);
  const wrong = recordAttempt(enrolled, 'cornwall', false, now);
  const before = storage.getItem(NAME_KEY);
  storage.failWrites = true;
  assert.equal(await engine.saveProgress('name', enrolled, wrong), false);
  assert.equal(storage.getItem(NAME_KEY), before);
  assert.deepEqual(engine.loadProgress('name'), enrolled);
  storage.failWrites = false;
  assert.equal(await engine.saveProgress('name', enrolled, wrong), true);
  assert.equal(await engine.saveProgress('name', enrolled, wrong), false);
  assert.equal(storage.writes, 2);
  const reloaded = engine.loadProgress('name');
  assert.deepEqual(reloaded.reviewLog, [now.toISOString()]);
  assert.equal(reloaded.retryQueue, undefined);
  const due = reloaded.cards.cornwall?.due;
  assert.ok(due);
  const corrected = recordAttempt(reloaded, 'cornwall', true, due);
  assert.equal(await engine.saveProgress('name', reloaded, corrected), true);
  assert.deepEqual(engine.loadProgress('name'), corrected);
  assert.equal(corrected.cards.cornwall?.reps, 2);
  assert.deepEqual(corrected.reviewLog, [now.toISOString(), due.toISOString()]);
  assert.equal(corrected.retryQueue, undefined);
});

test('retry after denied write verification acknowledges the same durable grade without writing it again', async (t) => {
  const storage = installStorage(t);
  const empty = engine.loadProgress('name');
  const enrolled = addFive(empty, ['cornwall'], now);
  assert.equal(await engine.saveProgress('name', empty, enrolled), true);
  const updated = recordAttempt(enrolled, 'cornwall', false, now);
  storage.failNextReadback = true;
  assert.equal(await engine.saveProgress('name', enrolled, updated), false);
  assert.deepEqual(engine.loadProgress('name'), updated);
  assert.equal(await engine.saveProgress('name', enrolled, updated), true);
  assert.equal(await engine.saveProgress('name', enrolled, updated), false);
  assert.equal(storage.writes, 2);
});

test('preserves unknown v1 fields on a no-op save and a real grade', async (t) => {
  const storage = installStorage(t);
  const source = engine.loadProgress('name');
  const enrolled = addFive(source, ['cornwall'], now);
  const raw = JSON.stringify({
    ...enrolled, extension: { label: 'retain' },
    cards: { cornwall: { ...enrolled.cards.cornwall, extension: { label: 'retain card extension' } } },
  }, null, 2);
  storage.entries.set(NAME_KEY, raw);
  const previous = engine.loadProgress('name');
  assert.equal(await engine.saveProgress('name', previous, previous), true);
  assert.equal(storage.getItem(NAME_KEY), raw);
  assert.equal(storage.writes, 0);
  assert.deepEqual(engine.getHeatmapData(previous), { reviews: [], due: [] });
  const next = recordAttempt(previous, 'cornwall', true, now);
  assert.equal(await engine.saveProgress('name', previous, next), true);
  const saved = storage.getItem(NAME_KEY);
  assert.ok(saved);
  const hydrated = engine.loadProgress('name');
  assert.deepEqual(hydrated.reviewLog, [now.toISOString()]);
  const decoded: unknown = JSON.parse(saved);
  assert.ok(engine.isRecord(decoded) && engine.isRecord(decoded.cards) && engine.isRecord(decoded.cards.cornwall));
  assert.deepEqual(decoded.extension, { label: 'retain' });
  assert.deepEqual(decoded.cards.cornwall.extension, { label: 'retain card extension' });
});
