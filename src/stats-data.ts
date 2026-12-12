import { counties } from './counties.ts';
import type { County } from './counties.ts';
import { getRecallNow } from './engine.ts';
import type { ProgressData } from './engine.ts';

export const statuses = Object.freeze(['Not started', 'Learning', 'Learnt'] as const);

type Status = (typeof statuses)[number];
type CountyRow = { county: County; difficulty: number | null; recall: number | null } & (
  | { status: 'Not started'; due: null }
  | { status: 'Learning' | 'Learnt'; due: Date }
);

export function getStats(state: Pick<ProgressData, 'cards'>, now = new Date()) {
  const rows = counties.map((county): CountyRow => {
    const card = state.cards[county.code];
    if (!card?.last_review) return { county, status: 'Not started', due: null, difficulty: null, recall: null };
    const { difficulty } = card;
    return {
      county, status: card.scheduled_days >= 14 ? 'Learnt' : 'Learning', due: card.due,
      difficulty: difficulty >= 1 && difficulty <= 10 ? difficulty : null,
      recall: getRecallNow(card, now),
    };
  }).sort((a, b) => a.county.name.localeCompare(b.county.name, 'en'));
  const counts: Record<Status, number> = { 'Not started': 0, Learning: 0, Learnt: 0 };
  let dueNow = 0;
  for (const row of rows) {
    counts[row.status]++;
    if (row.due && row.due <= now) dueNow++;
  }
  return { rows, counts, total: rows.length, dueNow };
}
