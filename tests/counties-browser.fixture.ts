import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TestContext } from 'node:test';
import { chromium } from 'playwright-core';
import type { Browser, BrowserContextOptions, Locator, Page } from 'playwright-core';
import type { Card } from 'ts-fsrs';

export type Mode = 'name' | 'find';
export const modeKey = (mode: Mode) => `county-trainer:progress:v1:${mode}`;
export const codes = ['cornwall', 'kent', 'greater-london', 'devon', 'north-yorkshire'] as const;
export const otherModeCodes = ['bedfordshire', 'berkshire', 'bristol', 'buckinghamshire', 'cambridgeshire'] as const;
export const now = new Date('2026-05-03T12:00:00.000Z');
export const today = now.toISOString().slice(0, 10);
export const desktop = { width: 1100, height: 850 };
export const phone = { viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true } satisfies BrowserContextOptions;
export const compactPhone = { ...phone, viewport: { width: 320, height: 620 } };
export const short = 1800;

const mime: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.md': 'text/markdown', '.ico': 'image/x-icon',
  '.png': 'image/png', '.woff2': 'font/woff2', '.webp': 'image/webp',
};
let server: Server | undefined;
let browser: Browser | undefined;
let url: string;

export async function setup() {
  if (process.env.COUNTY_TEST_URL) {
    url = new URL(process.env.COUNTY_TEST_URL).href;
    assert.match(url, /^https?:\/\//u);
  } else {
    const dist = resolve(process.env.COUNTY_TEST_DIST ?? fileURLToPath(new URL('../dist', import.meta.url)));
    await readFile(join(dist, 'index.html')).catch(cause => {
      throw new Error(`Missing static build at ${dist}; build the app or set COUNTY_TEST_URL`, { cause });
    });
    const local = createServer(async (req, res) => {
      try {
        const path = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname);
        const target = resolve(dist, /^\/(?:stats\/?)?$/u.test(path) ? 'index.html' : `.${path}`);
        const rel = relative(dist, target);
        const contentType = mime[extname(target)];
        if (!rel || rel.startsWith('..') || !contentType) throw new Error('Not a site asset');
        const body = await readFile(target);
        res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store' }).end(body);
      } catch {
        if (!res.headersSent) res.writeHead(404);
        res.end();
      }
    });
    server = local;
    await new Promise<void>((ok, fail) => {
      local.once('error', fail);
      local.listen(0, '127.0.0.1', ok);
    });
    const address = local.address();
    assert.ok(address && typeof address !== 'string');
    url = `http://127.0.0.1:${address.port}/`;
  }
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH ?? '/usr/bin/google-chrome', headless: true, timeout: 8000,
  });
}

export async function teardown() {
  try { await browser?.close(); }
  finally {
    if (server?.listening) await new Promise<void>(ok => server?.close(() => ok()));
  }
}

export async function navigate(page: Page, target = url) {
  const response = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 8000 });
  assert.ok(response?.ok(), `HTTP ${response?.status()} loading ${target}`);
  assert.equal(new URL(page.url()).origin, new URL(target).origin, 'Unexpected origin');
}

export async function open(t: TestContext, options?: BrowserContextOptions, draw = 0) {
  assert.ok(browser);
  const context = await browser.newContext({ viewport: desktop, locale: 'en-US', timezoneId: 'UTC', ...options });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => {
    await context.close();
    assert.deepEqual(errors, [], 'Uncaught browser errors');
  });
  page.setDefaultTimeout(2800);
  page.setDefaultNavigationTimeout(8000);
  await page.clock.setFixedTime(now);
  // A zero draw leaves the forward shuffle in candidate order.
  await page.addInitScript(value => { Math.random = () => value; }, draw);
  await navigate(page);
  return page;
}

