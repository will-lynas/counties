import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import type { Browser, BrowserContextOptions, Page } from 'playwright-core';
import { createEmptyCard, fsrs, Rating } from 'ts-fsrs';
import { counties } from '../src/counties.ts';
import type { Progress } from '../src/engine.ts';

let browser: Browser | undefined;
let script: string | undefined;
let stylesheet: string | undefined;
const origin = 'https://stats.counties.test';
const moduleUrl = `${origin}/stats.js`;
const styleUrl = `${origin}/stats.css`;
const now = new Date('2026-05-03T12:00:00Z');
const prior = new Date('2026-05-01T12:00:00Z');
const scheduler = fsrs({ enable_fuzz: false });
const reviewed = scheduler.next(createEmptyCard(prior), prior, Rating.Good).card;
const nameMode: Progress = { version: 1, cards: {
  cornwall: { ...reviewed, scheduled_days: 14, due: now },
  kent: { ...reviewed, scheduled_days: 13, due: new Date('2026-05-04T12:00:00Z') },
} };
const findMode: Progress = { version: 1, cards: {} };

after(async () => { await browser?.close(); });

async function open(t: TestContext, options: BrowserContextOptions = {}, styled = false) {
  script ??= (await build({ entryPoints: ['src/stats.ts'], bundle: true, minify: true, write: false, format: 'esm' })).outputFiles[0].text;
  if (styled) stylesheet ??= (await build({ entryPoints: ['src/style.css'], bundle: true, minify: true, write: false })).outputFiles[0].text;
  browser ??= await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const page = await browser.newPage({ locale: 'en-US', timezoneId: 'UTC', ...options });
  page.setDefaultTimeout(2500);
  t.after(() => page.close());
  await page.route(`${origin}/**`, route => {
    const url = route.request().url();
    if (url === moduleUrl) return route.fulfill({ contentType: 'text/javascript', body: script });
    if (url === styleUrl) return route.fulfill({ contentType: 'text/css', body: stylesheet });
    return route.fulfill({ contentType: 'text/html', body: `<!doctype html>
      <meta name="viewport" content="width=device-width, initial-scale=1">
      ${styled ? '<link rel="stylesheet" href="/stats.css">' : ''}
      <main id="trainer" data-screen="stats" class="shell"></main>` });
  });
  await page.goto(origin);
  await page.clock.setFixedTime(now);
  return page;
}

async function mount(page: Page, state: Progress, repeatCalendarMount = false) {
  return page.evaluate(async ({ url, state, repeatCalendarMount }) => {
    const { renderStats }: typeof import('../src/stats.ts') = await import(url);
    const view = renderStats(state);
    document.querySelector('#trainer')?.replaceChildren(view.content);
    view.renderCalendar();
    if (repeatCalendarMount) view.renderCalendar();
  }, { url: moduleUrl, state, repeatCalendarMount });
}

test('Stats renders one England overview from the passed mode and links to map credits', async t => {
  const page = await open(t);
  await mount(page, nameMode);
  const summary = page.locator('.stats-summary');
  assert.deepEqual(await summary.locator('dt').allTextContents(), ['Total', 'Not started', 'Learning', 'Learnt', 'Due now']);
  assert.deepEqual((await summary.locator('dd').allTextContents()).map(Number), [counties.length, counties.length - 2, 1, 1, 1]);
  const progress = page.getByRole('region', { name: 'Progress breakdown' });
  assert.deepEqual(await progress.getByRole('heading').allTextContents(), ['Progress breakdown', 'England']);
  const segments = progress.locator('.stats-progress__segment');
  assert.deepEqual(await segments.evaluateAll(items => items.map(item => item.getAttribute('data-status'))), ['Learnt', 'Learning', 'Not started']);
  const expected = 100 / counties.length;
  assert.ok(Math.abs((await segments.first().evaluate(item => parseFloat((item as HTMLElement).style.inlineSize))) - expected) < .001);
  assert.equal(await page.getByRole('link', { name: 'Map credits' }).getAttribute('href'), '/MAP.md');
  assert.equal(await page.getByRole('combobox').count(), 0);

  await mount(page, findMode);
  assert.deepEqual((await summary.locator('dd').allTextContents()).map(Number), [counties.length, counties.length, 0, 0, 0]);
  assert.deepEqual(await segments.evaluateAll(items => items.map(item => item.getAttribute('data-status'))), ['Not started']);
});

