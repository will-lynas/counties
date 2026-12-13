import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright-core';
import { createEmptyCard, fsrs, Rating } from 'ts-fsrs';

const origin = 'https://counties.test/';
const key = (mode = 'name') => `county-trainer:progress:v1:${mode}`;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const stored = (page: Page, mode = 'name') => page.evaluate(k => localStorage.getItem(k), key(mode));
const assets = new Map<string, { contentType: string; body: string | Buffer }>();
let browser: Browser;

before(async () => {
  const root = new URL('../', import.meta.url);
  assets.set(origin, { contentType: 'text/html', body: await readFile(new URL('index.html', root)) });
  const bundle = await build({ absWorkingDir: fileURLToPath(root), entryPoints: ['src/main.ts', 'src/style.css'],
    bundle: true, minify: true, format: 'esm', write: false, outdir: 'dist' });
  for (const asset of bundle.outputFiles) {
    const script = asset.path.endsWith('.js');
    assets.set(origin + (script ? 'src/main.ts' : 'src/style.css'),
      { contentType: script ? 'text/javascript' : 'text/css', body: asset.text });
  }
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/google-chrome' });
});
after(async () => { await browser.close(); });

async function open(t: TestContext) {
  const context = await browser.newContext();
  t.after(() => context.close());
  context.setDefaultTimeout(3000);
  await context.addInitScript(() => { Math.random = () => 0; });
  await context.route(origin + '**', route => route.fulfill(assets.get(route.request().url()) ?? { body: '' }));
  const page = await context.newPage();
  await page.goto(origin);
  return page;
}

async function hold(page: Page, mode: string) {
  const holder = await page.context().newPage();
  await holder.goto(origin + 'holder');
  await holder.evaluate(k => new Promise<void>(ready => {
    void navigator.locks.request(k, () => new Promise<void>(() => ready()));
  }), key(mode));
  return holder;
}

for (const mode of ['name', 'find']) for (const interrupt of ['reload', 'close']) {
  test(`${mode}: ${interrupt} under a held lock recovers enrollment and one grade before restoring practice`, async t => {
    let page = await open(t);
    if (mode === 'find') await button(page, 'Find it').click();
    for (const action of ['Learn 5 counties', 'Don’t know']) {
      const holder = await hold(page, mode);
      const previous = await stored(page, mode);
      await button(page, action).click();
      if (interrupt === 'close') {
        await page.close();
        page = await holder.context().newPage();
        await page.goto(origin);
      } else await page.reload();
      await holder.waitForFunction(async k => (await navigator.locks.query()).pending?.some(lock => lock.name === k), key(mode));
      assert.equal(await stored(page, mode), previous);
      assert.equal(await page.locator('#trainer').getAttribute('data-screen'), null);
      await holder.close();
      await page.getByText(`New · ${previous ? 4 : 5} remaining`).waitFor();
    }
    const raw = await stored(page, mode);
    assert.ok(raw);
    const state = JSON.parse(raw);
    assert.equal(state.cards.cornwall.reps, 1);
    assert.deepEqual(state.reviewLog, [state.cards.cornwall.last_review]);
    assert.deepEqual(state.reviewCountries, { 0: 'cornwall' });
    assert.equal(state.retryQueue, undefined);
    assert.equal(Date.parse(state.cards.cornwall.due) - Date.parse(state.cards.cornwall.last_review), 10 * 60_000);
    await page.reload();
    await page.getByText('New · 4 remaining').waitFor();
    assert.equal(await stored(page, mode), raw);
  });
}

test('startup replays legacy pending snapshot bytes without an early prompt', async t => {
  const page = await open(t);
  const at = new Date('2026-05-03T12:00:00Z');
  await page.clock.setFixedTime(at);
  const fresh = createEmptyCard(at);
  const missed = fsrs({ enable_fuzz: false }).next(fresh, at, Rating.Again).card;
  assert.equal(missed.due.toISOString(), '2026-05-03T12:01:00.000Z');
  const log = [at.toISOString()];
  const source = {
    version: 1, cards: { cornwall: fresh, kent: missed },
    reviewLog: log, reviewCountries: { 0: 'kent' }, retryQueue: ['kent'],
  };
  const before = JSON.stringify(source);
  const after = JSON.stringify({
    ...source, cards: { cornwall: missed, kent: missed },
    reviewLog: [...log, ...log], reviewCountries: { ...source.reviewCountries, 1: 'cornwall' }, retryQueue: ['kent', 'cornwall'],
  });
  const pending = 'county-trainer:pending:legacy-test';
  await page.evaluate(({ primary, pending, before, after }) => {
    localStorage.setItem(primary, before);
    localStorage.setItem(pending, JSON.stringify({ version: 1, mode: 'name', before, after }));
  }, { primary: key(), pending, before, after });
  for (let reload = 0; reload < 2; reload++) {
    await page.reload();
    await page.getByRole('heading', { name: 'No reviews due', exact: true }).waitFor();
    assert.equal(await stored(page), after);
    assert.equal(await stored(page, 'find'), null);
    assert.equal(await page.evaluate(k => localStorage.getItem(k), pending), null);
  }
});

