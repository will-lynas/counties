import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { Page } from 'playwright-core';
import * as f from './counties-browser.fixture.ts';

before(f.setup);
after(f.teardown);

const stop = (page: Page) => f.button(page, 'Give up for now');

for (const mode of ['name', 'find'] as const) test(`${mode}: exit from new feedback keeps grades and returns untouched cards`, async t => {
  const page = await f.open(t);
  const otherMode = mode === 'name' ? 'find' : 'name';
  await f.mode(page, mode);
  await f.learn(page).waitFor();
  assert.equal(await stop(page).count(), 0);
  await f.start(page);
  await f.stage(page, 'new', 5).waitFor();
  await stop(page).waitFor();
  const enrolled = Object.keys((await f.saved(page, mode)).cards);
  assert.deepEqual(enrolled, f.codes);

  await f.mode(page, otherMode);
  await f.start(page);
  await f.stage(page, 'new', 5).waitFor();
  const other = await f.stored(page, otherMode);
  await f.mode(page, mode);
  if (mode === 'name') await f.typeAnswer(page, 'Cornwall');
  else {
    await f.prompt(page, 'Cornwall');
    await f.mapClick(page, 'cornwall');
    await f.confirm(page).click();
  }
  await f.result(page, 'Correct', 'Cornwall');
  await f.next(page).click();
  await f.skip(page).click();
  await f.result(page, 'Skipped', 'Kent');
  const before = await f.saved(page, mode);
  const kept = { ...before, cards: { cornwall: before.cards.cornwall, kent: before.cards.kent } };
  assert.deepEqual(Object.values(before.reviewCountries ?? {}), ['cornwall', 'kent']);

  await stop(page).click();
  await f.more(page).waitFor();
  await f.focused(f.more(page));
  assert.equal(await f.next(page).count(), 0);
  assert.equal(await stop(page).count(), 0);
  assert.deepEqual(await f.saved(page, mode), kept);
  assert.equal(await f.stored(page, otherMode), other);
  const bytes = await f.stored(page, mode);

  await page.reload();
  await f.more(page).waitFor();
  assert.equal(await stop(page).count(), 0);
  assert.equal(await f.stored(page, mode), bytes);
  await f.mode(page, otherMode);
  await f.stage(page, 'new', 5).waitFor();
  assert.equal(await f.stored(page, otherMode), other);
  await f.mode(page, mode);
  await f.more(page).click();
  await f.stage(page, 'new', 5).waitFor();
  const resumed = await f.saved(page, mode);
  assert.deepEqual(Object.keys(resumed.cards).slice(0, 5), enrolled, 'The same untouched cards can be enrolled again');
  assert.deepEqual(resumed.cards.cornwall, kept.cards.cornwall);
  assert.deepEqual(resumed.cards.kent, kept.cards.kent);
  assert.deepEqual(resumed.reviewLog, before.reviewLog);
  assert.equal(await f.stored(page, otherMode), other);
});

test('held-lock exit survives immediate reload and leaves a due review available', async t => {
  const page = await f.open(t);
  await f.start(page);
  await f.skip(page).click();
  await f.result(page, 'Skipped', 'Cornwall');
  const before = await f.saved(page);
  const bytes = await f.stored(page);
  const due = new Date(before.cards.cornwall.due);
  await page.clock.setFixedTime(due);

  // An unloaded same-origin page holds the actual lock, not a save stub.
  const holder = await page.context().newPage();
  await holder.goto(new URL('/favicon.svg', page.url()).href);
  await holder.evaluate(key => new Promise<void>(ready => {
    void navigator.locks.request(key, () => new Promise<void>(() => ready()));
  }), f.modeKey('name'));
  await stop(page).click();
  await page.waitForFunction(async key => (await navigator.locks.query()).pending?.some(lock => lock.name === key), f.modeKey('name'));
  await f.next(page).click();
  assert.equal(await f.heading(page, 'Skipped: Cornwall').count(), 1, 'Next must not advance during the pending exit');
  assert.equal(await f.stored(page), bytes);

  await page.reload();
  await page.waitForFunction(async key => (await navigator.locks.query()).pending?.some(lock => lock.name === key), f.modeKey('name'));
  assert.equal(await page.locator('#trainer').getAttribute('data-screen'), null);
  await holder.close();
  await page.clock.setFixedTime(due);
  await f.stage(page, 'review', 1).waitFor();
  const kept = { ...before, cards: { cornwall: before.cards.cornwall } };
  assert.deepEqual(await f.saved(page), kept);
  assert.equal(await stop(page).count(), 0);
  await f.typeAnswer(page, 'Cornwall');
  await f.result(page, 'Correct', 'Cornwall');
  assert.equal(await stop(page).count(), 0, 'Review feedback must not offer an exit for new cards');
  await f.next(page).click();
  await f.more(page).waitFor();
  assert.deepEqual(Object.values((await f.saved(page)).reviewCountries ?? {}), ['cornwall', 'cornwall']);
});

test('a compact Find question can be left with an unconfirmed map pick', async t => {
  const page = await f.open(t, f.compactPhone);
  await f.mode(page, 'find', true);
  await f.start(page, true);
  await f.prompt(page, 'Cornwall');
  await page.keyboard.press('Tab');
  await f.focused(page.getByRole('group', { name: 'County map' }));
  await f.mapClick(page, 'cornwall', true);
  await f.confirm(page).waitFor();

  const counter = await f.stage(page, 'new', 5).boundingBox();
  const control = await stop(page).boundingBox();
  const primary = await f.confirm(page).boundingBox();
  assert.ok(counter && control && primary);
  assert.ok(control.x >= counter.x + counter.width && control.x + control.width <= 320);
  assert.ok(control.y < counter.y + counter.height && control.y + control.height > counter.y);
  assert.ok(control.height >= 24 && control.height < primary.height);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await stop(page).tap();
  await f.learn(page).waitFor();
  assert.equal(await f.confirm(page).count(), 0);
  assert.deepEqual(await f.saved(page, 'find'), { version: 1, cards: {} });
  await page.reload();
  await f.learn(page).waitFor();
  assert.deepEqual(await f.saved(page, 'find'), { version: 1, cards: {} });
});
