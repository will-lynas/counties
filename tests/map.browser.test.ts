import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { MapView } from '../src/map.ts';
import { shapes as realShapes, viewBox as realViewBox } from '../src/geometry.ts';
import { readFile } from 'node:fs/promises';
import { test, before, after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import type { Browser, Page } from 'playwright-core';

// Synthetic hit-testing fixture only. These rectangles are not English county boundaries.
const names = Array.from({ length: 48 }, (_, index) =>
  ['cornwall', 'greater-london', 'city-of-london'][index] ?? `fixture-${index}`);
const viewBox = [10, 20, 800, 600] as const;
const shapes = names.map((code, index) => {
  const x = 10 + index % 8 * 100;
  const y = 20 + Math.floor(index / 8) * 100;
  if (code === 'city-of-london') return { code, d: 'M159.7 69.7h.6v.6h-.6Z', x: 160, y: 70 };
  const hole = code === 'greater-london' ? 'M159.7 69.7h.6v.6h-.6Z' : '';
  return { code, d: `M${x} ${y}h100v100h-100Z${hole}`, x: x + 40, y: y + 40 };
});

const html = `<!doctype html><meta charset="utf-8"><title>Synthetic map input fixture — NOT England geometry</title>
<style>body{margin:0;min-height:1200px}.map-tray{width:900px;height:540px}</style><link rel="stylesheet" href="/map.css">
<main><div class="map-tray"></div><button id="outside">Outside map</button></main>
<script type="module" src="/map-fixture.js"></script>`;
const server = createServer();
let browser: Browser;
let url: string;

before(async () => {
  const entry = {
    contents: `import {createMap} from './src/map.ts';
      import type { MapView } from './src/map.ts';
      const testWindow = window as Window & { picks: string[]; mount: (options?: {target?: string; guess?: string; view?: MapView}, interactive?: boolean) => void; map: ReturnType<typeof createMap> };
      testWindow.picks = [];
      testWindow.mount = (options = {}, interactive = true) => {
        testWindow.map = createMap({...options, onPick: interactive ? code => testWindow.picks.push(code) : undefined});
        document.querySelector('.map-tray')!.replaceChildren(testWindow.map.element);
      };
      testWindow.mount();`,
    resolveDir: fileURLToPath(new URL('../', import.meta.url)),
    loader: 'ts',
  } as const;
  const realBundle = await build({ stdin: entry, bundle: true, write: false, format: 'esm' });
  const bundle = await build({
    stdin: entry,
    bundle: true, write: false, format: 'esm',
    plugins: [{ name: 'synthetic-map-fixture', setup(plugin) {
      plugin.onResolve({ filter: /(?:^|\/)geometry\.ts$/ }, () => ({ path: 'geometry', namespace: 'test-fixture' }));
      plugin.onLoad({ filter: /.*/, namespace: 'test-fixture' }, () => ({
        contents: `export const viewBox=${JSON.stringify(viewBox)}; export const shapes=${JSON.stringify(shapes)};`,
      }));
    } }],
  });
  const css = await readFile(new URL('../src/map.css', import.meta.url), 'utf8');
  server.on('request', (request, response) => {
    if (request.url === '/') response.writeHead(200, { 'Content-Type': 'text/html' }).end(html);
    else if (request.url === '/real') response.writeHead(200, { 'Content-Type': 'text/html' }).end(html
      .replace('Synthetic map input fixture — NOT England geometry', 'England map browser test — real boundaries')
      .replace('/map-fixture.js', '/map-real.js'));
    else if (request.url === '/map-fixture.js') response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(bundle.outputFiles[0].text);
    else if (request.url === '/map-real.js') response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(realBundle.outputFiles[0].text);
    else if (request.url === '/map.css') response.writeHead(200, { 'Content-Type': 'text/css' }).end(css);
    else response.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
});

after(async () => {
  await browser?.close();
  server.close();
});

interface FixtureWindow extends Window {
  picks: string[];
  mount(options: { target?: string; guess?: string; view?: MapView }, interactive: boolean): void;
  map: { getView(): MapView };
}

async function open(hasTouch = false, real = false): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 940, height: 600 }, hasTouch });
  await page.goto(real ? `${url}real` : url);
  await page.locator('.county-map svg').waitFor({ timeout: 2000 });
  return page;
}