// Contract/Flags copy lives here so harmless wording adjustments are local.
export const button = (p: Page, name: string | RegExp) => p.getByRole('button', { name, exact: typeof name === 'string' });
export const link = (p: Page, name: string) => p.getByRole('link', { name, exact: true });
export const heading = (p: Page, name: string | RegExp) => p.getByRole('heading', { name, exact: typeof name === 'string' });
export const switcher = (p: Page, mode: Mode) => button(p, new RegExp(`^${mode} it$`, 'i'));
export const learn = (p: Page) => button(p, 'Learn 5 counties');
export const more = (p: Page) => button(p, 'Learn 5 more');
export const next = (p: Page) => button(p, 'Next');
export const confirm = (p: Page) => button(p, /^Confirm/i);
export const skip = (p: Page) => button(p, /^Don['’]t know$/i);
export const answer = (p: Page) => p.getByRole('combobox', { name: 'County', exact: true });
export const list = (p: Page) => p.getByRole('listbox', { name: 'County suggestions', exact: true });
export const recent = (p: Page) => p.getByRole('list', { name: 'Recent answers, oldest to newest', exact: true });
export const map = (p: Page) => p.locator('.county-map');
export const svgMap = (p: Page) => map(p).locator('svg').filter({ has: p.locator('path[data-code]') });
export const county = (p: Page, code: string) => map(p).locator(`path[data-code="${code}"]`);
export const zoom = (p: Page, action: 'in' | 'out' | 'reset') => map(p).getByRole('button', {
  name: action === 'reset' ? /^(?:reset|fit)(?: (?:zoom|view|map(?: view)?))?$/i : new RegExp(`^zoom ${action}$`, 'i'),
});
export const stage = (p: Page, kind: 'new' | 'retry' | 'review', count: number) => p.getByText(
  new RegExp(`^${kind}\\s*[·:]\\s*${count} ${kind === 'review' ? 'due' : 'remaining'}$`, 'i'),
);

export async function visible(locator: Locator, because: string) {
  try { await locator.waitFor({ timeout: short }); }
  catch (cause) { throw new Error(because, { cause }); }
}
export async function focused(locator: Locator) {
  assert.equal(await locator.evaluate(el => el === document.activeElement), true, `${locator} must receive focus`);
}
export async function mode(page: Page, expected: Mode, touch = false) {
  const selected = switcher(page, expected);
  await visible(selected, `Missing accessible ${expected === 'name' ? 'Name it' : 'Find it'} mode control`);
  if (await selected.getAttribute('aria-pressed') !== 'true') await (touch ? selected.tap() : selected.click());
  await expectMode(page, expected);
}
export async function expectMode(page: Page, expected: Mode) {
  assert.equal(await switcher(page, expected).getAttribute('aria-pressed'), 'true');
  assert.equal(await switcher(page, expected === 'name' ? 'find' : 'name').getAttribute('aria-pressed'), 'false');
}
export async function start(page: Page, touch = false) {
  const control = learn(page);
  await visible(control, 'Fresh Practice must offer an enabled “Learn 5 counties” action');
  await (touch ? control.tap() : control.click());
}
export async function recall(page: Page) {
  const input = answer(page);
  await visible(input, 'Name it must show its accessible County combobox');
  assert.equal(await input.getAttribute('placeholder'), 'County name');
  assert.equal(await input.inputValue(), '');
  assert.equal(await input.getAttribute('aria-expanded'), 'false');
  await focused(input);
  return input;
}
export async function prompt(page: Page, name: string) {
  const title = page.getByText(`Find ${name}`, { exact: true });
  await visible(title.first(), `Find it must visibly ask for ${name}`);
  assert.equal(await answer(page).count(), 0, 'Find it must not show a naming field');
}
export async function result(page: Page, outcome: 'Correct' | 'Not quite' | 'Skipped', name: string) {
  const title = heading(page, new RegExp(`^${outcome}: ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[ .])`));
  await visible(title, `Missing ${outcome} feedback identifying ${name}`);
  await focused(next(page));
}
export async function typeAnswer(page: Page, name: string) {
  await answer(page).fill(name);
  await page.keyboard.press('Enter');
}

export const stored = (p: Page, mode: Mode = 'name') => p.evaluate(key => localStorage.getItem(key), modeKey(mode));
export const both = (p: Page) => Promise.all([stored(p, 'name'), stored(p, 'find')]);

export async function ungradedFind(page: Page, before: string | null) {
  assert.equal(await stored(page, 'find'), before, 'Find progress cannot change before confirmation');
  assert.equal(await next(page).count(), 0, 'Next must not be offered before confirmation');
  assert.equal(await heading(page, /^(?:Correct|Not quite|Skipped):/i).count(), 0, 'No feedback before confirmation');
  assert.equal(await map(page).locator('.county-map__highlight--target').count(), 0, 'No target reveal before confirmation');
}

export async function noFindPick(page: Page, before: string | null) {
  await ungradedFind(page, before);
  const action = confirm(page);
  assert.ok(await action.count() === 0 || !await action.isEnabled(), 'Only a county pick may enable confirmation');
}

type SavedCard = Omit<Card, 'last_review' | 'due'> & { due: string; last_review?: string };
export type SavedProgress = {
  version: 1;
  cards: Record<string, SavedCard>;
  reviewLog?: string[];
  reviewCountries?: Record<string, string>;
  retryQueue?: string[];
};
export async function saved(p: Page, mode: Mode = 'name'): Promise<SavedProgress> {
  const raw = await stored(p, mode);
  assert.ok(raw, `Expected a saved ${mode} mode snapshot`);
  const data: unknown = JSON.parse(raw);
  assert.ok(data && typeof data === 'object' && 'version' in data && data.version === 1 && 'cards' in data && data.cards);
  return data as SavedProgress;
}
export async function seed(page: Page, mode: Mode, data: object) {
  await page.evaluate(([key, bytes]) => localStorage.setItem(key, bytes), [modeKey(mode), JSON.stringify(data)]);
  await page.reload({ waitUntil: 'domcontentloaded' });
}
export const json = (value: object): unknown => JSON.parse(JSON.stringify(value));

export const paints = (page: Page) => map(page).locator('path[data-code]').evaluateAll(paths => {
  // Highlights paint on top of the original path, leaving its hit area untouched.
  const overlays = new Map(Array.from(document.querySelectorAll('.county-map__highlight'),
    node => [node.getAttribute('d'), node] as const));
  return Object.fromEntries(paths.map(path => [path.getAttribute('data-code')!,
    getComputedStyle(overlays.get(path.getAttribute('d')) ?? path).fill]));
});
export const changedPaint = (idle: Record<string, string>, current: Record<string, string>) =>
  Object.keys(idle).filter(code => idle[code] !== current[code]);
export async function noCountyLabels(page: Page) {
  const stageMap = map(page);
  await visible(stageMap, 'Practice must render the county map');
  const keys = Object.keys(await paints(page));
  assert.ok(keys.length && keys.every(code => /^[a-z]+(?:-[a-z]+)*$/u.test(code)), 'Map needs canonical county paths');
  const countyNames = new RegExp(`\\b(?:${keys.map(code => code.replaceAll('-', '[- ]')).join('|')})\\b`, 'iu');
  assert.doesNotMatch(await stageMap.ariaSnapshot(), countyNames);
  const leaks = await stageMap.locator('[aria-label], [title], svg title, svg text').evaluateAll(elements => elements
    .flatMap(el => [el.getAttribute('aria-label'), el.getAttribute('title'), el.textContent?.trim()]).filter(Boolean));
  assert.doesNotMatch(leaks.join('\n'), countyNames);
}

export type Point = { x: number; y: number };
export async function mapBox(page: Page) {
  const bounds = await svgMap(page).boundingBox();
  assert.ok(bounds && bounds.width > 0 && bounds.height > 0, 'Expected a visible map SVG');
  return bounds;
}
export async function projection(page: Page, code = 'kent') {
  return county(page, code).evaluate(el => {
    assertPath(el);
    function assertPath(value: Element): asserts value is SVGPathElement {
      if (!(value instanceof SVGPathElement)) throw new Error('Expected an SVG county path');
    }
    const matrix = el.getScreenCTM();
    if (!matrix) throw new Error('Expected a rendered SVG projection');
    const { x, y, width, height } = el.getBBox();
    const center = new DOMPoint(x + width / 2, y + height / 2).matrixTransform(matrix);
    return { x: center.x, y: center.y, scale: Math.sqrt(Math.abs(matrix.a * matrix.d - matrix.b * matrix.c)) };
  });
}
async function maybeHit(page: Page, code: string, margin: number): Promise<Point | null> {
  return county(page, code).evaluate((el, margin) => {
    if (!(el instanceof SVGPathElement) || !el.ownerSVGElement) throw new Error('Expected a county SVG path');
    const matrix = el.getScreenCTM();
    if (!matrix) return null;
    const bounds = el.getBBox();
    const frame = el.ownerSVGElement.getBoundingClientRect();
    const candidates = [.5, .45, .55, .4, .6, .35, .65, .3, .7, .25, .75, .2, .8, .15, .85, .1, .9];
    for (const fx of candidates) for (const fy of candidates) {
      const p = new DOMPoint(bounds.x + bounds.width * fx, bounds.y + bounds.height * fy);
      if (!el.isPointInFill(p)) continue;
      const { x, y } = p.matrixTransform(matrix);
      if (x < Math.max(frame.left + margin, margin) || x > Math.min(frame.right - margin, innerWidth - margin)
          || y < Math.max(frame.top + margin, margin) || y > Math.min(frame.bottom - margin, innerHeight - margin)) continue;
      if (document.elementFromPoint(x, y)?.closest('path[data-code]') === el) return { x, y };
    }
    return null;
  }, margin);
}
export async function hit(page: Page, codes: string | readonly string[], margin = 2): Promise<Point> {
  for (const code of typeof codes === 'string' ? [codes] : codes) {
    const point = await maybeHit(page, code, margin);
    if (point) return point;
  }
  assert.fail(`No real pointer hit point found in ${codes}; check map visibility/interaction`);
}
export async function mapClick(page: Page, code: string, touch = false) {
  const { x, y } = await hit(page, code);
  await (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
}
export async function drag(page: Page, from: Point, dx: number, dy: number, touch = false) {
  if (!touch) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + dx, from.y + dy, { steps: 7 });
    await page.mouse.up();
    return;
  }
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...from, id: 1 }] });
    for (let i = 1; i <= 7; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove',
      touchPoints: [{ x: from.x + dx * i / 7, y: from.y + dy * i / 7, id: 1 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await cdp.detach(); }
}
