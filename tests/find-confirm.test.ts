import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import type { Browser, BrowserContextOptions, Page } from 'playwright-core';
import { shapes } from '../src/geometry.ts';

const root = new URL('../', import.meta.url);
const storageKey = 'county-trainer:progress:v1:find';
const assets = new Map<string, { type: string; body: string | Uint8Array }>();
const server = createServer((request, response) => {
  const asset = assets.get(request.url ?? '/');
  response.writeHead(asset ? 200 : 404, { 'Content-Type': asset?.type ?? 'text/plain' });
  response.end(asset?.body ?? 'Not found');
});
let origin: string;
let browser: Browser;

before(async () => {
  for (const [file, type] of [['src/main.ts', 'text/javascript'], ['src/style.css', 'text/css']] as const) {
    const result = await build({ absWorkingDir: fileURLToPath(root), entryPoints: [file], bundle: true, write: false, format: 'esm', outfile: 'test-asset' });
    assets.set(`/${file}`, { type, body: result.outputFiles[0].contents });
  }
  assets.set('/', { type: 'text/html', body: await readFile(new URL('index.html', root), 'utf8') });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
});

after(async () => {
  await browser?.close();
  if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const map = (page: Page) => page.getByRole('group', { name: 'County map', exact: true });
const path = (page: Page, code: string) => map(page).locator(`path[data-code="${code}"]`);
const selected = (page: Page) => page.locator('.county-map__highlight--selected');
const outcome = (page: Page) => page.locator('.result');
const saved = (page: Page) => page.evaluate(key => localStorage.getItem(key), storageKey);
const transform = (page: Page) => map(page).locator('g[fill-rule="evenodd"]').getAttribute('transform');

async function open(t: TestContext, options?: BrowserContextOptions) {
  const context = await browser.newContext(options);
  t.after(() => context.close());
  await context.addInitScript(() => { Math.random = () => 0; });
  const page = await context.newPage();
  page.setDefaultTimeout(2500);
  await page.goto(origin);
  await button(page, 'Find it').click();
  await button(page, 'Learn 5 counties').click();
  await page.getByRole('heading', { name: 'Find Cornwall', exact: true }).waitFor();
  return page;
}

async function countyPoint(page: Page, code: string) {
  const shape = shapes.find(candidate => candidate.code === code);
  assert.ok(shape);
  return path(page, code).evaluate((element, { x, y }) => {
    if (!(element instanceof SVGPathElement)) throw new Error('Expected county path');
    const matrix = element.getScreenCTM();
    if (!matrix) throw new Error('Map is not painted');
    const point = new DOMPoint(x, y).matrixTransform(matrix);
    const hit = document.elementFromPoint(point.x, point.y)?.closest('path[data-code]');
    if (hit !== element) throw new Error(`County is not hittable: ${element.dataset.code}`);
    return { x: point.x, y: point.y };
  }, { x: shape.x, y: shape.y });
}

async function assertPending(page: Page, initial: string | null, code: string, forbiddenName: string) {
  assert.equal(await saved(page), initial, 'tentative interaction must not persist a grade');
  assert.equal(await outcome(page).count(), 0);
  assert.equal(await page.locator('.county-map__highlight--target, .county-map__highlight--guess').count(), 0);
  assert.doesNotMatch(await page.locator('#trainer').ariaSnapshot(), new RegExp(forbiddenName, 'i'));
  assert.doesNotMatch(await page.locator('#trainer').innerText(), new RegExp(forbiddenName, 'i'));
  assert.equal(await selected(page).getAttribute('d'), await path(page, code).getAttribute('d'));
  const paint = (element: Element) => getComputedStyle(element).fill;
  assert.notEqual(await selected(page).evaluate(paint), await path(page, code).evaluate(paint));
  assert.equal(await button(page, 'Confirm').isVisible(), true);
  assert.equal(await button(page, 'Don’t know').isVisible(), false);
}

test('Find it keeps mouse picks and double-clicks tentative until explicit confirmation', async t => {
  const page = await open(t);
  const initial = await saved(page);
  assert.ok(initial);
  assert.equal(await button(page, 'Don’t know').isVisible(), true);
  assert.equal(await button(page, 'Confirm').isVisible(), false);
  const devon = await countyPoint(page, 'devon');
  await page.mouse.click(devon.x, devon.y);
  await assertPending(page, initial, 'devon', 'Devon');
  const kent = await countyPoint(page, 'kent');
  await page.mouse.dblclick(kent.x, kent.y);
  await assertPending(page, initial, 'kent', 'Kent');
  await button(page, 'Confirm').click();
  await page.getByRole('heading', { name: /Not quite: Cornwall.*You chose Kent/ }).waitFor();
  assert.equal(await button(page, 'Next').evaluate(element => element === document.activeElement), true);
  const graded = await saved(page);
  assert.ok(graded);
  assert.deepEqual(Object.values(JSON.parse(graded).reviewCountries), ['cornwall']);
  await page.reload();
  await page.getByRole('heading', { name: 'Find Kent', exact: true }).waitFor();
  assert.equal(await saved(page), graded);
});

test('keyboard preview needs two fresh Enters and a held Enter cannot advance feedback', async t => {
  const page = await open(t);
  const initial = await saved(page);
  const keyboard = page.keyboard;
  await keyboard.press('Tab');
  assert.equal(await map(page).evaluate(element => element === document.activeElement), true);
  await keyboard.press('Enter');
  await keyboard.press('ArrowDown');
  const preview = page.locator('.county-map__highlight--focus');
  const previewPath = await preview.getAttribute('d');
  assert.equal(await selected(page).count(), 0);
  assert.equal(await button(page, 'Confirm').isVisible(), false);
  await keyboard.down('Enter');
  await keyboard.down('Enter');
  assert.equal(await selected(page).getAttribute('d'), previewPath);
  assert.equal(await preview.count(), 0);
  assert.equal(await button(page, 'Confirm').isVisible(), true);
  assert.equal(await map(page).evaluate(element => element === document.activeElement), true);
  assert.equal(await saved(page), initial);
  await keyboard.up('Enter');

  await keyboard.down('Enter');
  const next = button(page, 'Next');
  await next.and(page.locator(':focus')).waitFor();
  await keyboard.down('Enter');
  await keyboard.up('Enter');
  assert.equal(await next.isVisible(), true);
  const graded = await saved(page);
  assert.ok(graded);
  assert.deepEqual(Object.values(JSON.parse(graded).reviewCountries), ['cornwall']);
  await keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Find Kent', exact: true }).waitFor();
  assert.equal(await selected(page).count(), 0);
  assert.equal(await button(page, 'Confirm').isVisible(), false);
  assert.equal(await saved(page), graded);
});

test('Escape and Cancel clear the selection without recording an answer', async t => {
  const page = await open(t);
  const initial = await saved(page);
  const kent = await countyPoint(page, 'kent');
  await page.mouse.click(kent.x, kent.y);
  await assertPending(page, initial, 'kent', 'Kent');
  await page.keyboard.press('Escape');
  assert.equal(await selected(page).count(), 0);
  assert.equal(await button(page, 'Don’t know').isVisible(), true);
  await page.keyboard.press('Enter');
  assert.equal(await saved(page), initial);

  await page.mouse.click(kent.x, kent.y);
  await page.keyboard.press('ArrowDown');
  assert.equal(await selected(page).count(), 0);
  const preview = page.locator('.county-map__highlight--focus');
  assert.equal(await preview.count(), 1);
  assert.notEqual(await preview.getAttribute('d'), await path(page, 'kent').getAttribute('d'));
  await page.keyboard.press('Escape');
  assert.equal(await preview.count(), 0);
  await page.mouse.click(kent.x, kent.y);
  await button(page, 'Cancel').click();
  assert.equal(await map(page).evaluate(element => element === document.activeElement), true);
  assert.equal(await selected(page).count(), 0);
  assert.equal(await saved(page), initial);
  await button(page, 'Don’t know').press('Enter');
  await page.getByRole('heading', { name: 'Skipped: Cornwall', exact: true }).waitFor();
});

test('double-clicking Cancel does not grade through the replacement Don’t know button', async t => {
  const page = await open(t);
  const initial = await saved(page);
  assert.ok(initial);
  const skip = button(page, 'Don’t know');
  const cancel = button(page, 'Cancel');
  const kent = await countyPoint(page, 'kent');
  await page.mouse.click(kent.x, kent.y);
  await assertPending(page, initial, 'kent', 'Kent');

  await page.evaluate(() => {
    const data = document.documentElement.dataset;
    data.saveAttempts = '0';
    data.actionClicks = '';
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('county-trainer:pending:')) data.saveAttempts = String(Number(data.saveAttempts) + 1);
      setItem.call(this, key, value);
    };
    document.addEventListener('click', event => {
      if (event.isTrusted && event.target instanceof HTMLButtonElement) {
        data.actionClicks += `${event.target.textContent}:${event.detail};`;
      }
    }, true);
  });

  const bounds = await cancel.boundingBox();
  assert.ok(bounds);
  const point = { x: Math.ceil(bounds.x) + 1, y: Math.round(bounds.y + bounds.height / 2) };
  const isHit = (element: Element, { x, y }: { x: number; y: number }) => document.elementFromPoint(x, y) === element;
  assert.ok(await cancel.evaluate(isHit, point), 'The point must hit the left edge of Cancel');
  await page.mouse.click(point.x, point.y);
  assert.equal(await selected(page).count(), 0);
  assert.equal(await map(page).evaluate(element => element === document.activeElement), true);
  assert.ok(await skip.evaluate(isHit, point), 'The same point must hit the replacement Don’t know');
  assert.equal(await saved(page), initial, 'The first click cancelled without grading');

  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  const html = page.locator('html');
  assert.equal(await html.getAttribute('data-action-clicks'), 'Cancel:1;Don’t know:2;');
  // Wait behind any save already started by the trailing click before comparing durable bytes.
  await page.evaluate(key => navigator.locks.request(key, () => undefined), storageKey);
  assert.equal(await saved(page), initial, 'The trailing click must not persist a skipped grade');
  assert.equal(await html.getAttribute('data-save-attempts'), '0', 'The trailing click must not even start a save');
  assert.equal(await outcome(page).count(), 0);

  await page.mouse.click(point.x, point.y);
  await page.getByRole('heading', { name: 'Skipped: Cornwall', exact: true }).waitFor();
  const graded = await saved(page);
  assert.ok(graded);
  assert.notEqual(graded, initial);
  assert.deepEqual(Object.values(JSON.parse(graded).reviewCountries), ['cornwall']);
  assert.equal(await html.getAttribute('data-save-attempts'), '1');
});

