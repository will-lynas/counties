import { counties, resolveCounty, searchCounties } from './counties.ts';
import type { County } from './counties.ts';
import { addFive, getDue, getPracticeQueues, loadMode, loadProgress, nextDue, prepareProgressSave, recordAttempt, recoverProgress, saveMode } from './engine.ts';
import type { Mode, Progress } from './engine.ts';
import { createMap } from './map.ts';
import type { MapView } from './map.ts';
import { renderStats } from './stats.ts';

const app = requiredElement('#trainer');
const header = requiredElement('.site-header');
const byCode = new Map(counties.map(county => [county.code, county]));
const countyCodes = new Set(byCode.keys());
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

type Question = { county: County; stage: string };
type Outcome = 'correct' | 'incorrect' | 'skipped';
type Recall = { kind: 'recall'; question: Question; view?: MapView };
type Feedback = { kind: 'feedback'; question: Question; outcome: Outcome; guess: County | undefined; view: MapView };
type Failed = { kind: 'failed'; retry: () => void };
type Session = {
  progress?: Progress;
  screen?: Recall | Feedback | Failed;
  recent: Outcome[];
  saving: boolean;
  recovery: 'pending' | 'ready' | 'failed';
};
// Exact recent outcomes are session-only and cannot be inferred from the scheduler.
const sessions: Record<Mode, Session> = {
  name: { recent: [], saving: false, recovery: 'pending' },
  find: { recent: [], saving: false, recovery: 'pending' },
};
let mode = loadMode();
const current = () => sessions[mode];
let recallMap: ReturnType<typeof createMap> | undefined;
let wakeTimer: number | undefined;

