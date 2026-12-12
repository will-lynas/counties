import { createEmptyCard, fsrs, Rating, State } from 'ts-fsrs';
import type { Card } from 'ts-fsrs';
import type { CalendarEntry } from './review-calendar-data.ts';

const VERSION = 1;
const scheduler = fsrs({ enable_fuzz: false });
type ReviewCountries = Readonly<Partial<Record<number, string>>>;

export interface ProgressData {
  cards: Readonly<Partial<Record<string, Card>>>;
  reviewLog?: readonly string[];
  reviewCountries?: ReviewCountries;
  retryQueue?: readonly string[];
}

export interface Progress extends ProgressData {
  version: typeof VERSION;
}

export type Mode = 'name' | 'find';

const MODE_KEY = 'county-trainer:mode:v1';
const progressKey = (mode: Mode) => `county-trainer:progress:v${VERSION}:${mode}`;

// Retain the exact source bytes for each snapshot, without serializing a token.
// After a confirmed save, the UI can use the updated snapshot as its next base.
type Snapshot = { key: string; raw: string | null };
const snapshots = new WeakMap<Progress, Snapshot>();
const unverified = new WeakMap<Progress, { base: Snapshot; raw: string }>();

export type SavedCard = Omit<Card, 'due' | 'last_review'> & { due: string; last_review?: string };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

const cardNumbers = [
  'stability', 'difficulty', 'elapsed_days', 'scheduled_days',
  'learning_steps', 'reps', 'lapses',
] as const satisfies readonly (keyof Card)[];

function isSavedCard(card: unknown): card is SavedCard {
  if (!isRecord(card) || typeof card.due !== 'string' ||
      !cardNumbers.every(key => typeof card[key] === 'number' && Number.isFinite(card[key]) && card[key] >= 0)) {
    return false;
  }
  if (card.state !== State.New && card.state !== State.Learning &&
      card.state !== State.Review && card.state !== State.Relearning) return false;
  return card.last_review === undefined ? card.state === State.New : typeof card.last_review === 'string';
}

function hydrateCard(card: unknown): Card {
  if (!isSavedCard(card) || !isTimestamp(card.due) ||
      (card.last_review !== undefined && !isTimestamp(card.last_review))) throw new Error('Invalid saved card');
  return { ...card, due: new Date(card.due), last_review: card.last_review === undefined ? undefined : new Date(card.last_review) };
}

function isTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const date = new Date(value);
  if (!Number.isFinite(+date)) return false;
  // JS normalizes some impossible dates (such as February 31); reject those.
  const iso = date.toISOString();
  return value === iso || value === iso.replace(/\.000Z$/, 'Z');
}

function isCountyCode(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z]+(?:-[a-z]+)*$/.test(value);
}

function isReviewIndex(index: unknown, length: number): index is ReviewCountries {
  return isRecord(index) && Object.entries(index).every(([i, code]) =>
    /^(0|[1-9]\d*)$/.test(i) && +i < length && isCountyCode(code));
}

function decodeProgress(raw: string): Progress {
  const data: unknown = JSON.parse(raw);
  if (!isRecord(data) || data.version !== VERSION || !isRecord(data.cards)) {
    throw new Error('Invalid or unsupported saved progress');
  }
  const cards = Object.fromEntries(Object.entries(data.cards).map(([code, saved]) => {
    if (!isCountyCode(code)) throw new Error('Invalid saved county code');
    return [code, hydrateCard(saved)];
  }));
  const { reviewLog, reviewCountries, retryQueue } = data;
  if (reviewLog !== undefined && (!Array.isArray(reviewLog) || !reviewLog.every(isTimestamp))) {
    throw new Error('Invalid review history');
  }
  if (reviewCountries !== undefined && !isReviewIndex(reviewCountries, reviewLog?.length ?? 0)) {
    throw new Error('Invalid review attribution');
  }
  if (retryQueue !== undefined && (!Array.isArray(retryQueue) ||
      !retryQueue.every(code => isCountyCode(code) && Object.hasOwn(cards, code) && !!cards[code]?.last_review) ||
      new Set(retryQueue).size !== retryQueue.length)) {
    throw new Error('Invalid retry queue');
  }
  return { ...data, version: VERSION, cards };
}

export function loadProgress(mode: Mode): Progress {
  const key = progressKey(mode);
  const raw = localStorage.getItem(key);
  const state: Progress = raw === null ? { version: VERSION, cards: {} } : decodeProgress(raw);
  snapshots.set(state, { key, raw });
  return state;
}

async function revision(raw: string | null): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw ?? ''));
  return btoa(String.fromCharCode(...new Uint8Array(hash)));
}