test('a deliberate tap on Don’t know still skips after touch Cancel', async t => {
  const page = await open(t, { viewport: { width: 320, height: 384 }, isMobile: true, hasTouch: true });
  const initial = await saved(page);
  const kent = await countyPoint(page, 'kent');
  await page.touchscreen.tap(kent.x, kent.y);
  await button(page, 'Cancel').tap();
  assert.equal(await saved(page), initial);
  await button(page, 'Don’t know').tap();
  await page.getByRole('heading', { name: 'Skipped: Cornwall', exact: true }).waitFor();
});

test('a pending Find save ignores duplicate Confirm clicks without swallowing a fresh Next', async t => {
  const page = await open(t);
  const initial = await saved(page);
  const cornwall = await countyPoint(page, 'cornwall');
  await page.mouse.click(cornwall.x, cornwall.y);
  const confirm = await button(page, 'Confirm').boundingBox();
  assert.ok(confirm);
  const x = confirm.x + 16;
  const y = confirm.y + confirm.height / 2;
  await page.evaluate(key => new Promise<void>(acquired => {
    void navigator.locks.request(key, () => new Promise<void>(release => {
      document.addEventListener('release-test-save-lock', () => release(), { once: true });
      acquired();
    }));
  }), storageKey);
  try {
    await page.mouse.click(x, y);
    await page.mouse.click(x, y);
    assert.equal(await saved(page), initial, 'The held save cannot have reached durable progress');
    assert.equal(await button(page, 'Next').count(), 0, 'Next does not exist until the save succeeds');
    assert.equal(await page.evaluate(() => Object.keys(localStorage)
      .filter(key => key.startsWith('county-trainer:pending:')).length), 1, 'Only one save was started');
    await page.mouse.down();
  } finally {
    await page.evaluate(() => document.dispatchEvent(new Event('release-test-save-lock')));
  }
  await page.getByRole('heading', { name: 'Correct: Cornwall', exact: true }).waitFor();
  assert.ok(await button(page, 'Next').evaluate((element, { x, y }) => document.elementFromPoint(x, y) === element, { x, y }));
  await page.mouse.up();
  assert.equal(await button(page, 'Next').isVisible(), true);
  const graded = await saved(page);
  assert.ok(graded);
  assert.deepEqual(Object.values(JSON.parse(graded).reviewCountries), ['cornwall']);
  await page.mouse.click(x, y);
  await page.getByRole('heading', { name: 'Find Kent', exact: true }).waitFor();
  assert.equal(await saved(page), graded);
});