async function project(page: Page, x: number, y: number) {
  return page.evaluate(([x, y]) => {
    const path = document.querySelector<SVGPathElement>('.county-map path[data-code]')!;
    const p = new DOMPoint(x, y).matrixTransform(path.getScreenCTM()!);
    return { x: p.x, y: p.y };
  }, [x, y]);
}

function closePoint(actual: { x: number; y: number }, expected: { x: number; y: number }) {
  assert.ok(Math.hypot(actual.x - expected.x, actual.y - expected.y) < 0.1,
    `${JSON.stringify(actual)} should match ${JSON.stringify(expected)}`);
}

async function scaleOf(page: Page) {
  const a = await project(page, 10, 20);
  const b = await project(page, 110, 20);
  return (b.x - a.x) / 90;
}

function picked(page: Page) {
  return page.evaluate(() => (window as unknown as FixtureWindow).picks);
}

test('native Chrome mouse can pick all 48 synthetic counties; SVG is neither stretched nor named', async () => {
  const page = await open();
  try {
    const svg = page.locator('.county-map > svg');
    assert.equal(await svg.getAttribute('viewBox'), viewBox.join(' '));
    assert.deepEqual(await svg.boundingBox(), { x: 0, y: 0, width: 900, height: 540 });
    assert.equal(await svg.locator('path[data-code]').count(), 48);
    assert.equal(await svg.locator('path[aria-label], title, text').count(), 0);
    const a = await project(page, 10, 20);
    const b = await project(page, 810, 620);
    assert.ok(Math.abs((b.x - a.x) / (b.y - a.y) - 800 / 600) < 1e-8);
    // City is 0.54 CSS pixels wide at national scale; its physical centre remains a true hit.
    for (const shape of shapes) {
      const p = await project(page, shape.x, shape.y);
      await page.mouse.click(p.x, p.y);
    }
    assert.deepEqual(await picked(page), names);
  } finally { await page.close(); }
});

test('native wheel and Ctrl-wheel trackpad emulation zoom under an off-center cursor', async () => {
  const page = await open();
  try {
    const cursor = { x: 225, y: 180 };
    const anchor = { x: 160, y: 220 };
    closePoint(await project(page, anchor.x, anchor.y), cursor);
    await page.mouse.move(cursor.x, cursor.y);
    await page.mouse.wheel(0, -180);
    await page.waitForFunction(() => document.querySelector<SVGPathElement>('path[data-code]')!.getScreenCTM()!.a > 1);
    closePoint(await project(page, anchor.x, anchor.y), cursor);
    const wheelScale = await scaleOf(page);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -30);
    await page.keyboard.up('Control');
    await page.waitForFunction(scale => document.querySelector<SVGPathElement>('path[data-code]')!.getScreenCTM()!.a > scale,
      wheelScale * 0.9 + 0.01);
    closePoint(await project(page, anchor.x, anchor.y), cursor);
    await page.mouse.wheel(0, 1000);
    await page.waitForFunction(() => Math.abs(document.querySelector<SVGPathElement>('path[data-code]')!.getScreenCTM()!.a - .9) < .001);
    assert.equal(await page.evaluate(() => scrollY), 0);
  } finally { await page.close(); }
});