function requiredElement(selector: string): HTMLElement {
  const node = document.querySelector(selector);
  if (!(node instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
  return node;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label: string, action: () => void, className = '') {
  const node = element('button', label, className);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

const isStats = () => /^\/stats\/?$/.test(location.pathname);
const nav = element('nav', '', 'site-nav');
nav.setAttribute('aria-label', 'Main');
const links = ([['Practice', '/'], ['Stats', '/stats']] as const).map(([label, path]) => {
  const link = element('a', label);
  link.href = path;
  link.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    if (isStats() === (path === '/stats')) return;
    retainView();
    history.pushState(null, '', path);
    renderView();
  });
  nav.append(link);
  return link;
});
const picker = element('div', '', 'mode-picker');
picker.setAttribute('role', 'group');
picker.setAttribute('aria-label', 'Practice mode');
const modeButtons = ([['name', 'Name it'], ['find', 'Find it']] as const).map(([id, label]) => {
  function select() {
    if (!saveMode(id)) return storageError('Couldn’t save practice mode', select);
    retainView();
    mode = id;
    renderView();
  }
  const control = button(label, () => { if (mode !== id) select(); });
  picker.append(control);
  return { id, control };
});
const tools = element('div', '', 'site-tools');
tools.append(nav, picker);

function retainView() {
  const screen = current().screen;
  if (screen?.kind === 'recall' && recallMap) screen.view = recallMap.getView();
}

function renderStage(stage: string) {
  const row = element('div', '', 'stage-row');
  row.append(element('p', stage, 'stage'));
  const recentAnswers = current().recent;
  if (!recentAnswers.length) return row;

  const list = element('ol', '', 'recent-answers');
  list.setAttribute('role', 'list');
  list.setAttribute('aria-label', 'Recent answers, oldest to newest');
  const labels = { correct: 'Correct', incorrect: 'Incorrect', skipped: 'Skipped' };
  for (const [index, outcome] of recentAnswers.entries()) {
    const newest = index === recentAnswers.length - 1;
    const label = labels[outcome];
    const item = element('li', '', 'recent-answer');
    item.dataset.outcome = outcome;
    item.append(element('span', newest ? `Newest: ${label}` : label, 'sr-only'));
    list.append(item);
  }
  row.append(list);
  return row;
}

function mount(kind: string, title: string, ...content: Node[]) {
  window.clearTimeout(wakeTimer);
  app.dataset.screen = kind;
  recallMap = undefined;
  const heading = element('h2', title);
  heading.id = 'screen-title';
  heading.tabIndex = -1;
  app.replaceChildren(heading, ...content);
  return heading;
}

function controls(...buttons: HTMLButtonElement[]) {
  const row = element('div', '', 'controls');
  row.append(...buttons);
  return row;
}

function wrapMap(map: HTMLElement) {
  const tray = element('div', '', 'map-tray');
  tray.append(map);
  return tray;
}

function mapTray(options: Parameters<typeof createMap>[0] = {}) {
  return wrapMap(createMap(options).element);
}

function storageError(title: string, retry: () => void, reload = false) {
  const actions = [button('Try again', retry)];
  if (reload) actions.push(button('Reload', () => location.reload(), 'secondary'));
  mount('error', title, controls(...actions)).focus();
}

function persist(previous: Progress, updated: Progress, complete: (session: Session) => void) {
  const ownerMode = mode;
  const owner = current();
  const commit = prepareProgressSave(ownerMode, previous, updated);
  async function save() {
    if (owner.saving) return;
    owner.saving = true;
    let saved = false;
    try { saved = await commit(); }
    catch { /* Treat storage exceptions like a refused write. */ }
    finally { owner.saving = false; }
    if (saved) {
      owner.progress = updated;
      complete(owner);
    } else {
      owner.screen = { kind: 'failed', retry };
    }
    if (mode === ownerMode && (!isStats() || saved)) renderView();
  }
  function retry() { void save(); }
  retry();
}

function learningOrder(unseen: readonly string[], direction: Mode) {
  const shuffled = [...unseen];
  for (let i = 0; i < shuffled.length - 1; i++) {
    const j = i + Math.floor(Math.random() * (shuffled.length - i));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  // Read at enrolment, not when the page first opened. Never write the other deck.
  let other: Progress;
  try { other = loadProgress(direction === 'name' ? 'find' : 'name'); }
  catch { return shuffled; } // A damaged deck must not block its healthy counterpart.
  const recent = new Set([
    ...Object.keys(other.cards).slice(-5),
    ...Object.values(other.reviewCountries ?? {}).slice(-5),
  ]);
  // Stable sort keeps each pool random. Defer recent prompts once overlap is unavoidable.
  const priority = (code: string) => recent.has(code) ? 2 : Object.hasOwn(other.cards, code) ? 1 : 0;
  return shuffled.sort((a, b) => priority(a) - priority(b));
}

function showIdle(progress: Progress, focus: boolean, now: Date) {
  const unseen = [...countyCodes].filter(code => !Object.hasOwn(progress.cards, code));
  const started = unseen.length < countyCodes.size;
  const count = Math.min(5, unseen.length);
  const due = nextDue(progress, countyCodes);
  const upcoming = due !== null && due > now;
  const panel = element('div', '', 'answer-panel');
  const detail = element('p', '', 'idle-detail');
  if (upcoming) {
    const time = element('time', dateFormat.format(due));
    time.dateTime = due.toISOString();
    detail.append('Next review: ', time);
  }
  panel.append(detail);
  let learn: HTMLButtonElement | undefined;
  if (count) {
    const label = started ? `Learn ${count} more` : `Learn ${count} ${count === 1 ? 'county' : 'counties'}`;
    learn = button(label, () => {
      if (current().saving) return;
      const at = new Date();
      if (getDue(progress, at, countyCodes).length) return showNext();
      persist(progress, addFive(progress, learningOrder(unseen, mode), at), owner => { delete owner.screen; });
    });
    panel.append(controls(learn));
  }
  const heading = mount('idle', started ? 'No reviews due' : 'Start learning', element('div', '', 'stage-row'), mapTray(), panel);
  heading.classList.add('sr-only');
  if (focus) (started && learn ? learn : heading).focus();
  if (upcoming) wakeTimer = window.setTimeout(() => {
    if (!current().saving) showNext(!header.contains(document.activeElement));
  }, Math.min(+due - +now + 10, 2 ** 31 - 1));
}

function showFeedback({ question, outcome, guess, view }: Feedback, focus: boolean) {
  const label = outcome === 'correct' ? 'Correct' : outcome === 'incorrect' ? 'Not quite' : 'Skipped';
  const next = button('Next', () => showNext(), 'answer-action');
  const tray = mapTray({ target: question.county.code, ...(guess ? { guess: guess.code } : {}), view });
  const panel = element('div', '', 'answer-panel');
  const heading = mount('feedback', '', renderStage(question.stage), tray, panel);
  heading.classList.add('result');
  heading.dataset.outcome = outcome;
  heading.append(element('span', `${label}:`, 'outcome'), ` ${question.county.name}`);
  if (guess) heading.append(' ', element('span', `You chose ${guess.name}.`, 'guess'));
  panel.append(heading, controls(next));
  next.setAttribute('aria-describedby', heading.id);
  if (focus) next.focus();
}

function record(question: Question, answer: string | null, view: MapView) {
  const { progress, saving } = current();
  if (!progress || saving) return;
  const correct = answer === question.county.code;
  const outcome = correct ? 'correct' : answer ? 'incorrect' : 'skipped';
  const guess = mode === 'find' && outcome === 'incorrect' && answer ? byCode.get(answer) : undefined;
  persist(progress, recordAttempt(progress, question.county.code, correct), owner => {
    owner.recent.push(outcome);
    if (owner.recent.length > 5) owner.recent.shift();
    owner.screen = { kind: 'feedback', question, outcome, guess, view };
  });
}

function showFind(question: Question, focus: boolean, view?: MapView) {
  let selected: string | undefined;
  function answer(code: string | null) {
    if (map.element.isConnected) record(question, code, map.getView());
  }
  function select(code: string) {
    if (!map.element.isConnected || current().saving) return;
    if (!selected) actions.replaceChildren(confirm, cancel);
    selected = code;
    map.setSelection(code);
    announcement.textContent = 'County selected. Confirm or cancel.';
    map.svg.focus({ preventScroll: true });
  }
  function clearSelection() {
    if (!selected) return;
    selected = undefined;
    map.setSelection();
    actions.replaceChildren(skip);
    announcement.textContent = 'Selection cleared.';
  }
  function confirmSelection() {
    if (selected) answer(selected);
  }
  function cancelSelection() {
    clearSelection();
    map.svg.focus({ preventScroll: true });
  }
  const map = createMap({ view, onPick: select, onPreview: clearSelection });
  const panel = element('div', '', 'answer-panel');
  const announcement = element('p', '', 'sr-only');
  announcement.setAttribute('role', 'status');
  const skip = element('button', 'Don’t know', 'secondary answer-action');
  skip.type = 'button';
  skip.addEventListener('click', event => {
    // Cancel can be replaced under the pointer between clicks.
    if (!selected && event.detail <= 1) answer(null);
  });
  const confirm = element('button', 'Confirm', 'answer-action');
  confirm.type = 'button';
  confirm.addEventListener('click', event => {
    if (!selected || current().saving || event.detail > 1) return;
    if (event.detail === 1) {
      const owner = current();
      // Next occupies the same action area: don't let a multi-click spill into it.
      function suppressNextDoubleClick(click: MouseEvent) {
        if (current() === owner && owner.screen?.kind === 'feedback' && owner.screen.question === question &&
          click.detail > 1 && click.target instanceof HTMLButtonElement && click.target.classList.contains('answer-action')) {
          click.preventDefault();
          click.stopPropagation();
        } else app.removeEventListener('click', suppressNextDoubleClick, true);
      }
      app.addEventListener('click', suppressNextDoubleClick, true);
    }
    confirmSelection();
  });
  const cancel = button('Cancel', cancelSelection, 'secondary');
  const actions = controls(skip);
  const heading = mount('recall', `Find ${question.county.name}`, renderStage(question.stage), wrapMap(map.element), panel);
  heading.classList.add('find-prompt');
  panel.append(actions, announcement);
  // Runs after the map’s own key handler, which consumes Enter on an arrow preview.
  map.svg.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || !selected || !plainKey(event)) return;
    event.preventDefault();
    if (!event.repeat) confirmSelection();
  });
  for (const region of [map.element, panel]) {
    region.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !selected || !plainKey(event)) return;
      event.preventDefault();
      cancelSelection();
    });
  }
  recallMap = map;
  if (focus) heading.focus();
}