test('a compact touch pick holds its highlight through zoom and pan without grading', async t => {
  const page = await open(t, { viewport: { width: 320, height: 384 }, isMobile: true, hasTouch: true });
  const initial = await saved(page);
  const kent = await countyPoint(page, 'kent');
  const skip = await button(page, 'Don’t know').boundingBox();
  await page.touchscreen.tap(kent.x, kent.y);
  await assertPending(page, initial, 'kent', 'Kent');
  const confirm = await button(page, 'Confirm').boundingBox();
  assert.ok(skip && confirm);
  assert.equal(confirm.y, skip.y);
  assert.ok(confirm.y + confirm.height <= 384);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);

  const beforeZoom = await transform(page);
  await button(page, 'Zoom in').tap();
  const beforePan = await transform(page);
  assert.notEqual(beforePan, beforeZoom);
  const dragStart = await countyPoint(page, 'leicestershire');
  const cdp = await page.context().newCDPSession(page);
  // End a controlled pan at rest. A high-velocity flick suppresses the next tap in Chrome.
  const end = Date.now() / 1000;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [dragStart], timestamp: end - 0.5 });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: dragStart.x + 30, y: dragStart.y - 20 }], timestamp: end - 0.2 });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], timestamp: end });
  assert.notEqual(await transform(page), beforePan);
  await assertPending(page, initial, 'kent', 'Kent');
  await button(page, 'Confirm').tap();
  await page.getByRole('heading', { name: /Not quite: Cornwall.*You chose Kent/ }).waitFor();
});

test('the real City of London shape stays tentative at deep zoom', async t => {
  const page = await open(t);
  const initial = await saved(page);
  const city = await countyPoint(page, 'city-of-london');
  const initialView = await transform(page);
  await page.mouse.move(city.x, city.y);
  await page.mouse.wheel(0, -1800);
  await page.waitForFunction(old => document.querySelector('.county-map svg > g')?.getAttribute('transform') !== old, initialView);
  const zoomedCity = await countyPoint(page, 'city-of-london');
  await page.mouse.click(zoomedCity.x, zoomedCity.y);
  await assertPending(page, initial, 'city-of-london', 'City of London');
  await button(page, 'Confirm').click();
  await page.getByRole('heading', { name: /Not quite: Cornwall.*You chose City of London/ }).waitFor();
  assert.equal(await page.locator('.county-map__highlight--guess').getAttribute('d'), await path(page, 'city-of-london').getAttribute('d'));
});