test('a closed stale tab cannot replace another tab’s winning grade on startup', async t => {
  const winner = await open(t);
  await button(winner, 'Learn 5 counties').click();
  await winner.getByRole('combobox').fill('Cornwall');
  const stale = await winner.context().newPage();
  await stale.goto(origin);
  await stale.getByRole('combobox').waitFor();
  const holder = await hold(winner, 'name');
  await button(winner, 'Submit').click();
  const versions = await button(stale, 'Don’t know').evaluate(control => {
    if (!(control instanceof HTMLButtonElement)) throw new Error('Expected button');
    control.click(); // Inspect in the same task, before any async continuation.
    return Object.keys(localStorage).filter(k => k.startsWith('county-trainer:pending:'))
      .map(k => JSON.parse(localStorage.getItem(k)!).version);
  });
  assert.deepEqual(versions, [1, 1]);
  await stale.close();
  await holder.close();
  await winner.getByText('Correct: Cornwall').waitFor();
  const raw = await stored(winner);
  assert.ok(raw);
  await winner.reload();
  await winner.getByText('New · 4 remaining').waitFor();
  assert.equal(await stored(winner), raw);
  assert.equal(JSON.parse(raw).reviewLog.length, 1);
  assert.equal(JSON.parse(raw).retryQueue, undefined);
});

test('abort after the primary write: reload repairs the revision without rewriting, and the next grade saves', async t => {
  const page = await open(t);
  await button(page, 'Learn 5 counties').click();
  await page.getByRole('combobox').waitFor();
  await page.evaluate(k => {
    const { setItem } = Storage.prototype;
    Storage.prototype.setItem = function (name, value) {
      setItem.call(this, name, value);
      if (name === k) throw new Error('Abort the active revision transaction after the write');
    };
  }, key());
  await button(page, 'Don’t know').click();
  await page.getByText('Couldn’t save progress').waitFor();
  const first = await stored(page);
  assert.ok(first);
  assert.equal(JSON.parse(first).reviewLog.length, 1);
  await page.addInitScript(k => {
    const { setItem } = Storage.prototype;
    Storage.prototype.setItem = function (name, value) {
      if (name === k) document.documentElement.dataset.writes = String(Number(document.documentElement.dataset.writes ?? 0) + 1);
      setItem.call(this, name, value);
    };
  }, key());
  await page.reload();
  await page.getByText('New · 4 remaining').waitFor();
  assert.equal(await stored(page), first);
  assert.equal(await page.locator('html').getAttribute('data-writes'), null);
  await button(page, 'Don’t know').click();
  await page.getByText('Skipped: Kent').waitFor();
  assert.equal(await page.locator('html').getAttribute('data-writes'), '1');
  const second = await stored(page);
  assert.ok(second);
  assert.deepEqual(JSON.parse(second).reviewCountries, { 0: 'cornwall', 1: 'kent' });
  assert.equal(JSON.parse(second).reviewLog.length, 2);
});

test('a refused intent readback blocks the grade; retry verifies the same intent', async t => {
  const page = await open(t);
  await button(page, 'Learn 5 counties').click();
  await page.getByRole('combobox').waitFor();
  const before = await stored(page);
  await page.evaluate(() => {
    const { getItem } = Storage.prototype;
    Storage.prototype.getItem = function (k) {
      const value = getItem.call(this, k);
      if (!k.startsWith('county-trainer:pending:') || !value) return value;
      Storage.prototype.getItem = getItem;
      return 'bad readback';
    };
  });
  await button(page, 'Don’t know').click();
  await page.getByText('Couldn’t save progress').waitFor();
  assert.equal(await stored(page), before);
  const pending = () => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('county-trainer:pending:')));
  assert.equal((await pending()).length, 1);
  await button(page, 'Try again').click();
  await page.getByText('Skipped: Cornwall').waitFor();
  assert.deepEqual(await pending(), []);
});

for (const phase of ['save', 'startup']) for (const target of ['intent', 'progress']) {
  test(`${phase} rechecks ${target} under lock and preserves unsupported bytes`, async t => {
    const page = await open(t);
    const holder = await hold(page, 'name');
    await button(page, 'Learn 5 counties').click();
    if (phase === 'startup') await page.reload();
    await holder.waitForFunction(async k => (await navigator.locks.query()).pending?.some(lock => lock.name === k), key());
    const before = await page.evaluate(({ target, primary }) => {
      const intent = Object.keys(localStorage).find(k => k.startsWith('county-trainer:pending:'))!;
      localStorage.setItem(target === 'intent' ? intent : primary, '{"version":2}');
      return { ...localStorage };
    }, { target, primary: key() });
    await holder.close();
    await page.getByText(phase === 'startup' ? 'Couldn’t load progress' : 'Couldn’t save progress').waitFor();
    assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), before);
  });
}