function showName(question: Question, focus: boolean, view?: MapView) {
  const map = createMap({ target: question.county.code, view });
  const form = element('div', '', 'answer-panel');
  const label = element('label', 'County', 'sr-only');
  label.htmlFor = 'county';
  const input = element('input');
  input.id = 'county';
  input.placeholder = 'County name';
  input.autocomplete = 'off';
  input.setAttribute('data-1p-ignore', '');
  input.spellcheck = false;
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('autocapitalize', 'none');
  input.setAttribute('enterkeyhint', 'go');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-controls', 'county-options');
  input.setAttribute('aria-describedby', 'screen-title answer-message');

  const list = element('ul', '', 'suggestions');
  list.id = 'county-options';
  list.hidden = true;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'County suggestions');
  const message = element('p', '', 'message');
  message.id = 'answer-message';
  message.setAttribute('role', 'status');
  const announcement = element('p', '', 'sr-only');
  announcement.setAttribute('role', 'status');
  const submit = button('Submit', () => submitAnswer(), 'answer-action');
  const skip = button('Don’t know', () => {
    answer(null);
  }, 'secondary');
  const actions = controls(submit);
  actions.append(skip);
  const combobox = element('div', '', 'county-control');
  combobox.append(label, input, list);
  form.append(combobox, actions, message, announcement);

  let matches: County[] = [];
  let typoOnly = false;
  let options: HTMLLIElement[] = [];
  let active = -1;
  let composing = false;

  function answer(code: string | null) {
    if (form.isConnected) record(question, code, map.getView());
  }

  function highlight(index: number) {
    if (active >= 0) options[active].setAttribute('aria-selected', 'false');
    active = index;
    if (active < 0) {
      input.removeAttribute('aria-activedescendant');
    } else {
      const option = options[active];
      option.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', option.id);
      const top = option.offsetTop;
      const bottom = top + option.offsetHeight;
      if (top < list.scrollTop) list.scrollTop = top;
      else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
    }
  }

  function close() {
    highlight(-1);
    input.setAttribute('aria-expanded', 'false');
    list.hidden = true;
    list.replaceChildren();
    matches = [];
    typoOnly = false;
    options = [];
    announcement.textContent = '';
  }

  function clearMessage() {
    message.textContent = '';
    input.removeAttribute('aria-invalid');
  }

  function choose(option: County) {
    if (!composing) answer(option.code);
  }

  function suggest() {
    close();
    const query = input.value.trim();
    if (!/[\p{L}\p{N}]/u.test(query)) return;
    const suggestions = searchCounties(query);
    matches = suggestions.counties.slice(0, 8);
    typoOnly = suggestions.typoOnly;
    if (!matches.length) {
      announcement.textContent = 'No suggestions.';
      return;
    }
    options = matches.map((county, i) => {
      const option = element('li', county.name);
      option.id = `county-option-${i}`;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.addEventListener('mousedown', event => event.preventDefault());
      option.addEventListener('click', () => choose(county));
      return option;
    });
    list.append(...options);
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (matches.length > 1) highlight(0);
    announcement.textContent = `${matches.length} ${matches.length === 1 ? 'suggestion' : 'suggestions'} available.`;
  }

  input.addEventListener('input', event => {
    clearMessage();
    if (!composing && !('isComposing' in event && event.isComposing)) suggest();
  });
  input.addEventListener('compositionstart', () => { composing = true; close(); });
  input.addEventListener('compositionend', () => { composing = false; suggest(); });
  input.addEventListener('click', () => { if (list.hidden && !composing) suggest(); });
  input.addEventListener('blur', close);
  input.addEventListener('keydown', event => {
    if (composing || !plainKey(event)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const previous = active; // Opening a closed list starts navigation from no selection.
      if (list.hidden) suggest();
      if (!matches.length) return;
      event.preventDefault();
      const last = matches.length - 1;
      highlight(event.key === 'ArrowDown' ? Math.min(previous + 1, last) : (previous <= 0 ? last : previous - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) {
        if (active >= 0) choose(matches[active]);
        else submitAnswer(!list.hidden && !typoOnly && matches.length === 1 ? matches[0] : undefined);
      }
    } else if (event.key === 'Escape' && !list.hidden) {
      event.preventDefault();
      close();
    }
  });

  function submitAnswer(visibleFallback?: County) {
    if (composing || current().saving) return;
    const chosen = resolveCounty(input.value) ?? visibleFallback;
    if (chosen) return answer(chosen.code);
    input.focus();
    if (list.hidden) suggest();
    input.setAttribute('aria-invalid', 'true');
    message.textContent = input.value.trim() ? 'Enter a full county name or choose a suggestion.' : 'Enter a county or choose Don’t know.';
  }

  mount('recall', 'Which county is highlighted?', renderStage(question.stage), wrapMap(map.element), form).classList.add('sr-only');
  recallMap = map;
  if (focus) input.focus();
}