for (const ctrl of [false, true]) test(`holding the mouse during ${ctrl ? 'Ctrl-wheel' : 'wheel'} zoom never picks on release`, async () => {
  const page = await open(false, true);
  try {
    const kent = realShapes.find(shape => shape.code === 'kent')!;
    const { x, y } = await project(page, kent.x, kent.y);
    await page.mouse.move(x, y);
    await page.mouse.down();
    if (ctrl) await page.keyboard.down('Control');
    await page.mouse.wheel(0, -100);
    await page.waitForFunction(() => (window as unknown as FixtureWindow).map.getView().scale > 1);
    if (ctrl) await page.keyboard.up('Control');
    assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('data-code'), { x, y }), 'kent');
    await page.mouse.up();
    assert.deepEqual(await picked(page), []);
    await page.mouse.click(x, y);
    assert.deepEqual(await picked(page), ['kent']);
  } finally { await page.close(); }
});

test('native Tab keys and labelled buttons zoom and reset without consuming outside keys', async () => {
  const page = await open();
  try {
    await page.keyboard.press('Tab');
    const svg = page.getByRole('group', { name: 'County map' });
    assert.equal(await svg.evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('+');
    assert.ok(await scaleOf(page) > 1);
    closePoint(await project(page, 410, 320), { x: 450, y: 270 });
    await page.keyboard.press('-');
    assert.equal(await scaleOf(page), 1);
    await page.getByRole('button', { name: 'Zoom in' }).click();
    assert.ok(await scaleOf(page) > 1);
    await page.getByRole('button', { name: 'Zoom out' }).click();
    assert.equal(await scaleOf(page), 1);
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await page.getByRole('button', { name: 'Reset map view' }).click();
    assert.equal(await scaleOf(page), 1);
    await svg.focus();
    await page.keyboard.press('=');
    assert.ok(await scaleOf(page) > 1);
    await page.keyboard.press('0');
    assert.equal(await scaleOf(page), 1);
    await page.locator('#outside').focus();
    await page.keyboard.press('+');
    assert.equal(await scaleOf(page), 1);
    assert.deepEqual(await picked(page), []);
  } finally { await page.close(); }
});

test('arrows preview all 48 real counties without names; only a fresh Enter picks the visible county', async () => {
  const page = await open(false, true);
  try {
    const svg = page.getByRole('group', { name: 'County map' });
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    const preview = () => svg.evaluate(el => {
      const focus = el.querySelector('.county-map__highlight--focus');
      if (!focus) return null;
      const path = [...el.querySelectorAll<SVGPathElement>('path[data-code]')]
        .find(p => p.getAttribute('d') === focus.getAttribute('d'))!;
      const style = getComputedStyle(focus);
      const box = focus.getBoundingClientRect();
      const viewport = el.getBoundingClientRect();
      return {
        code: path.dataset.code,
        visible: style.fill !== getComputedStyle(path).fill && box.width + parseFloat(style.strokeWidth) >= 8 &&
          box.right > viewport.left && box.left < viewport.right && box.bottom > viewport.top && box.top < viewport.bottom,
      };
    });
    await page.keyboard.press('ArrowDown');
    const first = await preview();
    assert.ok(first?.visible);
    await page.keyboard.press('ArrowUp');
    assert.notEqual((await preview())?.code, first.code);
    await page.keyboard.press('ArrowRight');
    assert.deepEqual(await preview(), first);
    for (const key of ['+', '=', '-']) await page.keyboard.press(key);
    await page.keyboard.press('ArrowLeft');
    const last = await preview();
    assert.ok(last?.visible && last.code !== first.code);
    await page.keyboard.press('0');
    assert.deepEqual(await picked(page), []);
    assert.match(await svg.getAttribute('aria-description') ?? '', /arrow.*enter/i);
    const expected: string[] = [];
    for (const _ of realShapes) {
      await page.keyboard.press('ArrowRight');
      const current = await preview();
      assert.ok(current?.code && current.visible);
      assert.equal(await svg.locator('title, text, [aria-label]').count(), 0);
      expected.push(current.code);
      await page.keyboard.down('Enter');
      await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
    }
    assert.deepEqual(await picked(page), expected);
    assert.deepEqual(expected.sort(), realShapes.map(shape => shape.code).sort());
    await page.keyboard.press('Tab');
    assert.equal(await preview(), null);
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('ArrowDown');
    const county = realShapes.find(shape => shape.code === first.code)!;
    const point = await project(page, county.x, county.y);
    await page.mouse.click(point.x, point.y);
    assert.equal(await preview(), null);
    assert.equal((await picked(page)).at(-1), first.code);
    await page.evaluate(() => (window as unknown as FixtureWindow).mount({ target: 'cornwall' }, false));
    await svg.focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await preview(), null);
  } finally { await page.close(); }
});