test('Counties sorts the snapshot by raw metrics, stably placing unavailable values last', async t => {
  const page = await open(t);
  const state: Progress = { version: 1, cards: {
    cornwall: { ...reviewed, difficulty: 4.04, stability: 2.101 },
    kent: { ...reviewed, difficulty: 4.01, stability: 2.1 },
    bristol: { ...reviewed, difficulty: 4.01, stability: 2.1 },
    'north-yorkshire': { ...reviewed, difficulty: 9.98, stability: .8 },
    'greater-london': { ...reviewed, difficulty: 11, stability: 1e-10, last_review: now },
    devon: createEmptyCard(prior),
  } };
  await mount(page, state);
  const table = page.getByRole('table', { name: 'Counties', exact: true });
  const names = () => table.getByRole('rowheader').allTextContents();
  const cells = (name: string) => table.getByRole('row').filter({ has: page.getByRole('rowheader', { name, exact: true }) }).getByRole('cell');
  const difficulty = table.getByRole('button', { name: 'Difficulty', exact: true });
  const recall = table.getByRole('button', { name: 'Recall now', exact: true });
  const active = table.locator('thead th[aria-sort]');
  const initial = await names();
  assert.deepEqual(initial, counties.map(({ name }) => name).sort((a, b) => a.localeCompare(b, 'en')));
  assert.equal(await table.getByRole('img').count(), 0);
  assert.equal(await active.count(), 0);
  assert.equal(await cells('Cornwall').locator('time').getAttribute('datetime'), reviewed.due.toISOString());
  assert.deepEqual(await cells('Devon').allTextContents(), ['Not started', '—', '—', '—']);
  assert.deepEqual((await cells('Greater London').allTextContents()).slice(0, 3), ['Learning', '—', '—']);
  const rounded = (await cells('Cornwall').allTextContents()).slice(1, 3);
  assert.deepEqual(rounded, (await cells('Kent').allTextContents()).slice(1, 3));

  await recall.focus();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await difficulty.evaluate(el => el === document.activeElement), true);
  const assertSort = async (label: string, direction: string, first: string[]) => {
    assert.equal(await active.count(), 1);
    assert.equal(await active.getByRole('button', { name: label, exact: true }).count(), 1);
    assert.equal(await active.getAttribute('aria-sort'), direction);
    assert.deepEqual(await names(), [...first, ...initial.filter(name => !first.includes(name))]);
  };
  await page.keyboard.press('Enter');
  await assertSort('Difficulty', 'ascending', ['Bristol', 'Kent', 'Cornwall', 'North Yorkshire']);
  await page.keyboard.press('Space');
  await assertSort('Difficulty', 'descending', ['North Yorkshire', 'Cornwall', 'Bristol', 'Kent']);
  await page.keyboard.press('Tab');
  assert.equal(await recall.evaluate(el => el === document.activeElement), true);
  await page.clock.setFixedTime(new Date('2026-05-10T12:00:00Z'));
  await page.keyboard.press('Enter');
  await assertSort('Recall now', 'ascending', ['North Yorkshire', 'Bristol', 'Kent', 'Cornwall']);
  await page.keyboard.press('Space');
  await assertSort('Recall now', 'descending', ['Cornwall', 'Bristol', 'Kent', 'North Yorkshire']);
  assert.deepEqual((await cells('Cornwall').allTextContents()).slice(1, 3), rounded);
  await mount(page, state);
  assert.deepEqual(await names(), initial);
  assert.notEqual(await cells('Cornwall').nth(2).textContent(), rounded[1]);
});

