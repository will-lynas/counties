import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import type { Browser, BrowserContextOptions, Page } from 'playwright-core';
import { addFive, recordAttempt } from '../src/engine.ts';
import { shapes } from '../src/geometry.ts';

const root = new URL('../', import.meta.url);
const storageKey = (mode = 'name') => `county-trainer:progress:v1:${mode}`;
const routes = new Map<string, { type: string; body: string | Uint8Array }>();
const server = createServer((request, response) => {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;
  const asset = routes.get(path === '/stats' ? '/' : path);
  response.writeHead(asset ? 200 : 404, { 'Content-Type': asset?.type ?? 'text/plain' });
  response.end(asset?.body ?? 'Not found');
});
let origin: string;
let browser: Browser;

before(async () => {
  for (const [file, type] of [['src/main.ts', 'text/javascript'], ['src/style.css', 'text/css']] as const) {
    const source = await readFile(new URL(file, root)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!source) continue;
    const result = await build({ absWorkingDir: fileURLToPath(root), entryPoints: [file], bundle: true, minify: true, write: false, format: 'esm', outfile: 'test-asset' });
    routes.set(`/${file}`, { type, body: result.outputFiles[0].contents });
  }
  const html = await readFile(new URL('index.html', root), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '<main id="trainer"></main>';
    throw error;
  });
  routes.set('/', { type: 'text/html', body: html });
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

async function open(t: TestContext, options?: BrowserContextOptions) {
  const context = await browser.newContext(options);
  t.after(() => context.close());
  // Keep the forward shuffle in candidate order, including after reload and in other tabs.
  await context.addInitScript(() => { Math.random = () => 0; });
  const page = await context.newPage();
  page.setDefaultTimeout(2500);
  await page.goto(origin);
  return page;
}

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const input = (page: Page) => page.getByRole('combobox', { name: 'County', exact: true });
const path = (page: Page, code: string) => page.locator(`.county-map path[data-code="${code}"]`);
const saved = (page: Page, mode?: string) => page.evaluate(key => localStorage.getItem(key), storageKey(mode));

async function focused(locator: ReturnType<Page['locator']>) {
  await locator.and(locator.page().locator(':focus')).waitFor({ state: 'attached' });
}

test('Name it opens on a neutral map and resumes the zero-draw batch with input focus', async t => {
  const page = await open(t);
  assert.equal(await button(page, 'Learn 5 counties').isVisible(), true);
  assert.equal(await button(page, 'Name it').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.county-map').count(), 1);
  const cornwall = path(page, 'cornwall');
  const idleFill = await cornwall.evaluate(el => getComputedStyle(el).fill);
  assert.equal(await path(page, 'kent').evaluate(el => getComputedStyle(el).fill), idleFill);
  assert.equal(await page.locator('.county-map__highlight--target').count(), 0);
  assert.equal(await saved(page), null);
  await button(page, 'Learn 5 counties').click();
  await focused(input(page));
  assert.equal(await input(page).getAttribute('placeholder'), 'County name');
  await page.getByText('New · 5 remaining', { exact: true }).waitFor();
  const raw = await saved(page);
  assert.ok(raw);
  assert.deepEqual(Object.keys(JSON.parse(raw).cards), ['cornwall', 'kent', 'greater-london', 'devon', 'north-yorkshire']);
  const highlight = page.locator('.county-map__highlight--target');
  assert.equal(await highlight.getAttribute('d'), await cornwall.getAttribute('d'));
  assert.notEqual(await highlight.evaluate(el => getComputedStyle(el).fill), idleFill);
  await page.reload();
  await focused(input(page));
  assert.equal(await saved(page), raw);
});

test('scheduled idle wake shows a due review without taking focus from the header', async t => {
  const page = await open(t);
  const now = new Date('2026-01-01T12:00:00Z');
  await page.clock.install({ time: now });
  const enrolled = addFive({ version: 1, cards: {} }, ['cornwall'], now);
  const progress = recordAttempt(enrolled, 'cornwall', true, now);
  await page.evaluate(([key, raw]) => localStorage.setItem(key, raw), [storageKey(), JSON.stringify(progress)]);
  await page.reload();
  await focused(button(page, 'Learn 5 more'));
  const stats = page.getByRole('link', { name: 'Stats' });
  await stats.focus();
  await focused(stats);
  await page.clock.fastForward(+progress.cards.cornwall!.due - +now + 1000);
  await page.getByText('Review · 1 due', { exact: true }).waitFor();
  assert.equal(await stats.evaluate(link => link === document.activeElement), true);
});

test('Name it reopens dismissed suggestions without grading and only selects a lone typo explicitly', async t => {
  const page = await open(t);
  await button(page, 'Learn 5 counties').click();
  const answer = input(page);
  await focused(answer);
  const before = await saved(page);
  await answer.fill('Cornwlal');
  const option = page.getByRole('option', { name: 'Cornwall', exact: true });
  await option.waitFor();
  assert.equal(await answer.getAttribute('aria-activedescendant'), null);
  await page.keyboard.press('Escape');
  assert.equal(await answer.getAttribute('aria-expanded'), 'false');
  await page.keyboard.press('Enter');
  await option.waitFor();
  await page.keyboard.press('Enter');
  assert.equal(await saved(page), before);
  await page.keyboard.press('ArrowDown');
  const optionId = await option.getAttribute('id');
  assert.ok(optionId?.trim(), 'The selected option ID must be nonempty');
  assert.equal(await answer.getAttribute('aria-activedescendant'), optionId);
  await page.keyboard.down('Enter');
  const next = button(page, 'Next');
  await focused(next);
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await page.getByRole('heading', { name: 'Correct: Cornwall' }).waitFor();
  assert.equal(await page.getByRole('list', { name: 'Recent answers, oldest to newest' }).innerText(), 'Newest: Correct');
  const raw = await saved(page);
  assert.ok(raw);
  assert.deepEqual(Object.values(JSON.parse(raw).reviewCountries), ['cornwall']);
  await page.keyboard.press('Enter');
  await focused(answer);
  assert.equal(await answer.inputValue(), '');
});

async function countyPoint(page: Page, code: string) {
  const inside = shapes.find(shape => shape.code === code);
  assert.ok(inside);
  return path(page, code).evaluate((element, { x, y }) => {
    const ctm = (element as SVGPathElement).getScreenCTM();
    if (!ctm) throw new Error('Map is not painted');
    const point = new DOMPoint(x, y).matrixTransform(ctm);
    return { x: point.x, y: point.y };
  }, { x: inside.x, y: inside.y });
}

test('Find it confirms a tentative map pick before revealing the target and saves separately across navigation', async t => {
  const page = await open(t);
  await button(page, 'Learn 5 counties').click();
  await focused(input(page));
  const nameProgress = await saved(page);
  await button(page, 'Find it').click();
  assert.equal(await button(page, 'Find it').getAttribute('aria-pressed'), 'true');
  await button(page, 'Learn 5 counties').click();
  await page.getByText('New · 5 remaining', { exact: true }).waitFor();
  const enrolled = await saved(page, 'find');
  assert.ok(enrolled);
  assert.deepEqual(Object.keys(JSON.parse(enrolled).cards), ['bedfordshire', 'berkshire', 'bristol', 'buckinghamshire', 'cambridgeshire']);
  const prompt = page.getByRole('heading', { name: 'Find Bedfordshire', exact: true });
  await focused(prompt);
  assert.equal(await input(page).count(), 0);
  const getFill = (code: string) => path(page, code).evaluate(el => getComputedStyle(el).fill);
  const neutralTarget = await getFill('bedfordshire');
  assert.equal(neutralTarget, await getFill('devon'));
  const targetHighlight = page.locator('.county-map__highlight--target');
  assert.equal(await targetHighlight.count(), 0);
  const devon = await countyPoint(page, 'devon');
  const mapTransform = page.locator('.county-map svg > g[fill-rule="evenodd"]').first();
  const initialView = await mapTransform.getAttribute('transform');
  await page.mouse.move(devon.x, devon.y);
  await page.mouse.wheel(0, -80);
  await page.waitForFunction(initial => document.querySelector('.county-map svg > g[fill-rule="evenodd"]')?.getAttribute('transform') !== initial, initialView);
  const zoomedView = await mapTransform.getAttribute('transform');
  const zoomedDevon = await countyPoint(page, 'devon');
  await page.mouse.click(zoomedDevon.x, zoomedDevon.y);
  assert.equal(await saved(page, 'find'), enrolled, 'Picking a county must not write Find progress');
  assert.equal(await saved(page), nameProgress);
  assert.equal(await prompt.isVisible(), true);
  assert.equal(await targetHighlight.count(), 0);
  assert.equal(await getFill('bedfordshire'), neutralTarget);
  assert.equal(await button(page, 'Next').count(), 0);
  assert.equal(await page.getByRole('heading', { name: /^(?:Correct|Not quite|Skipped):/ }).count(), 0);
  await button(page, /^Confirm/i).click();
  await focused(button(page, 'Next'));
  const feedback = page.getByRole('heading', { name: /Not quite: Bedfordshire.*Devon/ });
  await feedback.waitFor();
  const guessHighlight = page.locator('.county-map__highlight--guess');
  assert.equal(await targetHighlight.getAttribute('d'), await path(page, 'bedfordshire').getAttribute('d'));
  assert.equal(await guessHighlight.getAttribute('d'), await path(page, 'devon').getAttribute('d'));
  assert.notEqual(await targetHighlight.evaluate(el => getComputedStyle(el).fill), await guessHighlight.evaluate(el => getComputedStyle(el).fill));
  assert.equal(await mapTransform.getAttribute('transform'), zoomedView);
  const findProgress = await saved(page, 'find');
  assert.ok(findProgress);
  assert.deepEqual(Object.values(JSON.parse(findProgress).reviewCountries), ['bedfordshire']);
  assert.equal(await saved(page), nameProgress);

  await page.getByRole('link', { name: 'Stats' }).click();
  await focused(page.getByRole('heading', { name: 'Stats', exact: true }));
  assert.equal(new URL(page.url()).pathname, '/stats');
  await page.goBack();
  await feedback.waitFor();
  await page.reload();
  await page.getByRole('heading', { name: 'Find Berkshire', exact: true }).waitFor();
  assert.equal(await mapTransform.getAttribute('transform'), initialView);
  assert.equal(await button(page, 'Find it').getAttribute('aria-pressed'), 'true');
  await button(page, 'Name it').click();
  await focused(input(page));
  assert.equal(await saved(page), nameProgress);
});

test('a stale answer cannot overwrite another tab and Reload resumes the winning progress', async t => {
  const first = await open(t);
  await button(first, 'Learn 5 counties').click();
  await focused(input(first));
  const stale = await first.context().newPage();
  stale.setDefaultTimeout(2500);
  await stale.goto(origin);
  await focused(input(stale));
  await input(first).fill('Cornwall');
  await first.keyboard.press('Enter');
  await focused(button(first, 'Next'));
  const winning = await saved(first);
  assert.ok(winning);

  await input(stale).fill('Kent');
  await stale.keyboard.press('Enter');
  await focused(stale.getByRole('heading', { name: 'Couldn’t save progress' }));
  assert.equal(await saved(stale), winning);
  await button(stale, 'Try again').click();
  await focused(stale.getByRole('heading', { name: 'Couldn’t save progress' }));
  assert.equal(await saved(stale), winning);

  const reloaded = stale.waitForEvent('load');
  await button(stale, 'Reload').click();
  await reloaded;
  await focused(input(stale));
  await stale.getByText('New · 4 remaining', { exact: true }).waitFor();
  assert.equal(await saved(stale), winning);
  assert.equal(await stale.locator('.recent-answer').count(), 0);
});

test('compact Find it enters the map in Tab order with controls above the fold', async t => {
  const page = await open(t, { viewport: { width: 320, height: 384 }, isMobile: true, hasTouch: true });
  await button(page, 'Find it').tap();
  await button(page, 'Learn 5 counties').tap();
  await focused(page.getByRole('heading', { name: 'Find Cornwall', exact: true }));
  const skip = button(page, 'Don’t know');
  const map = page.getByRole('group', { name: 'County map' });
  const bounds = await skip.boundingBox();
  assert.ok(bounds && bounds.y + bounds.height <= 384, `Skip bounds at 320×384: ${JSON.stringify(bounds)}`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.keyboard.press('Tab');
  await focused(map);
  await skip.tap();
  await focused(button(page, 'Next'));
  await page.getByRole('heading', { name: 'Skipped: Cornwall' }).waitFor();
  const next = await button(page, 'Next').boundingBox();
  assert.ok(next);
  assert.equal(next.y, bounds.y);
  assert.equal(await page.locator('.recent-answer').getAttribute('data-outcome'), 'skipped');
});
