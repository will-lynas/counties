import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { shapes, viewBox } from '../src/geometry.ts';

const codes = `bedfordshire berkshire bristol buckinghamshire cambridgeshire cheshire city-of-london cornwall county-durham cumbria derbyshire devon dorset east-riding-of-yorkshire east-sussex essex gloucestershire greater-london greater-manchester hampshire herefordshire hertfordshire isle-of-wight kent lancashire leicestershire lincolnshire merseyside norfolk north-yorkshire northamptonshire northumberland nottinghamshire oxfordshire rutland shropshire somerset south-yorkshire staffordshire suffolk surrey tyne-and-wear warwickshire west-midlands west-sussex west-yorkshire wiltshire worcestershire`.split(' ');

const landmarks = [
  { code: 'city-of-london', x: 457.496, y: 488.633 }, // Guildhall
  { code: 'greater-london', x: 455.270, y: 490.359 }, // Westminster
  { code: 'bristol', x: 283.342, y: 497.282 },
  { code: 'rutland', x: 410.992, y: 361.322 },
  { code: 'isle-of-wight', x: 374.893, y: 580.935 },
  { code: 'cornwall', x: 15.354, y: 659.449 }, // Isles of Scilly, not mainland
  { code: 'county-durham', x: 369.669, y: 151.018 }, // Stockton north of Tees
  { code: 'north-yorkshire', x: 369.959, y: 153.542 }, // Thornaby south of Tees
];

test('every ceremonial county has exactly one shape under its catalog code', () => {
  assert.deepEqual(shapes.map(({ code }) => code).sort(), codes.slice().sort());
});

test('browser SVG keeps the City hole, small counties, islands and inland anchor points', async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage();
    const failures = await page.evaluate(({ shapes, viewBox, landmarks }) => {
      const [x0, y0, width, height] = viewBox;
      const results: string[] = [];
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', viewBox.join(' '));
      svg.setAttribute('width', '800');
      svg.setAttribute('height', '800');
      document.body.append(svg);
      const paths = shapes.map(({ code, d, x, y }) => {
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('fill-rule', 'evenodd');
        path.setAttribute('d', d);
        svg.append(path);
        const box = path.getBBox();
        if (!(box.width > 0 && box.height > 0 && box.x >= x0 && box.y >= y0 && box.x + box.width <= x0 + width && box.y + box.height <= y0 + height)) results.push(`bounds: ${code}`);
        for (const [dx, dy] of [[0, 0], [0.1, 0], [-0.1, 0], [0, 0.1], [0, -0.1]]) {
          if (!path.isPointInFill(new DOMPoint(x + dx, y + dy))) results.push(`anchor: ${code} offset ${dx},${dy}`);
        }
        return { code, path };
      });
      for (const { code, x, y } of landmarks) {
        const matches = paths.filter(({ path }) => path.isPointInFill(new DOMPoint(x, y))).map(p => p.code);
        if (matches.length !== 1 || matches[0] !== code) results.push(`landmark ${code}: ${matches.join(',')}`);
      }
      return results;
    }, { shapes, viewBox, landmarks });
    assert.deepEqual(failures, []);
  } finally {
    await browser.close();
  }
});