test('deep zoom makes the subpixel City shape a usable hit without stealing Greater London', async () => {
  const page = await open();
  try {
    const city = await project(page, 160, 70);
    await page.mouse.move(city.x, city.y);
    await page.mouse.wheel(0, -1800);
    await page.waitForFunction(() => document.querySelector<SVGPathElement>('path[data-code]')!.getScreenCTM()!.a > 40,
      undefined, { timeout: 1500 });
    const zoomedCity = await project(page, 160, 70);
    closePoint(zoomedCity, city);
    await page.mouse.click(zoomedCity.x + 8, zoomedCity.y + 8);
    await page.mouse.click(zoomedCity.x + 28, zoomedCity.y + 20);
    assert.deepEqual(await picked(page), ['city-of-london', 'greater-london']);
  } finally { await page.close(); }
});

test('captured mouse drag pans and never selects, even when released on the same county', async () => {
  const page = await open();
  try {
    const cursor = await project(page, 150, 60);
    await page.mouse.move(cursor.x, cursor.y);
    await page.mouse.wheel(0, -350);
    await page.waitForFunction(() => document.querySelector<SVGPathElement>('path[data-code]')!.getScreenCTM()!.a > 1,
      undefined, { timeout: 1500 });
    const before = await project(page, 150, 60);
    await page.mouse.down();
    await page.mouse.move(cursor.x + 45, cursor.y + 20, { steps: 4 });
    await page.mouse.up();
    closePoint(await project(page, 150, 60), { x: before.x + 45, y: before.y + 20 });
    assert.deepEqual(await picked(page), []);
    await page.mouse.click(cursor.x + 45, cursor.y + 20);
    assert.deepEqual(await picked(page), ['greater-london']);
  } finally { await page.close(); }
});

test('native Chrome touch taps select, but a pinch and trailing finger never do', async () => {
  const page = await open(true);
  try {
    const tap = await project(page, 50, 60);
    await page.touchscreen.tap(tap.x, tap.y);
    assert.deepEqual(await picked(page), ['cornwall']);
    const client = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: { id: number; x: number; y: number }[]) =>
      client.send('Input.dispatchTouchEvent', { type, touchPoints });
    const stationary = { id: 1, ...tap };
    const moving = { id: 2, x: tap.x + 54, y: tap.y + 36 };
    const moved = { id: 2, x: tap.x + 108, y: tap.y + 72 };
    await touch('touchStart', [stationary, moving]);
    await touch('touchMove', [stationary, moved]);
    await touch('touchEnd', [moved]);
    // The last finger must still be a valid tap on the same county, absent gesture suppression.
    closePoint(await project(page, 50, 60), tap);
    await touch('touchEnd', []);
    assert.ok(Math.abs(await scaleOf(page) - 2) < .02);
    closePoint(await project(page, 80, 80), moving);
    assert.deepEqual(await picked(page), ['cornwall']);
  } finally { await page.close(); }
});