function showRecall(screen: Recall, focus: boolean) {
  const render = mode === 'name' ? showName : showFind;
  render(screen.question, focus, screen.view);
}

function showNext(focus = true) {
  const owner = current();
  const { progress } = owner;
  if (!progress) return;
  const now = new Date();
  const { due, retries } = getPracticeQueues(progress, now, countyCodes);
  const reviews = due.filter(code => progress.cards[code]?.last_review);
  const review = reviews[reviews.length > 1 ? Math.floor(Math.random() * reviews.length) : 0];
  const county = byCode.get(review ?? due[0] ?? retries[0]);
  if (!county) {
    delete owner.screen;
    return showIdle(progress, focus, now);
  }
  const stage = reviews.length ? `Review · ${reviews.length} due`
    : due.length ? `New · ${due.length} remaining` : `Retry · ${retries.length} remaining`;
  owner.screen = { kind: 'recall', question: { county, stage } };
  showRecall(owner.screen, focus);
}

function renderView(focus = true) {
  const stats = isStats();
  for (const link of links) {
    if (link.pathname === (stats ? '/stats' : '/')) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  for (const { id, control } of modeButtons) control.setAttribute('aria-pressed', String(mode === id));
  document.title = stats ? 'Stats | Counties Practice' : 'Counties Practice';
  const ownerMode = mode;
  const owner = sessions[ownerMode];
  if (owner.recovery === 'pending') {
    window.clearTimeout(wakeTimer);
    recallMap = undefined;
    delete app.dataset.screen;
    app.replaceChildren();
    return;
  }
  if (owner.recovery === 'failed') return storageError('Couldn’t load progress', () => {
    if (mode === ownerMode && owner.recovery === 'failed') void recover(ownerMode);
  });
  try { owner.progress ??= loadProgress(ownerMode); }
  catch { return storageError('Couldn’t load progress', renderView); }
  if (stats) {
    const { content, renderCalendar } = renderStats(owner.progress);
    const heading = mount('stats', 'Stats', content);
    renderCalendar();
    if (focus) heading.focus();
    return;
  }
  const screen = owner.screen;
  if (screen?.kind === 'recall') return showRecall(screen, focus);
  if (screen?.kind === 'feedback') return showFeedback(screen, focus);
  if (screen?.kind === 'failed') return storageError('Couldn’t save progress', screen.retry, true);
  showNext(focus);
}

function plainKey(event: KeyboardEvent) {
  return !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
    !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

app.addEventListener('keydown', event => {
  if (app.dataset.screen !== 'stats' && event.key === 'Enter' && event.repeat && plainKey(event)) event.preventDefault();
});

function refreshIdle() {
  const { progress, saving } = current();
  if (app.dataset.screen !== 'idle' || !progress || saving || !getDue(progress, new Date(), countyCodes).length) return;
  showNext(!header.contains(document.activeElement));
}

window.addEventListener('focus', refreshIdle);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshIdle(); });

async function recover(ownerMode: Mode) {
  const owner = sessions[ownerMode];
  owner.recovery = 'pending';
  if (mode === ownerMode) renderView();
  try {
    await recoverProgress(ownerMode);
    owner.recovery = 'ready';
  } catch { owner.recovery = 'failed'; }
  if (mode === ownerMode) renderView();
}

header.append(tools);
window.addEventListener('popstate', () => { retainView(); renderView(); });
void recover('name');
void recover('find');
