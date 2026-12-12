import { getHeatmapData } from './engine.ts';
import type { Progress } from './engine.ts';
import { renderHeatmap } from './heatmap.ts';
import type { ActivateCalendar, ClearCalendar } from './heatmap.ts';
import { completedCalendar, dueCalendar } from './review-calendar-data.ts';
import { getStats, statuses } from './stats-data.ts';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string | number | null, className?: string) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = String(text);
  if (className) node.className = className;
  return node;
}

const progressStages = [...statuses].reverse();
const learntDescription = 'Last scheduled interval was at least 14 days';
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const difficultyFormat = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const percentFormat = new Intl.NumberFormat(undefined, { style: 'percent' });

function countyTable(rows: ReturnType<typeof getStats>['rows']) {
  const table = element('table', null, 'stats-table stats-table--counties');
  table.createCaption().textContent = 'Counties';
  const headings = table.createTHead().insertRow();
  for (const label of ['County', 'Status', 'Difficulty', 'Recall now', 'Next review']) {
    const header = element('th', label);
    header.scope = 'col';
    headings.append(header);
  }
  const body = table.createTBody();
  const entries = rows.map(({ county, status, due, difficulty, recall }) => {
    const row = body.insertRow();
    const heading = element('th', county.name);
    heading.scope = 'row';
    row.append(heading);
    const stage = element('span', status, 'stats-status');
    stage.dataset.status = status;
    if (status === 'Learnt') stage.title = learntDescription;
    row.insertCell().append(stage);
    row.insertCell().textContent = difficulty === null ? '—' : difficultyFormat.format(difficulty);
    row.insertCell().textContent = recall === null ? '—' : percentFormat.format(recall);
    const next = row.insertCell();
    if (due) {
      const time = element('time', dateFormat.format(due));
      time.dateTime = due.toISOString();
      next.append(time);
    } else next.textContent = '—';
    return { row, difficulty, recall };
  });

  let activeSort: { header: HTMLTableCellElement; arrow: HTMLSpanElement } | undefined;
  for (const [index, key, description] of [
    [2, 'difficulty', 'Estimated difficulty: 1 is easiest, 10 is hardest.'],
    [3, 'recall', 'Estimated chance of remembering this county now.'],
  ] as const) {
    const header = headings.cells[index];
    const button = element('button', header.textContent, 'stats-sort');
    const arrow = element('span', '↕');
    arrow.setAttribute('aria-hidden', 'true');
    button.append(arrow);
    button.type = 'button';
    button.title = description;
    button.setAttribute('aria-description', description);
    button.addEventListener('click', () => {
      const ascending = header.getAttribute('aria-sort') !== 'ascending';
      if (activeSort && activeSort.header !== header) {
        activeSort.header.removeAttribute('aria-sort');
        activeSort.arrow.textContent = '↕';
      }
      header.setAttribute('aria-sort', ascending ? 'ascending' : 'descending');
      arrow.textContent = ascending ? '↑' : '↓';
      activeSort = { header, arrow };
      const sorted = [...entries].sort((a, b) => {
        const left = a[key], right = b[key];
        if (left === null) return right === null ? 0 : 1;
        if (right === null) return -1;
        return ascending ? left - right : right - left;
      });
      body.append(...sorted.map(entry => entry.row));
    });
    header.replaceChildren(button);
  }
  return table;
}

function progressBreakdown({ counts, total }: ReturnType<typeof getStats>) {
  const section = element('section', null, 'stats-progress');
  const heading = element('h3', 'Progress breakdown');
  heading.id = 'stats-progress-title';
  section.setAttribute('aria-labelledby', heading.id);
  const row = element('section', null, 'stats-progress__scope');
  const label = element('h4', 'England');
  label.id = 'stats-progress-england';
  row.setAttribute('aria-labelledby', label.id);
  const bar = element('div', null, 'stats-progress__bar');
  bar.setAttribute('aria-hidden', 'true');
  const values = element('p', null, 'stats-progress__counts');
  for (const status of progressStages) {
    const count = counts[status];
    if (count > 0) {
      const segment = element('span', null, 'stats-progress__segment');
      segment.dataset.status = status;
      segment.style.inlineSize = `${100 * count / total}%`;
      bar.append(segment);
    }
    const value = element('span');
    value.append(element('strong', count), ` ${status}`);
    values.append(value);
  }
  row.append(label, bar, values);
  section.append(heading, row);
  return section;
}

export function renderStats(state: Progress) {
  const now = new Date();
  const scoped = getStats(state, now);
  const { rows, counts, total, dueNow } = scoped;
  const summary = element('dl', null, 'stats-summary');
  const metrics = [['Total', total], ...statuses.map(status => [status, counts[status]] as const), ['Due now', dueNow]] as const;
  for (const [label, value] of metrics) {
    const metric = element('div');
    const name = element('dt', label);
    if (label === 'Learnt') name.title = learntDescription;
    metric.append(name, element('dd', value));
    summary.append(metric);
  }

  const content = element('div', null, 'stats-content');
  const credits = element('footer', null, 'stats-credits');
  const link = element('a', 'Map credits');
  link.href = '/MAP.md';
  credits.append(link);
  const calendars = element('div', null, 'stats-calendars');
  const allowed = new Set(rows.map(({ county }) => county.code));
  const { reviews, due } = getHeatmapData(state, allowed, { includeUnassigned: true });
  content.append(progressBreakdown(scoped), summary, calendars, countyTable(rows), credits);
  return { content, renderCalendar: () => {
    if (calendars.childElementCount) return;
    let clearActive: ClearCalendar | undefined;
    const activate: ActivateCalendar = clear => {
      if (clearActive !== clear) clearActive?.();
      clearActive = clear;
    };
    renderHeatmap(calendars, completedCalendar(reviews, now), activate);
    renderHeatmap(calendars, dueCalendar(due, now), activate);
  } };
}