test('touch pick suppresses compatibility mousedown on the replacement map without suppressing mouse focus', async () => {
  const page = await open(true);
  try {
    await page.evaluate(() => {
      document.addEventListener('mousedown', () => { document.body.dataset.mouseDown = 'yes'; }, true);
      document.addEventListener('click', () => { document.body.dataset.clicked = 'yes'; }, { once: true });
      document.addEventListener('pointerup', () => {
        (window as unknown as FixtureWindow).mount({ target: 'cornwall' }, false);
        document.querySelector<HTMLButtonElement>('#outside')!.focus();
      }, { once: true });
    });
    const tap = await project(page, 50, 60);
    await page.touchscreen.tap(tap.x, tap.y);
    await page.waitForFunction(() => document.body.dataset.clicked, undefined, { timeout: 1500 });
    assert.deepEqual(await picked(page), ['cornwall']);
    assert.equal(await page.locator('body').getAttribute('data-mouse-down'), null);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'outside');
    await page.mouse.click(tap.x, tap.y);
    assert.equal(await page.locator('body').getAttribute('data-mouse-down'), 'yes');
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.county-map svg')), true);
    await page.getByRole('button', { name: 'Zoom in' }).tap();
    assert.ok(await scaleOf(page) > 1);
  } finally { await page.close(); }
});

test('two fingers translating together at minimum zoom keep the original pinch baseline', async () => {
  const page = await open(true);
  try {
    const client = await page.context().newCDPSession(page);
    const pair = (left: number, right: number) => [{ id: 1, x: left, y: 270 }, { id: 2, x: right, y: 270 }];
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pair(400, 500) });
    // Deliver the inward movement first, so the intermediate distance hits the lower clamp.
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pair(420, 500) });
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pair(420, 520) });
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    assert.equal(await scaleOf(page), 1);
    await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pair(370, 570) });
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    assert.equal(await scaleOf(page), 2);
    closePoint(await project(page, 410, 320), { x: 470, y: 270 });
    assert.deepEqual(await picked(page), []);
  } finally { await page.close(); }
});

test('all 48 actual county geometries can be selected in Chrome', async () => {
  const page = await open(false, true);
  try {
    assert.equal(realShapes.length, 48);
    assert.equal(await page.locator('.county-map > svg').getAttribute('viewBox'), realViewBox.join(' '));
    const city = realShapes.find(shape => shape.code === 'city-of-london')!;
    for (const shape of [...realShapes.filter(shape => shape !== city), city]) {
      const p = await project(page, shape.x, shape.y);
      if (shape === city) {
        await page.mouse.move(p.x, p.y);
        await page.mouse.wheel(0, -1800);
        await page.waitForFunction(() => Number((window as unknown as FixtureWindow).map.getView().scale) > 40,
          undefined, { timeout: 1500 });
      }
      const click = shape === city ? await project(page, shape.x, shape.y) : p;
      await page.mouse.click(click.x, click.y);
      assert.equal((await picked(page)).at(-1), shape.code);
    }
    assert.equal(new Set(await picked(page)).size, 48);
  } finally { await page.close(); }
});

