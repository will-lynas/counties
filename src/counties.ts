import editDistance from 'damerau-levenshtein';

export interface County {
  readonly code: string;
  readonly name: string;
  readonly aliases: readonly string[];
}

// Stable catalogue for search and display; new practice batches are shuffled separately.
const rows: readonly (readonly [name: string, ...aliases: string[]])[] = [
  ['Cornwall'],
  ['Kent'],
  ['Greater London'],
  ['Devon'],
  ['North Yorkshire', 'North Yorks'],
  ['Bedfordshire', 'Beds'],
  ['Berkshire', 'Berks'],
  ['Bristol', 'City of Bristol'],
  ['Buckinghamshire', 'Bucks'],
  ['Cambridgeshire', 'Cambs'],
  ['Cheshire'],
  ['City of London', 'Square Mile'],
  ['County Durham', 'Durham'],
  ['Cumbria'],
  ['Derbyshire', 'Derbys'],
  ['Dorset'],
  ['East Riding of Yorkshire', 'The East Riding of Yorkshire', 'East Riding', 'East Yorkshire', 'ERY'],
  ['East Sussex'],
  ['Essex'],
  ['Gloucestershire', 'Glos'],
  ['Greater Manchester', 'GM'],
  ['Hampshire', 'Hants'],
  ['Herefordshire'],
  ['Hertfordshire', 'Herts'],
  ['Isle of Wight', 'IOW'],
  ['Lancashire', 'Lancs'],
  ['Leicestershire', 'Leics'],
  ['Lincolnshire', 'Lincs'],
  ['Merseyside'],
  ['Norfolk'],
  ['Northamptonshire', 'Northants'],
  ['Northumberland'],
  ['Nottinghamshire', 'Notts'],
  ['Oxfordshire', 'Oxon'],
  ['Rutland'],
  ['Shropshire', 'Salop'],
  ['Somerset'],
  ['South Yorkshire', 'South Yorks'],
  ['Staffordshire', 'Staffs'],
  ['Suffolk'],
  ['Surrey'],
  ['Tyne and Wear'],
  ['Warwickshire', 'Warks'],
  ['West Midlands'],
  ['West Sussex'],
  ['West Yorkshire', 'West Yorks'],
  ['Wiltshire', 'Wilts'],
  ['Worcestershire', 'Worcs'],
];

export const counties: readonly County[] = Object.freeze(rows.map(([name, ...aliases]) => Object.freeze({
  code: name.toLowerCase().replace(/[^a-z]+/gu, '-'),
  name,
  aliases: Object.freeze(aliases),
})));

// Matcher adapted from Will Lynas's flag-practice (MIT).
function normalize(text: string) {
  const folded = text.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '');
  if (!/[\p{L}\p{N}]/u.test(folded)) return '';
  const normalized = folded
    .replace(/['‘’ʼ]/gu, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  // Treat forms such as I.O.W. and E R Y as initialisms.
  return /^(?:[a-z] ){1,}[a-z]$/u.test(normalized) ? normalized.replaceAll(' ', '') : normalized;
}

const searchIndex = counties.map((county, order) => ({
  county,
  order,
  code: normalize(county.code),
  name: normalize(county.name),
  aliases: county.aliases.map(normalize),
  // Initialisms are accepted as written, not typo-corrected.
  typoNames: [county.name, ...county.aliases.filter(alias => !/^[A-Z]+$/u.test(alias))].map(normalize),
}));

function queryKey(query: unknown) {
  return typeof query === 'string' ? normalize(query) : '';
}

export function resolveCounty(query: unknown): County | null {
  const needle = queryKey(query);
  if (!needle) return null;
  const matches = searchIndex.filter(({ code, name, aliases }) =>
    code === needle || name === needle || aliases.includes(needle));
  return matches.length === 1 ? matches[0].county : null;
}

function matchRank(text: string, query: string) {
  if (text === query) return 0;
  if (text.startsWith(query)) return 2;
  if (text.includes(` ${query}`)) return 4;
  if (text.includes(query)) return 6;
  return Infinity;
}

export function searchCounties(query: unknown): { counties: County[]; typoOnly: boolean } {
  const needle = queryKey(query);
  if (!needle) return { counties: [], typoOnly: false };

  const matches = [];
  for (const entry of searchIndex) {
    let rank = matchRank(entry.name, needle);
    if (entry.code === needle) rank = Math.min(rank, 1);
    for (const alias of entry.aliases) rank = Math.min(rank, matchRank(alias, needle) + 1);
    if (Number.isFinite(rank)) matches.push({ entry, rank });
  }
  matches.sort((a, b) => a.rank - b.rank || a.entry.order - b.entry.order);
  if (matches.length) return { counties: matches.map(({ entry }) => entry.county), typoOnly: false };

  const similar = typoSuggestions(needle);
  return { counties: similar, typoOnly: similar.length > 0 };
}

function typoSuggestions(needle: string): County[] {
  const letters = needle.replaceAll(' ', '').length;
  if (letters < 4 || !/^[\p{L} ]+$/u.test(needle)) return [];

  const matches = [];
  for (const entry of searchIndex) {
    let distance = Infinity;
    for (const text of entry.typoNames) {
      if (text.length < 4) continue;
      // Only compare full names/aliases of similar length; short guesses get one edit.
      const limit = letters >= 8 && text.length >= 8 ? 2 : 1;
      if (Math.abs(text.length - needle.length) > limit) continue;
      const { steps } = editDistance(needle, text);
      if (steps <= limit) distance = Math.min(distance, steps);
    }
    if (Number.isFinite(distance)) matches.push({ entry, distance });
  }
  matches.sort((a, b) => a.distance - b.distance || a.entry.order - b.entry.order);
  return matches.map(({ entry }) => entry.county);
}