test('Name startup recovery blocks only Name while Find learns, saves and shows Stats', async t => {
  const page = await open(t);
  const nameHolder = await hold(page, 'name');
  await button(page, 'Learn 5 counties').click();
  await nameHolder.waitForFunction(async k => (await navigator.locks.query()).pending?.some(lock => lock.name === k), key());
  const bad = await nameHolder.evaluate(primary => {
    const id = Object.keys(localStorage).find(k => k.startsWith('county-trainer:pending:'))!;
    const bytes = localStorage.getItem(id)!;
    const intent = JSON.parse(bytes);
    if (intent.version !== 1 || intent.mode !== 'name' || intent.before !== null) throw new Error('Expected Name enrollment intent');
    const unsupported = '{"version":2}';
    localStorage.setItem(primary, unsupported);
    return { id, bytes, unsupported };
  }, key());
  await nameHolder.close();
  await page.getByText('Couldn’t save progress').waitFor();
  await button(page, 'Find it').click();
  await page.reload();
  await button(page, 'Learn 5 counties').click();
  await page.getByText('New · 5 remaining').waitFor();
  const find = await stored(page, 'find');
  assert.ok(find);
  assert.equal(Object.keys(JSON.parse(find).cards).length, 5);
  await page.reload();
  await page.getByText('New · 5 remaining').waitFor();
  assert.equal(await stored(page, 'find'), find);
  const stats = page.getByRole('link', { name: 'Stats' });
  const practice = page.getByRole('link', { name: 'Practice' });
  await stats.click();
  await page.getByRole('heading', { name: 'Stats', exact: true }).waitFor();
  await button(page, 'Name it').click();
  const error = page.getByRole('heading', { name: 'Couldn’t load progress' });
  await error.waitFor();
  await practice.click();
  await error.waitFor();
  await page.goBack();
  await error.waitFor();
  await button(page, 'Try again').click();
  await error.waitFor();
  assert.equal(await page.locator('#trainer').getAttribute('data-screen'), 'error');
  assert.deepEqual(await page.evaluate(({ primary, id }) => [localStorage.getItem(primary), localStorage.getItem(id)],
    { primary: key(), id: bad.id }), [bad.unsupported, bad.bytes]);

  await button(page, 'Find it').click();
  await page.getByRole('heading', { name: 'Stats', exact: true }).waitFor();
  await practice.click();
  const findHolder = await hold(page, 'find');
  await button(page, 'Don’t know').click();
  await findHolder.waitForFunction(async k => (await navigator.locks.query()).pending?.some(lock => lock.name === k), key('find'));

  await button(page, 'Name it').click();
  await error.waitFor();
  const repair = await hold(page, 'name');
  await button(page, 'Try again').click();
  await repair.waitForFunction(async k => (await navigator.locks.query()).pending?.some(lock => lock.name === k), key());
  assert.equal(await page.locator('#trainer').getAttribute('data-screen'), null);
  await stats.click();
  assert.equal(await page.locator('#trainer').getAttribute('data-screen'), null);
  await button(page, 'Find it').click();
  await page.getByRole('heading', { name: 'Stats', exact: true }).waitFor();
  await practice.click();
  await repair.evaluate(primary => localStorage.removeItem(primary), key());
  await repair.close();
  await findHolder.waitForFunction(id => localStorage.getItem(id) === null, bad.id);
  await page.getByText('New · 5 remaining').waitFor();
  assert.equal(await button(page, 'Find it').getAttribute('aria-pressed'), 'true');
  assert.equal(await findHolder.evaluate(async k => (await navigator.locks.query()).pending?.filter(lock => lock.name === k).length,
    key('find')), 1);
  await findHolder.close();
  await page.getByText('Skipped: Cornwall').waitFor();
  const graded = await stored(page, 'find');
  assert.ok(graded);
  assert.equal(JSON.parse(graded).reviewLog.length, 1);
  await button(page, 'Name it').click();
  await page.getByRole('combobox').waitFor();
  assert.equal(await stored(page), JSON.parse(bad.bytes).after);
});

for (const [label, invalid] of [['unknown mode', '{"version":1,"mode":"future","before":null,"after":"{}"}'],
  ['malformed JSON', '{']] as const) {
  test(`${label} in a pending save blocks both modes without discarding data`, async t => {
    const page = await open(t);
    const holder = await hold(page, 'name');
    await button(page, 'Learn 5 counties').click();
    const before = await page.evaluate(bytes => {
      localStorage.setItem('county-trainer:pending:unattributable', bytes);
      return { ...localStorage };
    }, invalid);
    await page.reload();
    const error = page.getByRole('heading', { name: 'Couldn’t load progress' });
    await error.waitFor();
    await button(page, 'Find it').click();
    await error.waitFor();
    await page.getByRole('link', { name: 'Stats' }).click();
    await error.waitFor();
    await holder.close();
    assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), { ...before, 'county-trainer:mode:v1': 'find' });
  });
}
