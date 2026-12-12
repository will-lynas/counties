import assert from 'node:assert/strict';
import test from 'node:test';
import { counties } from '../src/counties.ts';

test('enrolment starts with the five beginner counties in order', () => {
  assert.deepEqual(counties.slice(0, 5).map(({ name }) => name), [
    'Cornwall', 'Kent', 'Greater London', 'Devon', 'North Yorkshire',
  ]);
});

// Ordnance Survey's England table, with the app names for City of Bristol and Durham.
// https://docs.os.uk/os-downloads/products/areas-and-zones-portfolio/boundary-line/guide-to-ceremonial-county-boundaries
const expectedNames = `
Bedfordshire
Berkshire
Bristol
Buckinghamshire
Cambridgeshire
Cheshire
City of London
Cornwall
County Durham
Cumbria
Derbyshire
Devon
Dorset
East Riding of Yorkshire
East Sussex
Essex
Gloucestershire
Greater London
Greater Manchester
Hampshire
Herefordshire
Hertfordshire
Isle of Wight
Kent
Lancashire
Leicestershire
Lincolnshire
Merseyside
Norfolk
North Yorkshire
Northamptonshire
Northumberland
Nottinghamshire
Oxfordshire
Rutland
Shropshire
Somerset
South Yorkshire
Staffordshire
Suffolk
Surrey
Tyne and Wear
Warwickshire
West Midlands
West Sussex
West Yorkshire
Wiltshire
Worcestershire
`.trim().split('\n');

test('contains exactly the 48 ceremonial counties after the beginner picks', () => {
  assert.equal(counties.length, 48);
  assert.deepEqual(counties.map(({ name }) => name).sort(), expectedNames.toSorted());
  const beginnerNames = new Set(counties.slice(0, 5).map(({ name }) => name));
  assert.deepEqual(counties.slice(5).map(({ name }) => name),
    expectedNames.filter(name => !beginnerNames.has(name)));
});

test('each record has a unique canonical kebab-case code', () => {
  const codes = counties.map(({ code }) => code);
  assert.equal(new Set(codes).size, counties.length);
  for (const { code, name } of counties) {
    assert.match(code, /^[a-z]+(?:-[a-z]+)*$/u);
    assert.equal(code, name.toLowerCase().replaceAll(' ', '-'));
  }
});
