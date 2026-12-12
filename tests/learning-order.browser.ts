import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import * as f from './counties-browser.fixture.ts';

before(f.setup);
after(f.teardown);
for (const first of ['name', 'find'] as const) test(`new batches avoid the opposite mode, ${first} first`, async t => {
  const page = await f.open(t);
  const second = first === 'find' ? 'name' : 'find';
  await f.mode(page, first);
  await f.start(page);
  await f.stage(page, 'new', 5).waitFor();
  const original = await f.stored(page, first);
  const enrolled = Object.keys((await f.saved(page, first)).cards);
  await page.reload();
  await f.mode(page, second);
  await f.start(page);
  await f.stage(page, 'new', 5).waitFor();
  const added = Object.keys((await f.saved(page, second)).cards);
  assert.equal(new Set([...enrolled, ...added]).size, 10);
  assert.equal(await f.stored(page, first), original);
  const before = await f.both(page);
  await page.reload();
  await f.stage(page, 'new', 5).waitFor();
  assert.deepEqual(await f.both(page), before);
});
test('new learning order depends on the draw, not catalogue order', async t => {
  const page = await f.open(t);
  await page.evaluate(() => { Math.random = () => 0.5; });
  await f.start(page);
  await f.recall(page);
  const codes = Object.keys((await f.saved(page)).cards);
  assert.equal(codes.length, 5);
  assert.notDeepEqual(codes, f.codes);
  assert.equal(await page.locator('.county-map__highlight--target').getAttribute('d'), await f.county(page, codes[0]).getAttribute('d'));
});