test('Review calendars use the selected snapshot, keep independent pages and support arrow navigation', async t => {
  const page = await open(t);
  await mount(page, {
    ...nameMode,
    cards: { ...nameMode.cards, 'north-yorkshire': { ...reviewed, due: prior }, devon: createEmptyCard(prior), elsewhere: reviewed },
    reviewLog: ['2026-01-03T11:00:00Z', '2026-05-03T10:00:00Z', '2026-05-03T11:00:00Z', '2026-05-03T11:10:00Z'],
    reviewCountries: { 0: 'cornwall', 1: 'kent', 2: 'elsewhere' },
  }, true);
  const completed = page.getByRole('region', { name: 'Completed reviews', exact: true });
  const due = page.getByRole('region', { name: 'Reviews due', exact: true });
  const today = (name: typeof completed) => name.locator('[aria-current="date"]');
  assert.match((await today(completed).getAttribute('aria-label')) ?? '', /: 2 attempts$/);
  assert.match((await today(due).getAttribute('aria-label')) ?? '', /: 2 cards due \(1 overdue\)$/);
  assert.match((await due.locator('[data-date="2026-05-04"]').getAttribute('aria-label')) ?? '', /: 1 card due$/);
  await completed.getByRole('button', { name: 'Previous 13 weeks' }).click();
  assert.match((await completed.locator('[data-date="2026-01-03"]').getAttribute('aria-label')) ?? '', /: 1 attempt$/);
  assert.equal(await today(completed).count(), 0);
  assert.equal(await today(due).count(), 1);
  await completed.getByRole('button', { name: 'Today' }).click();
  await today(completed).focus();
  await page.keyboard.press('ArrowUp');
  assert.equal(await completed.locator('[data-date="2026-05-02"]').evaluate(el => el === document.activeElement), true);
  assert.equal(await completed.getByRole('grid').locator('[tabindex="0"]').count(), 1);

  await mount(page, findMode);
  assert.equal(await page.getByRole('grid').count(), 0);
  assert.equal(await completed.getByText('No completed reviews recorded.').count(), 1);
  assert.equal(await due.getByText('No reviews due.').count(), 1);
});

test('320px Stats keeps sort targets, county text and calendar tooltips inside the responsive layout', async t => {
  const page = await open(t, { viewport: { width: 320, height: 760 }, isMobile: true, hasTouch: true, colorScheme: 'dark' }, true);
  await mount(page, {
    ...nameMode,
    cards: { ...nameMode.cards, 'east-riding-of-yorkshire': { ...reviewed, difficulty: 10, due: new Date('2026-09-30T12:45:00Z') } },
    reviewLog: ['2026-05-03T11:00:00Z'],
    reviewCountries: { 0: 'kent' },
  });
  const table = page.getByRole('table', { name: 'Counties', exact: true });
  for (const label of ['Difficulty', 'Recall now']) {
    const button = table.getByRole('button', { name: label, exact: true });
    const target = await button.boundingBox();
    const header = await button.locator('..').boundingBox();
    assert.ok(target && header && target.width >= 44 && target.height >= 44, `${label} touch target must be at least 44×44`);
    assert.ok(target.x >= header.x && target.x + target.width <= header.x + header.width + 1);
    await button.tap();
    assert.equal(await button.locator('..').getAttribute('aria-sort'), 'ascending');
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  assert.deepEqual(await table.evaluate(el => Array.from(el.querySelectorAll('th, td')).flatMap(cell => {
    const box = cell.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(cell);
    return Array.from(range.getClientRects()).some(rect => rect.left < box.left - 1 || rect.right > box.right + 1) ? [cell.textContent] : [];
  })), []);
  const canvas = () => page.locator('html').evaluate(el => getComputedStyle(el).backgroundColor);
  assert.equal(await canvas(), 'rgb(25, 34, 30)');
  await page.emulateMedia({ colorScheme: 'light' });
  assert.equal(await canvas(), 'rgb(247, 247, 244)');

  const completed = page.getByRole('grid', { name: 'Completed reviews', exact: true });
  const due = page.getByRole('grid', { name: 'Reviews due', exact: true });
  const tile = completed.locator('[aria-current="date"]');
  await tile.tap();
  assert.equal(await tile.getAttribute('aria-pressed'), 'true');
  const tooltip = page.getByRole('tooltip');
  assert.equal(await tooltip.textContent(), 'Sunday, May 3, 2026: 1 completed');
  const tip = await tooltip.boundingBox();
  const anchor = await tile.boundingBox();
  assert.ok(tip && anchor && tip.x >= 0 && tip.x + tip.width <= 320);
  assert.ok(tip.x < anchor.x + anchor.width && tip.x + tip.width > anchor.x);
  assert.ok(Math.abs(anchor.width - anchor.height) < 1);
  await due.locator('[aria-current="date"]').tap();
  assert.equal(await tile.getAttribute('aria-pressed'), 'false');
  assert.equal(await tooltip.textContent(), 'Sunday, May 3, 2026: 1 due (0 overdue)');
});