test('hover is transient and distinct from target, wrong guess and the City marker', async () => {
  const page = await open(false, true);
  try {
    const cornwall = realShapes.find(shape => shape.code === 'cornwall')!;
    const city = realShapes.find(shape => shape.code === 'city-of-london')!;
    const p = await project(page, cornwall.x, cornwall.y);
    const county = page.locator('path[data-code="cornwall"]');
    const fill = () => county.evaluate(e => getComputedStyle(e).fill);
    const neutral = await fill();
    await page.mouse.move(p.x, p.y);
    const hover = await fill();
    assert.notEqual(hover, neutral);
    await page.mouse.move(930, 560);
    assert.equal(await fill(), neutral);
    await page.evaluate(() => (window as unknown as FixtureWindow).mount({ target: 'city-of-london', guess: 'cornwall' }, false));
    const target = page.locator('path.county-map__highlight--target');
    const wrong = page.locator('path.county-map__highlight--guess');
    const marker = page.locator('circle.county-map__marker--target');
    const targetFill = await target.evaluate(e => getComputedStyle(e).fill, undefined, { timeout: 1500 });
    const guessFill = await wrong.evaluate(e => getComputedStyle(e).fill);
    assert.equal(new Set([neutral, hover, targetFill, guessFill]).size, 4);
    assert.notEqual(await wrong.evaluate(e => getComputedStyle(e).strokeDasharray), 'none');
    const markerRect = (await marker.boundingBox())!;
    const cityPoint = await project(page, city.x, city.y);
    assert.ok(markerRect.width >= 16);
    closePoint({ x: markerRect.x + markerRect.width / 2, y: markerRect.y + markerRect.height / 2 }, cityPoint);
    assert.equal(await target.evaluate(e => getComputedStyle(e).pointerEvents), 'none');
    await page.mouse.move(p.x, p.y);
    assert.equal(await fill(), neutral);
    await page.mouse.click(p.x, p.y);
    assert.deepEqual(await picked(page), []);
    const stage = page.getByRole('group', { name: 'County map' });
    assert.equal(await stage.evaluate(e => getComputedStyle(e).outlineStyle), 'none');
    if (process.env.MAP_SCREENSHOT) await page.screenshot({ path: process.env.MAP_SCREENSHOT });
  } finally { await page.close(); }
});

test('feedback reframes the City behind map controls but preserves an uncovered patch', async () => {
  const page = await open(false, true);
  try {
    const city = realShapes.find(shape => shape.code === 'city-of-london')!;
    const controls = (await page.locator('.county-map__controls').boundingBox())!;
    const svg = (await page.locator('.county-map > svg').boundingBox())!;
    const unit = Math.min(svg.width / realViewBox[2], svg.height / realViewBox[3]);
    const behindControls = (scale: number) => ({
      x: city.x - (controls.x + controls.width / 2 - svg.x - svg.width / 2) / (unit * scale),
      y: city.y - (controls.y + controls.height / 2 - svg.y - svg.height / 2) / (unit * scale),
      scale,
    });
    const mount = (view: MapView, target?: string) => page.evaluate(({ view, target }) => {
      const fixture = window as unknown as FixtureWindow;
      fixture.mount({ view, target }, false);
      return fixture.map.getView();
    }, { view, target });
    const hidden = behindControls(6);
    await mount(hidden);
    const bounds = (await page.locator('path[data-code="city-of-london"]').boundingBox())!;
    assert.ok(bounds.x > controls.x && bounds.x + bounds.width < controls.x + controls.width);
    assert.ok(bounds.y > controls.y && bounds.y + bounds.height < controls.y + controls.height);
    assert.notDeepEqual(await mount(hidden, city.code), hidden);
    const visible = await project(page, city.x, city.y);
    assert.equal(await page.evaluate(p => document.elementFromPoint(p.x, p.y)?.getAttribute('data-code'), visible), city.code);
    const partial = behindControls(32);
    assert.deepEqual(await mount(partial, city.code), partial);
  } finally { await page.close(); }
});

test('feedback preserves a visible view, fits an offscreen target, and new questions reset', async () => {
  const page = await open();
  try {
    const mount = (view?: MapView, target?: string) => page.evaluate(({ view, target }) => {
      const fixture = window as unknown as FixtureWindow;
      fixture.mount({ view, target }, false);
      return fixture.map.getView();
    }, { view, target });
    const visible = { x: 200, y: 170, scale: 2 };
    assert.deepEqual(await mount(visible, 'city-of-london'), visible);
    const hidden = { x: 650, y: 480, scale: 8 };
    const refitted = await mount(hidden, 'city-of-london');
    assert.notDeepEqual(refitted, hidden);
    const p = await project(page, 160, 70);
    assert.ok(p.x > 25 && p.x < 875 && p.y > 25 && p.y < 515);
    assert.deepEqual(await mount(), { x: 410, y: 320, scale: 1 });
  } finally { await page.close(); }
});
