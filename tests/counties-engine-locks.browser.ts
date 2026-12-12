import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import type * as Engine from '../src/engine.ts';

declare global {
  interface Window {
    CountiesEngine: typeof Engine;
    openGrade: (correct: boolean) => Promise<boolean>;
    releaseLock: () => void;
  }
}

const NAME_KEY = 'county-trainer:progress:v1:name';

async function openTabs(t: TestContext) {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../src/engine.ts', import.meta.url))],
    bundle: true, globalName: 'CountiesEngine', format: 'iife', platform: 'browser', write: false,
  });
  const server = createServer((request, response) => {
    if (request.url === '/engine.js') {
      response.setHeader('content-type', 'text/javascript');
      response.end(bundle.outputFiles[0].text);
    } else {
      response.setHeader('content-type', 'text/html');
      response.end('<!doctype html><title>Counties engine storage fixture</title><script src="/engine.js"></script>');
    }
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/`;
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  t.after(async () => { await browser.close(); });
  const context = await browser.newContext();
  const [first, second] = await Promise.all([context.newPage(), context.newPage()]);
  await Promise.all([first.goto(url), second.goto(url)]);
  return { first, second };
}

test('a stale localStorage cache cannot overwrite a grade even after acquiring the lock', { timeout: 30_000 }, async t => {
  const { first, second } = await openTabs(t);
  const seed = await first.evaluate(key => {
    const { addFive, loadProgress } = window.CountiesEngine;
    const raw = JSON.stringify(addFive(loadProgress('name'), ['cornwall']));
    localStorage.setItem(key, raw); // Existing v1 save, without a revision record.
    return raw;
  }, NAME_KEY);
  const winner = await first.evaluate(async key => {
    const { loadProgress, recordAttempt, saveProgress } = window.CountiesEngine;
    const previous = loadProgress('name');
    const saved = await saveProgress('name', previous, recordAttempt(previous, 'cornwall', true));
    return saved && localStorage.getItem(key);
  }, NAME_KEY);
  assert.ok(winner && winner !== seed);
  const result = await second.evaluate(async ({ key, seed }) => {
    // Model a renderer that has not received the other tab's storage event
    // but, like Chrome, immediately sees its own writes.
    const { getItem, setItem } = Storage.prototype;
    let writes = 0;
    Storage.prototype.getItem = function (name) {
      return name === key && !writes ? seed : getItem.call(this, name);
    };
    Storage.prototype.setItem = function (name, value) {
      if (name === key) writes++;
      setItem.call(this, name, value);
    };
    const { loadProgress, recordAttempt, saveProgress } = window.CountiesEngine;
    const previous = loadProgress('name');
    const saved = await saveProgress('name', previous, recordAttempt(previous, 'cornwall', false));
    return { saved, writes };
  }, { key: NAME_KEY, seed });
  assert.deepEqual(result, { saved: false, writes: 0 });
  await second.reload();
  assert.equal(await second.evaluate(key => localStorage.getItem(key), NAME_KEY), winner);
});

test('a refused write rolls back its revision; a denied readback can retry without a duplicate write', { timeout: 30_000 }, async t => {
  const { first } = await openTabs(t);
  const result = await first.evaluate(async key => {
    const { addFive, loadProgress, recordAttempt, saveProgress } = window.CountiesEngine;
    const blank = loadProgress('name');
    const previous = addFive(blank, ['cornwall']);
    if (!await saveProgress('name', blank, previous)) throw new Error('Enrollment failed');
    const updated = recordAttempt(previous, 'cornwall', false);
    const save = () => saveProgress('name', previous, updated);
    const { getItem, setItem } = Storage.prototype;
    let writes = 0;
    Storage.prototype.setItem = function (name, value) {
      if (name === key && ++writes === 1) throw new DOMException('Quota', 'QuotaExceededError');
      setItem.call(this, name, value);
      Storage.prototype.getItem = () => {
        Storage.prototype.getItem = getItem;
        throw new DOMException('Readback denied', 'SecurityError');
      };
    };
    const results = [await save(), await save(), await save(), await save()];
    return { results, writes, attempts: loadProgress('name').reviewLog?.length };
  }, NAME_KEY);
  assert.deepEqual(result, { results: [false, false, true, false], writes: 2, attempts: 1 });
});

test('real origin-wide locks serialize concurrent first grades and leave one durable attempt after reload', { timeout: 30_000 }, async (t) => {
  const { first, second } = await openTabs(t);
  assert.equal(await first.evaluate(async () => {
    const { addFive, loadProgress, saveProgress } = window.CountiesEngine;
    const blank = loadProgress('name');
    return saveProgress('name', blank, addFive(blank, ['cornwall'], new Date('2026-01-01T12:00:00Z')));
  }), true);

  await Promise.all([first, second].map(page => page.evaluate(() => {
    const { loadProgress, recordAttempt, saveProgress } = window.CountiesEngine;
    const previous = loadProgress('name');
    window.openGrade = correct => saveProgress('name', previous,
      recordAttempt(previous, 'cornwall', correct, new Date('2026-01-01T12:00:00Z')));
  })));
  await first.evaluate(key => new Promise<void>(acquired => {
    void navigator.locks.request(key, () => new Promise<void>(release => {
      window.releaseLock = release;
      acquired();
    }));
  }), NAME_KEY);
  const before = await first.evaluate(key => localStorage.getItem(key), NAME_KEY);
  const grades = Promise.all([first.evaluate(() => window.openGrade(false)), second.evaluate(() => window.openGrade(true))]);
  try {
    const queued = await first.evaluate(async key => {
      const deadline = performance.now() + 4_000;
      do {
        const { pending } = await navigator.locks.query();
        if (pending?.filter(lock => lock.name === key).length === 2) return true;
        await new Promise(resolve => setTimeout(resolve, 10));
      } while (performance.now() < deadline);
      return false;
    }, NAME_KEY);
    assert.equal(queued, true, 'Both grades must queue behind the held lock');
    assert.equal(await second.evaluate(key => localStorage.getItem(key), NAME_KEY), before);
    // The other direction uses a different lock and is still writable.
    assert.equal(await second.evaluate(async () => {
      const { addFive, loadProgress, saveProgress } = window.CountiesEngine;
      const blank = loadProgress('find');
      return saveProgress('find', blank, addFive(blank, ['kent'], new Date('2026-01-01T12:00:00Z')));
    }), true);
  } finally {
    await first.evaluate(() => { window.releaseLock(); });
  }
  const committed = await grades;
  assert.deepEqual([...committed].sort(), [false, true], 'The second grade must reject its stale snapshot');
  await second.reload();
  const state = await second.evaluate(() => {
    const { loadProgress } = window.CountiesEngine;
    const name = loadProgress('name');
    const find = loadProgress('find');
    return { log: name.reviewLog, retries: name.retryQueue, reps: name.cards.cornwall?.reps, find: Object.keys(find.cards) };
  });
  assert.deepEqual(state, {
    log: ['2026-01-01T12:00:00.000Z'], retries: committed[0] ? ['cornwall'] : undefined, reps: 1, find: ['kent'],
  });
});