// Web Locks serialize writers, but not the propagation of localStorage caches
// between renderers. Only the revision lives in IndexedDB, never the game data.
async function commitRevision(base: Snapshot, raw: string | null, retry: boolean, write: () => boolean): Promise<boolean> {
  // Single-context, non-DOM storage has no cross-renderer cache. In a browser
  // fail closed if the transaction is unavailable, just as for Web Locks.
  if (typeof window === 'undefined' && typeof indexedDB === 'undefined') return write();
  const [before, after] = await Promise.all([revision(base.raw), revision(raw)]);
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('county-trainer:revisions', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('heads');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  try {
    return await new Promise<boolean>(resolve => {
      const tx = db.transaction('heads', 'readwrite');
      tx.oncomplete = () => resolve(true);
      tx.onabort = () => resolve(false);
      const heads = tx.objectStore('heads');
      const read = heads.get(base.key);
      read.onsuccess = () => {
        const head: unknown = read.result;
        // A missing head permits the first save of blank or pre-existing v1 data.
        if (head !== undefined && head !== before && !(retry && head === after)) {
          tx.abort();
          return;
        }
        // Stage the revision first. A refused localStorage write rolls it back.
        heads.put(after, base.key).onsuccess = () => {
          try { if (!write()) tx.abort(); }
          catch { tx.abort(); }
        };
      };
    });
  } finally { db.close(); }
}

export async function saveProgress(mode: Mode, previous: Progress, updated: Progress): Promise<boolean> {
  const base = snapshots.get(previous);
  if (base?.key !== progressKey(mode)) return false;
  try { return await saveSnapshot(base, previous === updated ? base.raw : JSON.stringify(updated), updated); }
  catch { return false; }
}

const intentPrefix = 'county-trainer:pending:';
type Intent = { id: string; bytes: string };

// Replay has no live UI snapshot. Both paths use the same lock, revision and byte checks.
async function saveSnapshot(base: Snapshot, raw: string | null, updated: Progress | undefined, intent?: Intent) {
  const { key } = base;
  try {
    const locks = globalThis.navigator?.locks;
    if (!locks) return false;
    if (raw !== null && raw !== base.raw) decodeProgress(raw);
    return await locks.request(key, async () => {
      const storage = globalThis.localStorage;
      const pending = intent && storage.getItem(intent.id);
      if (intent && pending !== intent.bytes) return !updated && pending === null;
      const current = storage.getItem(key);
      if (current !== base.raw && current !== raw) {
        // A competing save won. Never rebase an answer onto another question.
        if (updated || !intent || current === null) return false;
        decodeProgress(current);
        storage.removeItem(intent.id);
        return true;
      }
      const receipt = updated && unverified.get(updated);
      // An interrupted write can leave just the primary durable. Finish the
      // revision without writing the same answer a second time.
      const retry = current === raw && (!updated || (receipt?.base === base && receipt.raw === raw));
      if (!retry && current !== base.raw) return false;
      const committed = await commitRevision(base, raw, retry, () => {
        if (intent && storage.getItem(intent.id) !== intent.bytes) return false;
        if (storage.getItem(key) !== current) return false;
        if (raw !== null && raw !== current) {
          storage.setItem(key, raw);
          if (updated) unverified.set(updated, { base, raw });
        }
        return true;
      });
      if (!committed || storage.getItem(key) !== raw) return false;
      if (intent && storage.getItem(intent.id) === intent.bytes) storage.removeItem(intent.id);
      if (updated) {
        unverified.delete(updated);
        snapshots.set(updated, { key, raw });
      }
      return true;
    });
  } catch { return false; }
}

// One immutable, independently keyed snapshot pair per UI action, including retries.
export function prepareProgressSave(mode: Mode, previous: Progress, updated: Progress) {
  let id: string | undefined;
  return async () => {
    const base = snapshots.get(previous);
    if (base?.key !== progressKey(mode)) return false;
    const after = JSON.stringify(updated);
    const bytes = JSON.stringify({ version: 1, mode, before: base.raw, after });
    if (!id) {
      const key = intentPrefix + crypto.randomUUID();
      if (localStorage.getItem(key) !== null) return false;
      localStorage.setItem(key, bytes);
      id = key;
    }
    if (localStorage.getItem(id) !== bytes) return false;
    return saveSnapshot(base, after, updated, { id, bytes });
  };
}

export async function recoverProgress(mode: Mode) {
  const pending: { intent: Intent; before: string | null; after: string }[] = [];
  for (const id of Object.keys(localStorage).filter(key => key.startsWith(intentPrefix))) {
    const bytes = localStorage.getItem(id);
    if (bytes === null) continue;
    const data: unknown = JSON.parse(bytes);
    // An unattributable intent could belong to either deck. Fail closed before replaying anything.
    if (!isRecord(data) || (data.mode !== 'name' && data.mode !== 'find')) throw new Error('Invalid pending save');
    if (data.mode !== mode) continue;
    if (data.version !== VERSION || !(data.before === null || typeof data.before === 'string') || typeof data.after !== 'string') {
      throw new Error('Invalid pending save');
    }
    pending.push({ intent: { id, bytes }, before: data.before, after: data.after });
  }
  for (const { intent, before, after } of pending) {
    if (before !== null) decodeProgress(before);
    if (!await saveSnapshot({ key: progressKey(mode), raw: before }, after, undefined, intent)) {
      throw new Error('Could not recover progress');
    }
  }
}

export function loadMode(): Mode {
  try { return localStorage.getItem(MODE_KEY) === 'find' ? 'find' : 'name'; }
  catch { return 'name'; }
}

export function saveMode(mode: Mode): boolean {
  try {
    const storage = globalThis.localStorage;
    const current = storage.getItem(MODE_KEY);
    if (current !== null && current !== 'name' && current !== 'find') return false;
    if (current === mode) return true;
    storage.setItem(MODE_KEY, mode);
    return storage.getItem(MODE_KEY) === mode;
  } catch { return false; }
}

export function knownCodes(state: Pick<ProgressData, 'cards'>) {
  return Object.keys(state.cards);
}

// Sort oldest first; stable sort keeps enrollment order when due dates tie.
type DueCards = { cards: Readonly<Partial<Record<string, Pick<Card, 'due'>>>> };
type AllowedCodes = ReadonlySet<string>;

export function getDue(state: DueCards, now = new Date(), allowed?: AllowedCodes) {
  return Object.entries(state.cards)
    .filter((entry): entry is [string, Pick<Card, 'due'>] => {
      const [code, card] = entry;
      return card !== undefined && (!allowed || allowed.has(code)) && card.due <= now;
    })
    .sort(([, a], [, b]) => a.due.getTime() - b.due.getTime())
    .map(([code]) => code);
}

export function nextDue(state: DueCards, allowed?: AllowedCodes) {
  let earliest: Date | null = null;
  for (const [code, card] of Object.entries(state.cards)) {
    if (!card || (allowed && !allowed.has(code))) continue;
    const { due } = card;
    if (earliest === null || due < earliest) earliest = due;
  }
  return earliest === null ? null : new Date(earliest);
}

export function addFive(state: Progress, orderedCodes: Iterable<string>, now = new Date()): Progress {
  const cards = new Map(Object.entries(state.cards));
  const startingSize = cards.size;
  for (const code of orderedCodes) {
    if (cards.has(code)) continue;
    cards.set(code, createEmptyCard(new Date(now)));
    if (cards.size - startingSize === 5) break;
  }
  return cards.size === startingSize ? state : { ...state, cards: Object.fromEntries(cards) };
}

export function getPracticeQueues(state: ProgressData, now: Date, allowed?: AllowedCodes) {
  const pending = new Set(state.retryQueue);
  return {
    // A pending retry keeps its FIFO slot even if its scheduled due time arrives.
    due: getDue(state, now, allowed).filter(code => !pending.has(code)),
    retries: [...pending].filter(code => !allowed || allowed.has(code)),
  };
}

function grade(state: Progress, code: string, correct: boolean, now = new Date()): Progress {
  if (!Object.hasOwn(state.cards, code)) return state;
  const rating = correct ? Rating.Good : Rating.Again;
  const current = state.cards[code];
  if (!current) return state;
  const { card } = scheduler.next(current, new Date(now), rating);
  return logAttempt({ ...state, cards: { ...state.cards, [code]: card } }, code, now);
}

export function recordAttempt(state: Progress, code: string, correct: boolean, now = new Date()): Progress {
  if (!Object.hasOwn(state.cards, code)) return state;
  const card = state.cards[code];
  if (!card) return state;
  const queue = state.retryQueue ?? [];
  const retry = queue.includes(code);
  // Early retries are practice only. If already due, this one attempt also fulfills
  // the scheduled review; never replace the original Again or grade the click twice.
  const updated = !retry || card.due <= now
    ? grade(state, code, correct, now)
    : logAttempt(state, code, now);
  if (correct && !retry) return updated;
  const retryQueue = queue.filter(item => item !== code);
  if (!correct) retryQueue.push(code);
  return { ...updated, retryQueue };
}

function logAttempt(state: Progress, code: string, now: Date): Progress {
  const log = state.reviewLog ?? [];
  return {
    ...state,
    reviewLog: [...log, new Date(now).toISOString()],
    // Sparse annotations leave v1 timestamps readable by older builds and never guess older countries.
    reviewCountries: { ...state.reviewCountries, [log.length]: code },
  };
}

export function getRecallNow(card: Card, now: Date) {
  if (!card.last_review || card.state === State.New || card.stability <= 0) return null;
  const recall = scheduler.get_retrievability(card, now, false);
  return Number.isFinite(recall) ? recall : null;
}

export function getHeatmapData(state: ProgressData, allowed?: AllowedCodes, { includeUnassigned = !allowed } = {}) {
  const reviews: CalendarEntry<string>[] = [];
  for (const [index, at] of (state.reviewLog ?? []).entries()) {
    const code = state.reviewCountries?.[index];
    if (code === undefined ? includeUnassigned : !allowed || allowed.has(code)) reviews.push({ at });
  }
  return {
    reviews,
    due: Object.entries(state.cards)
      .flatMap(([code, card]) => (!allowed || allowed.has(code)) && card && card.state !== State.New
        ? [{ at: new Date(card.due) }] : []),
  };
}
