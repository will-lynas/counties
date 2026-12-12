import assert from 'node:assert/strict';
import test from 'node:test';
import { counties, resolveCounty, searchCounties } from '../src/counties.ts';

const codesFor = (query: unknown) => searchCounties(query).counties.map(({ code }) => code);

test('one- and two-edit typos in names and aliases suggest, but never resolve', () => {
  for (const [query, code] of [
    ['Knet', 'kent'], ['Hnats', 'hampshire'], ['Cornwlal', 'cornwall'],
    ['Worcestreshire', 'worcestershire'], ['East Rideing of Yorkshrie', 'east-riding-of-yorkshire'],
    ['City of Lonodn', 'city-of-london'], ['Greater Lonodn', 'greater-london'],
  ]) {
    assert.equal(codesFor(query)[0], code, query);
    assert.equal(searchCounties(query).typoOnly, true, query);
    assert.equal(resolveCounty(query), null, query);
  }
});

test('fuzzy choices rank by edit distance before catalogue order', () => {
  assert.deepEqual(codesFor('Wst Sussex'), ['west-sussex', 'east-sussex']);
});

test('fuzzy distance ties use catalogue order and do not duplicate results', () => {
  assert.deepEqual(codesFor('Eest Sussex'), ['east-sussex', 'west-sussex']);
  assert.deepEqual(codesFor('East Yorskshire'), ['east-riding-of-yorkshire']);
  assert.deepEqual(codesFor('North Yorksie'), ['north-yorkshire']);
});

test('direct results suppress otherwise eligible typo choices', () => {
  assert.deepEqual(codesFor('est sussex'), ['west-sussex']);
  assert.equal(searchCounties('est sussex').typoOnly, false);
});

test('fuzzy search rejects short, numeric, distant and overlong guesses', () => {
  for (const query of ['Knt', 'Knrt', 'I.O.X.', 'I.O.W.W.', 'G.M.X.', 'D3von', 'Yorshire', 'nowhere', 'a'.repeat(1_000)]) {
    assert.deepEqual(searchCounties(query), { counties: [], typoOnly: false }, query);
  }
});

test('blank, punctuation-only, and non-string queries have no suggestions', () => {
  for (const query of ['', ' \t\n ', '… --', '&', null, undefined, 42, {}]) {
    assert.deepEqual(searchCounties(query), { counties: [], typoOnly: false }, String(query));
  }
});

test('exact aliases outrank infixes', () => {
  assert.deepEqual(codesFor('Hants.'), ['hampshire', 'northamptonshire']);
});

test('canonical prefixes outrank alias prefixes', () => {
  assert.deepEqual(codesFor('city of'), ['city-of-london', 'bristol']);
});

test('prefixes outrank word starts, which outrank infixes', () => {
  assert.deepEqual(codesFor('r').slice(0, 3), ['rutland', 'east-riding-of-yorkshire', 'cornwall']);
});

test('direct ties preserve catalogue order without conflating the London counties', () => {
  assert.deepEqual(codesFor('London'), ['greater-london', 'city-of-london']);
  assert.deepEqual(codesFor('Greater'), ['greater-london', 'greater-manchester']);
  assert.equal(searchCounties('London').typoOnly, false);
});

test('suggestions contain the original records at most once', () => {
  for (const county of counties) {
    for (const spelling of [county.name, county.code, ...county.aliases]) {
      const result = searchCounties(spelling);
      assert.strictEqual(result.counties[0], county, spelling);
      assert.equal(result.typoOnly, false, spelling);
      assert.equal(new Set(result.counties).size, result.counties.length, spelling);
    }
  }
});

test('exact resolution folds case, diacritics, separators, and ampersands', () => {
  for (const [query, code] of [
    ['  ÉAST—RIDING of   YORKSHIRE  ', 'east-riding-of-yorkshire'],
    ['TYNE & WEAR', 'tyne-and-wear'],
    ['Tyne-and-Wear', 'tyne-and-wear'],
    ['nOrThAmPtOnShIrE', 'northamptonshire'],
    ['Isle_of_Wight', 'isle-of-wight'],
  ]) {
    assert.equal(resolveCounty(query)?.code, code, query);
  }
});

test('recognizes alternative names, abbreviations, and separated initials', () => {
  for (const [query, code] of [
    ['City of Bristol', 'bristol'], ['Durham', 'county-durham'],
    ['The East Riding of Yorkshire', 'east-riding-of-yorkshire'], ['East Riding', 'east-riding-of-yorkshire'],
    ['East Yorkshire', 'east-riding-of-yorkshire'], ['E R Y', 'east-riding-of-yorkshire'],
    ['Square Mile', 'city-of-london'], ['I.O.W.', 'isle-of-wight'],
    ['Hants.', 'hampshire'], ['Herts', 'hertfordshire'], ['Bucks', 'buckinghamshire'],
    ['Northants', 'northamptonshire'], ['Notts', 'nottinghamshire'], ['Worcs', 'worcestershire'],
    ['Sálop', 'shropshire'],
  ]) {
    assert.equal(resolveCounty(query)?.code, code, query);
  }
});

test('shared county fragments do not become accepted answers', () => {
  for (const query of ['London', 'Yorkshire', 'Sussex', 'Midlands', 'Hert', 'East Riding of York', '🗺️ -- &', null, 42]) {
    assert.equal(resolveCounty(query), null, String(query));
  }
  assert.equal(resolveCounty('city-of-london')?.code, 'city-of-london');
  assert.equal(resolveCounty('greater-london')?.code, 'greater-london');
});

test('all names, codes and aliases resolve to their own original record', () => {
  const aliasKeys = new Set<string>();
  const canonicalKeys = new Set(counties.map(({ name }) => name.toLowerCase()));
  for (const county of counties) {
    assert.strictEqual(resolveCounty(county.name), county);
    assert.strictEqual(resolveCounty(county.code), county);
    for (const alias of county.aliases) {
      const key = alias.toLowerCase();
      assert.ok(!aliasKeys.has(key), `duplicate alias: ${alias}`);
      assert.ok(!canonicalKeys.has(key), `redundant canonical alias: ${alias}`);
      aliasKeys.add(key);
      assert.strictEqual(resolveCounty(alias), county, alias);
    }
  }
});
