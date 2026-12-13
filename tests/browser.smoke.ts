import assert from 'node:assert/strict';
import test from 'node:test';
import type { Locator, Page } from 'playwright-core';
import { createEmptyCard, fsrs, Rating, State } from 'ts-fsrs';
import {
  answer, both, button, changedPaint, codes, compactPhone, confirm, county, drag, expectMode, focused, heading, hit,
  json, learn, link, list, mapBox, mapClick, mode, modeKey, more, navigate, next, noCountyLabels, noFindPick,
  now, open, otherModeCodes, paints, phone, projection, prompt, recall, recent, result, saved, seed, setup, skip, stage, start,
  stored, teardown, today, typeAnswer, ungradedFind, visible, zoom,
} from './counties-browser.fixture.ts';

const defaultScheduler = fsrs({ enable_fuzz: false });
const scheduler = fsrs({ enable_fuzz: false, learning_steps: ['10m'], relearning_steps: ['10m'], request_retention: 0.9 });
const tenMinutesLater = new Date('2026-05-03T12:10:00.000Z');
const done = (page: Page) => heading(page, /^No reviews due$/i);
const submit = (page: Page) => button(page, 'Submit');
const options = (page: Page) => list(page).getByRole('option');
const dots = (page: Page) => recent(page).getByRole('listitem');
const advance = (page: Page) => page.keyboard.press('Enter');
const row = (table: Locator, name: string) => table.getByRole('row').filter({ has: table.page().getByRole('rowheader', { name, exact: true }) });

async function selectOption(page: Page, index: number) {
  const item = options(page).nth(index);
  assert.equal(await list(page).getByRole('option', { selected: true }).count(), 1);
  assert.equal(await item.getAttribute('aria-selected'), 'true');
  const activeId = await answer(page).getAttribute('aria-activedescendant');
  const optionId = await item.getAttribute('id');
  assert.ok(activeId?.trim() && optionId?.trim(), 'Both aria-activedescendant and the selected option ID must be nonempty');
  assert.equal(activeId, optionId);
  return (await item.textContent())?.trim();
}

test.before(setup);
test.after(teardown);

test('fresh desktop: neutral 48-county map, accessible mode switch, Learn 5 and no answer leak', async t => {
  const page = await open(t);
  await visible(learn(page), 'Fresh Practice must offer “Learn 5 counties”; a publication shell is not acceptance-ready');
  await visible(link(page, 'Practice'), 'Missing Practice navigation');
  await visible(link(page, 'Stats'), 'Missing Stats navigation');
  await expectMode(page, 'name');
  assert.doesNotMatch(await page.locator('body').innerText(), /Crown copyright|Map credits/);
  const icon = page.locator('link[rel="icon"][type="image/svg+xml"]');
  assert.equal(await icon.count(), 1, 'Expected a scalable tab icon');
  await icon.evaluate(async link => {
    const image = new Image();
    image.src = (link as HTMLLinkElement).href;
    await image.decode();
  });
  assert.deepEqual(await both(page), [null, null]);
  await noCountyLabels(page);
  const idle = await paints(page);
  assert.equal(Object.keys(idle).length, 48, 'Expect 48 distinct standard county paths');
  assert.ok(Object.values(idle).every(fill => fill !== 'none' && fill !== 'rgba(0, 0, 0, 0)'), 'The idle map must be painted');
  const box = await mapBox(page);
  assert.ok(box.width >= 300 && box.height >= 240, 'Idle map should be prominent');

  await start(page);
  await recall(page);
  await stage(page, 'new', 5).waitFor();
  await noCountyLabels(page);
  assert.deepEqual(changedPaint(idle, await paints(page)), [codes[0]], 'Name it should highlight just Cornwall');
  assert.equal(await page.getByText('Cornwall', { exact: true }).count(), 0);
  assert.equal(await next(page).count(), 0);
  assert.deepEqual(Object.keys((await saved(page)).cards), codes);
  assert.equal((await saved(page)).reviewLog?.length ?? 0, 0, 'Learning a batch must not record a guess');
  assert.equal(await stored(page, 'find'), null);
});

test('Learn uses a nonzero draw to change the enrolled batch and keeps it across reload', async t => {
  const page = await open(t, undefined, 0.999);
  await start(page);
  await recall(page);
  const raw = await stored(page);
  const enrolled = Object.keys((await saved(page)).cards);
  assert.equal(enrolled.length, 5);
  assert.equal(enrolled[0], 'worcestershire');
  assert.equal(await county(page, enrolled[0]).getAttribute('d'), await page.locator('.county-map__highlight--target').getAttribute('d'));
  await page.reload();
  await recall(page);
  assert.equal(await stored(page), raw);
});

test('desktop keyboard: default option, arrow override, Escape, held Enter and Next focus', async t => {
  const page = await open(t);
  await mode(page, 'name');
  await seed(page, 'name', { version: 1, cards: {
    'greater-manchester': createEmptyCard(now), kent: createEmptyCard(now),
  } });
  const input = await recall(page);
  const initial = await stored(page);
  await input.fill('Greater');
  await visible(list(page), 'A shared county name must open the suggestions list');
  const controlsId = await input.getAttribute('aria-controls');
  const listId = await list(page).getAttribute('id');
  assert.ok(controlsId?.trim() && listId?.trim(), 'Both aria-controls and the list ID must be nonempty');
  assert.equal(controlsId, listId);
  assert.equal(await input.getAttribute('aria-expanded'), 'true');
  assert.equal(await input.getAttribute('aria-autocomplete'), 'list');
  const matches = (await options(page).allTextContents()).map(s => s.trim());
  assert.deepEqual(matches, ['Greater London', 'Greater Manchester']);
  assert.equal(await selectOption(page, 0), matches[0]);
  await page.keyboard.press('ArrowDown');
  assert.equal(await selectOption(page, 1), matches[1]);
  await page.keyboard.press('ArrowUp');
  assert.equal(await selectOption(page, 0), matches[0]);
  await focused(input);
  await page.keyboard.press('Escape');
  assert.equal(await input.getAttribute('aria-expanded'), 'false');
  assert.equal(await input.getAttribute('aria-activedescendant'), null);
  assert.equal(await list(page).count(), 0);
  await page.keyboard.press('Enter');
  assert.equal(await input.getAttribute('aria-invalid'), 'true');
  assert.equal(await stored(page), initial, 'Enter on a dismissed ambiguous partial must not grade');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowDown');
  assert.equal(await selectOption(page, 0), matches[0], 'Reopening via ArrowDown must start on the first item');
  await page.keyboard.press('ArrowDown');
  assert.equal(await selectOption(page, 1), matches[1]);
  await page.keyboard.down('Enter');
  await result(page, 'Correct', 'Greater Manchester');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await result(page, 'Correct', 'Greater Manchester');
  assert.equal((await saved(page)).reviewLog?.length, 1);
  await advance(page);
  await recall(page);
  await stage(page, 'new', 1).waitFor();
});

test('Name it fuzzy guard: a lone typo needs explicit selection; a lone visible partial does not', async t => {
  const page = await open(t);
  await start(page);
  const input = await recall(page);
  const initial = await stored(page);
  for (const invalid of ['', 'zzzzzzz']) {
    await input.fill(invalid);
    await page.keyboard.press('Enter');
    assert.equal(await input.getAttribute('aria-invalid'), 'true');
    assert.equal(await options(page).count(), 0);
  }
  await input.fill('Cornwlal');
  await visible(list(page).getByRole('option', { name: 'Cornwall', exact: true }), 'A transposition must suggest Cornwall');
  assert.deepEqual(await options(page).allTextContents(), ['Cornwall']);
  assert.equal(await input.getAttribute('aria-activedescendant'), null);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await submit(page).click();
  assert.equal(await input.getAttribute('aria-invalid'), 'true');
  assert.equal(await stored(page), initial, 'Neither Enter nor Submit may silently grade a typo');
  assert.equal(await dots(page).count(), 0);
  await page.keyboard.press('ArrowDown');
  assert.equal(await selectOption(page, 0), 'Cornwall');
  await input.fill('Cornwal');
  assert.equal(await input.getAttribute('aria-activedescendant'), null, 'Changed input must drop stale selection');
  await page.keyboard.press('ArrowDown');
  assert.equal(await selectOption(page, 0), 'Cornwall');
  await page.keyboard.press('Enter');
  await result(page, 'Correct', 'Cornwall');
  await advance(page);
  const kent = await recall(page);
  await kent.fill('Ken');
  assert.deepEqual(await options(page).allTextContents(), ['Kent']);
  assert.equal(await kent.getAttribute('aria-activedescendant'), null);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  assert.equal((await saved(page)).reviewLog?.length, 1, 'Enter cannot both reopen and grade');
  await page.keyboard.press('Enter');
  await result(page, 'Correct', 'Kent');
});

test('Name it reload restores the saved question and input focus, never grading or enrolling twice', async t => {
  const page = await open(t);
  await start(page);
  const input = await recall(page);
  const initial = await stored(page);
  await input.fill('Cor');
  await page.reload();
  await recall(page);
  await stage(page, 'new', 5).waitFor();
  assert.equal(await stored(page), initial);
  await typeAnswer(page, 'Cornwall');
  await result(page, 'Correct', 'Cornwall');
  const after = await stored(page);
  await page.reload(); // Reload from feedback without pressing Next.
  await recall(page);
  await stage(page, 'new', 4).waitFor();
  assert.equal(await stored(page), after);
  assert.equal(await dots(page).count(), 0, 'Historical attempts are not current-page session dots');
  await typeAnswer(page, 'Kent');
  await result(page, 'Correct', 'Kent');
  const progress = await saved(page);
  assert.deepEqual(progress.reviewLog, Array(2).fill(now.toISOString()));
  assert.deepEqual(Object.values(progress.reviewCountries ?? {}), codes.slice(0, 2));
});

test('mode switch and reload resume independent enrolled cards, grades, and selected mode', async t => {
  const page = await open(t);
  await start(page);
  await typeAnswer(page, 'Cornwall');
  await result(page, 'Correct', 'Cornwall');
  const nameFirst = (await saved(page)).cards.cornwall;
  assert.equal(nameFirst.due, '2026-05-05T12:00:00.000Z');
  assert.equal(nameFirst.state, State.Review);
  const nameBytes = await stored(page);
  await mode(page, 'find');
  assert.equal(await stored(page, 'find'), null);
  await start(page);
  await stage(page, 'new', 5).waitFor();
  assert.deepEqual(Object.keys((await saved(page, 'find')).cards), otherModeCodes);
  await prompt(page, 'Bedfordshire');
  const enrolled = await stored(page, 'find');
  await mapClick(page, 'bedfordshire');
  await ungradedFind(page, enrolled);
  await confirm(page).click();
  await result(page, 'Correct', 'Bedfordshire');
  const findFirst = await saved(page, 'find');
  assert.equal(findFirst.cards.bedfordshire.due, '2026-05-05T12:00:00.000Z');
  assert.equal(findFirst.cards.bedfordshire.state, State.Review);
  assert.deepEqual(Object.values(findFirst.reviewCountries ?? {}), ['bedfordshire']);
  await advance(page);
  await prompt(page, 'Berkshire');
  const firstGrade = await stored(page, 'find');
  await mapClick(page, 'cornwall');
  await ungradedFind(page, firstGrade);
  await confirm(page).click();
  await result(page, 'Not quite', 'Berkshire');
  const missed = (await saved(page, 'find')).cards.berkshire;
  assert.equal(missed.due, tenMinutesLater.toISOString());
  assert.equal(missed.state, State.Learning);
  const findBytes = await stored(page, 'find');
  assert.equal(await stored(page), nameBytes, 'Find grading cannot change Name bytes');
  await page.reload();
  await expectMode(page, 'find');
  await prompt(page, 'Bristol');
  assert.deepEqual(await both(page), [nameBytes, findBytes]);
  await mode(page, 'name');
  await recall(page);
  await stage(page, 'new', 4).waitFor();
  await typeAnswer(page, 'Kent');
  await result(page, 'Correct', 'Kent');
  assert.equal(await stored(page, 'find'), findBytes, 'Name grading cannot change Find bytes');
});

test('new misses and skips wait ten minutes, then every due answer counts', async t => {
  const page = await open(t);
  await start(page);
  const firstResults = [
    ['Cornwall', 'Cornwall', 'Correct'], ['Kent', 'Cornwall', 'Not quite'], ['Greater London', 'Greater London', 'Correct'],
    ['Devon', null, 'Skipped'], ['North Yorkshire', 'North Yorkshire', 'Correct'],
  ] as const;
  for (const [index, [target, guess, outcome]] of firstResults.entries()) {
    await stage(page, 'new', 5 - index).waitFor();
    await recall(page);
    if (guess) await typeAnswer(page, guess); else await skip(page).click();
    await result(page, outcome, target);
    await advance(page);
  }
  await done(page).waitFor();
  const first = await saved(page);
  const firstBytes = await stored(page);
  const again = scheduler.next(createEmptyCard(now), now, Rating.Again).card;
  assert.equal(first.cards.kent.due, tenMinutesLater.toISOString());
  assert.deepEqual(first.cards.kent, json(again));
  assert.deepEqual(first.cards.devon, json(again));
  assert.equal(first.retryQueue, undefined);
  assert.deepEqual(first.reviewLog, Array(5).fill(now.toISOString()));
  assert.equal(await page.locator('#trainer time').getAttribute('datetime'), tenMinutesLater.toISOString());

  await page.clock.setFixedTime(new Date(+tenMinutesLater - 1));
  await page.reload();
  await done(page).waitFor();
  assert.equal(await answer(page).count(), 0);
  assert.equal(await stored(page), firstBytes);
  await page.clock.setFixedTime(tenMinutesLater);
  await page.reload();
  await stage(page, 'review', 2).waitFor();
  assert.equal(await stored(page), firstBytes);
  await typeAnswer(page, 'Kent');
  await result(page, 'Correct', 'Kent');
  await advance(page);
  await stage(page, 'review', 1).waitFor();
  await skip(page).click();
  await result(page, 'Skipped', 'Devon');
  await advance(page);
  await done(page).waitFor();
  const completed = await saved(page);
  assert.equal(completed.retryQueue, undefined);
  assert.equal(completed.cards.kent.due, '2026-05-04T12:10:00.000Z');
  assert.deepEqual(completed.cards.kent, json(scheduler.next(again, tenMinutesLater, Rating.Good).card));
  assert.equal(completed.cards.devon.due, '2026-05-03T12:20:00.000Z');
  assert.deepEqual(completed.cards.devon, json(scheduler.next(again, tenMinutesLater, Rating.Again).card));
  assert.equal(completed.cards.cornwall.due, '2026-05-05T12:00:00.000Z');
  assert.deepEqual(Object.values(completed.reviewCountries ?? {}), [...codes, 'kent', 'devon']);
  assert.deepEqual(completed.reviewLog, [...Array(5).fill(now.toISOString()), ...Array(2).fill(tenMinutesLater.toISOString())]);
  await focused(more(page));
  await advance(page);
  await recall(page);
  await stage(page, 'new', 5).waitFor();
  assert.equal(Object.keys((await saved(page)).cards).length, 10);
});

for (const deck of ['name', 'find'] as const) {
  test(`legacy step 1 in ${deck} preserves saved progress until its scheduled answer`, async t => {
    const page = await open(t);
    const otherDeck = deck === 'name' ? 'find' : 'name';
    const legacy = defaultScheduler.next(createEmptyCard(now), now, Rating.Good).card;
    assert.equal(legacy.state, State.Learning);
    assert.equal(legacy.learning_steps, 1);
    assert.equal(legacy.due.toISOString(), '2026-05-03T12:10:00.000Z');
    const priorHistory = [now.toISOString()];
    const priorAttribution = { 0: 'kent' };
    const untouched = { ...legacy, due: new Date('2026-05-07T12:00:00.000Z') };
    const savedProgress = {
      version: 1, cards: { kent: legacy, devon: untouched },
      reviewLog: priorHistory, reviewCountries: priorAttribution, retryQueue: ['kent', 'devon'],
      extra: { retained: true },
    };
    await mode(page, deck);
    await seed(page, otherDeck, savedProgress);
    await seed(page, deck, savedProgress);
    const before = JSON.stringify(savedProgress);
    await done(page).waitFor();
    assert.deepEqual(await both(page), [before, before], 'Startup must not rewrite either deck');

    await page.clock.setFixedTime(new Date(+legacy.due - 1));
    await page.reload();
    await done(page).waitFor();
    assert.equal(await stored(page, deck), before);
    await page.clock.setFixedTime(legacy.due);
    await page.reload();
    await stage(page, 'review', 1).waitFor();
    assert.equal(await stored(page, deck), before, 'Becoming due must not rewrite the saved card');
    if (deck === 'name') {
      await typeAnswer(page, 'Cornwall');
      await result(page, 'Not quite', 'Kent');
    } else {
      await prompt(page, 'Kent');
      await mapClick(page, 'kent');
      await ungradedFind(page, before);
      await confirm(page).click();
      await result(page, 'Correct', 'Kent');
    }
    const after = await saved(page, deck);
    const correct = deck === 'find';
    assert.equal(after.cards.kent.due, correct ? '2026-05-05T12:10:00.000Z' : '2026-05-03T12:20:00.000Z');
    assert.equal(after.cards.kent.state, correct ? State.Review : State.Learning);
    assert.equal(after.cards.kent.learning_steps, 0);
    assert.equal(after.cards.kent.reps, legacy.reps + 1);
    assert.equal(after.cards.kent.lapses, legacy.lapses);
    assert.equal(after.cards.kent.last_review, legacy.due.toISOString());
    assert.deepEqual(after.cards.devon, json(untouched));
    assert.deepEqual(after.reviewLog, [...priorHistory, legacy.due.toISOString()]);
    assert.deepEqual(after.reviewCountries, { ...priorAttribution, 1: 'kent' });
    assert.deepEqual(after.retryQueue, savedProgress.retryQueue);
    assert.deepEqual(Object.keys(after.cards), ['kent', 'devon']);
    assert.equal(await stored(page, otherDeck), before);
    const gradedBytes = await stored(page, deck);
    assert.deepEqual(JSON.parse(gradedBytes!).extra, savedProgress.extra);
    await page.reload();
    await done(page).waitFor();
    assert.equal(await stored(page, deck), gradedBytes);
  });
}

test('legacy queue members join the random Review pool only when due', async t => {
  const learned = defaultScheduler.next(createEmptyCard(now), now, Rating.Good).card;
  const snapshot = {
    version: 1,
    cards: { kent: { ...learned, due: now }, devon: { ...learned, due: now }, cornwall: learned },
    retryQueue: ['kent', 'cornwall'],
  };
  for (const [draw, county] of [[0, 'Kent'], [0.99, 'Devon']] as const) {
    const page = await open(t, undefined, draw);
    await mode(page, 'find');
    await seed(page, 'find', snapshot);
    await stage(page, 'review', 2).waitFor();
    await prompt(page, county);
    assert.equal(await stored(page, 'find'), JSON.stringify(snapshot));
  }
});

test('Find it lapse waits ten minutes for relearning across reload', async t => {
  const page = await open(t);
  await mode(page, 'find');
  const old = new Date('2026-04-01T12:00:00Z');
  const learned = defaultScheduler.next(createEmptyCard(old), old, Rating.Good).card;
  const mature = { ...defaultScheduler.next(learned, learned.due, Rating.Good).card, due: now };
  assert.equal(mature.state, State.Review);
  await seed(page, 'find', { version: 1, cards: { kent: mature } });
  await stage(page, 'review', 1).waitFor();
  await prompt(page, 'Kent');
  await skip(page).click();
  await result(page, 'Skipped', 'Kent');
  const missed = scheduler.next(mature, now, Rating.Again).card;
  assert.equal(missed.due.toISOString(), tenMinutesLater.toISOString());
  assert.equal(missed.state, State.Relearning);
  assert.deepEqual((await saved(page, 'find')).cards.kent, json(missed));
  const before = await stored(page, 'find');
  await page.clock.setFixedTime(new Date(+missed.due - 1));
  await page.reload();
  await done(page).waitFor();
  assert.equal(await stored(page, 'find'), before);
  await page.clock.setFixedTime(missed.due);
  await page.reload();
  await prompt(page, 'Kent');
  await stage(page, 'review', 1).waitFor();
  await mapClick(page, 'kent');
  await ungradedFind(page, before);
  await confirm(page).click();
  await result(page, 'Correct', 'Kent');
  await advance(page);
  await done(page).waitFor();
  const finished = await saved(page, 'find');
  assert.deepEqual(finished.cards.kent, json(scheduler.next(missed, missed.due, Rating.Good).card));
  assert.deepEqual(finished.reviewLog, [now.toISOString(), missed.due.toISOString()]);
  assert.equal(finished.retryQueue, undefined);
  assert.equal(await stored(page), null);
});

test('mobile Name it: suggestions tap offline; five accessible session dots; stable map and action', async t => {
  const page = await open(t, compactPhone);
  await start(page, true);
  await recall(page);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), compactPhone.viewport.width);
  const inputBox = await answer(page).boundingBox();
  const actionBox = await submit(page).boundingBox();
  const originalMap = await mapBox(page);
  assert.ok(inputBox && actionBox && inputBox.y >= 0 && actionBox.y + actionBox.height <= compactPhone.viewport.height,
    'Typing control and Submit must fit on a compact phone without scrolling');
  assert.ok(parseFloat(await answer(page).evaluate(el => getComputedStyle(el).fontSize)) >= 16, 'Input must not trigger phone autozoom');
  await page.context().setOffline(true);
  for (const [target, guess, outcome] of [
    ['Cornwall', 'Cornwlal', 'Correct'], ['Kent', 'Cornwall', 'Not quite'], ['Greater London', 'Greater London', 'Correct'],
    ['Devon', null, 'Skipped'], ['North Yorkshire', 'North Yorkshire', 'Correct'], ['Kent', 'Devon', 'Not quite'],
  ] as const) {
    const input = await recall(page);
    if (guess === null) await skip(page).tap();
    else {
      await input.fill(guess);
      await list(page).getByRole('option', { name: guess === 'Cornwlal' ? target : guess, exact: true }).tap();
    }
    await result(page, outcome, target);
    assert.deepEqual(await mapBox(page), originalMap, 'Feedback must not move or resize the map');
    const nextBox = await next(page).boundingBox();
    assert.ok(nextBox && Math.abs(nextBox.y - actionBox.y) <= 1, 'Next must replace Submit in place');
    if (target === 'North Yorkshire') await page.clock.setFixedTime(tenMinutesLater);
    await next(page).tap();
  }
  await recall(page);
  assert.equal(await dots(page).count(), 5);
  const labels = await dots(page).allTextContents();
  assert.deepEqual(labels.map(s => s.trim()), ['Incorrect', 'Correct', 'Skipped', 'Correct', 'Newest: Incorrect']);
  assert.match(await recent(page).ariaSnapshot(), /Newest: Incorrect/);
  const markers = await dots(page).evaluateAll(items => items.map(el => {
    const { width, height } = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return { width, height, paint: style.backgroundColor, tabIndex: (el as HTMLElement).tabIndex };
  }));
  assert.ok(markers.every(dot => dot.width > 0 && dot.width <= 10 && dot.width === dot.height && dot.tabIndex < 0));
  assert.equal(new Set(markers.map(dot => dot.paint)).size, 3, 'Correct, incorrect and skip have distinct paint');
  const after = await stored(page);
  await page.context().setOffline(false);
  await link(page, 'Stats').tap();
  assert.equal(await recent(page).count(), 0);
  await link(page, 'Practice').tap();
  await recall(page);
  assert.deepEqual(await dots(page).allTextContents(), labels);
  await page.reload();
  await recall(page);
  assert.equal(await dots(page).count(), 0);
  assert.equal(await stored(page), after);
});

test('desktop map: keyboard zoom, real drag suppression, reset and distinct wrong/correct reveal', async t => {
  const page = await open(t);
  await mode(page, 'find');
  const neutral = await paints(page);
  await start(page);
  await prompt(page, 'Cornwall');
  await noCountyLabels(page);
  assert.deepEqual(await paints(page), neutral, 'No pre-answer highlight in Find it');
  const before = await stored(page, 'find');
  const whole = await projection(page);
  const zin = zoom(page, 'in');
  await visible(zin, 'The map needs an accessible Zoom in button');
  await zin.focus();
  await page.keyboard.press('Enter');
  const zoomed = await projection(page);
  assert.ok(zoomed.scale > whole.scale * 1.05, 'Zoom in must magnify geography');
  await zoom(page, 'out').click();
  assert.ok((await projection(page)).scale < zoomed.scale);
  await zin.click();
  const p = await hit(page, ['kent', 'derbyshire', 'staffordshire', 'leicestershire'], 32);
  const beforeDrag = await projection(page);
  await drag(page, p, -24, -23); // Start on a county: a mere bounding-box drag would miss accidental grading.
  await prompt(page, 'Cornwall');
  const afterDrag = await projection(page);
  assert.ok(Math.hypot(afterDrag.x - beforeDrag.x, afterDrag.y - beforeDrag.y) > 4, 'Dragging should pan the map');
  await noFindPick(page, before);
  await zoom(page, 'reset').click();
  assert.ok(Math.abs((await projection(page)).scale - whole.scale) < 0.0001);
  await mapClick(page, 'kent');
  await ungradedFind(page, before);
  assert.equal((await paints(page)).cornwall, neutral.cornwall, 'A tentative wrong pick cannot point out the target');
  await confirm(page).click();
  await result(page, 'Not quite', 'Cornwall');
  await visible(page.getByText(/\bKent\b/).first(), 'Wrong Find feedback must also name the selected county');
  const revealed = await paints(page);
  assert.deepEqual(changedPaint(neutral, revealed).sort(), ['cornwall', 'kent']);
  assert.notEqual(revealed.kent, revealed.cornwall, 'Wrong guess and target must look different');
  assert.deepEqual(Object.values((await saved(page, 'find')).reviewCountries ?? {}), ['cornwall']);
  await advance(page);
  await prompt(page, 'Kent');
  // Clear transient hover separately from checking that the reveal overlays were removed.
  assert.equal(await page.locator('.county-map__highlight').count(), 0);
  await page.mouse.move(0, 0);
  assert.deepEqual(await paints(page), neutral, 'The next question must clear both reveal styles');
  assert.ok(Math.abs((await projection(page)).scale - whole.scale) < 0.0001);
  await zoom(page, 'in').click();
  const kentZoom = await projection(page);
  const firstGrade = await stored(page, 'find');
  await mapClick(page, 'kent');
  await ungradedFind(page, firstGrade);
  await page.keyboard.down('Enter');
  await result(page, 'Correct', 'Kent');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await result(page, 'Correct', 'Kent');
  const revealZoom = await projection(page);
  assert.ok(Math.abs(revealZoom.scale - kentZoom.scale) < 0.0001, 'Keep the zoom when the answer is already visible');
});

for (const input of ['mouse', 'touch'] as const) {
  test(`Find it: rapid same-position ${input} activation advances from Confirm to Next`, async t => {
    const touch = input === 'touch';
    const page = await open(t, touch ? phone : undefined);
    await mode(page, 'find', touch);
    await start(page, touch);
    await prompt(page, 'Cornwall');
    await mapClick(page, 'cornwall', touch);
    const control = confirm(page);
    const point = await control.evaluate(el => {
      const { x, y, height } = el.getBoundingClientRect();
      const point = { x: Math.ceil(x) + 16, y: Math.round(y + height / 2) };
      if (document.elementFromPoint(point.x, point.y) !== el) throw new Error('Expected to hit Confirm');
      return point;
    });
    await page.evaluate(key => {
      const data = document.documentElement.dataset;
      data.actionClicks = '';
      data.findIntents = '0';
      data.findWrites = '0';
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (name.startsWith('county-trainer:pending:')) data.findIntents = String(Number(data.findIntents) + 1);
        if (name === key) data.findWrites = String(Number(data.findWrites) + 1);
        setItem.call(this, name, value);
      };
      document.addEventListener('click', event => {
        if (event.isTrusted && event.target instanceof HTMLButtonElement) {
          data.actionClicks += `${event.target.textContent}:${event.detail};`;
        }
      }, true);
    }, modeKey('find'));
    const activate = async (clickCount: number) => {
      if (touch) await page.touchscreen.tap(point.x, point.y);
      else {
        if (clickCount === 1) await page.mouse.move(point.x, point.y);
        await page.mouse.down({ clickCount });
        await page.mouse.up({ clickCount });
      }
    };

    await activate(1);
    await page.waitForFunction(() => document.querySelector('#trainer')?.getAttribute('data-screen') === 'feedback');
    const hitLabel = () => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.textContent, point);
    assert.equal(await hitLabel(), 'Next', 'Next must replace Confirm under the same point');
    await activate(2);
    const html = page.locator('html');
    const clicks = await html.getAttribute('data-action-clicks');
    t.diagnostic(`Trusted click sequence: ${clicks}`);
    assert.equal(clicks, 'Confirm:1;Next:2;');
    assert.match(await hitLabel() ?? '', /^Don[’']t know$/, 'The same point now hits the next question’s skip button');
    await activate(3);
    const trailing = await html.getAttribute('data-action-clicks');
    t.diagnostic(`Trusted click sequence after trailing activation: ${trailing}`);
    assert.equal(trailing, 'Confirm:1;Next:2;Don’t know:3;');
    await page.evaluate(key => navigator.locks.request(key, () => undefined), modeKey('find'));
    await prompt(page, 'Kent');
    assert.equal(await html.getAttribute('data-find-intents'), '1');
    assert.equal(await html.getAttribute('data-find-writes'), '1');
    const graded = await stored(page, 'find');
    const state = await saved(page, 'find');
    assert.equal(state.reviewLog?.length, 1);
    assert.deepEqual(Object.values(state.reviewCountries ?? {}), ['cornwall']);
    await noFindPick(page, graded);
    await page.reload();
    await prompt(page, 'Kent');
    await noFindPick(page, graded);
  });
}

test('mobile Find it: touch pan does not pick; tapping a county requires a separate confirmation', async t => {
  const page = await open(t, phone);
  await mode(page, 'find', true);
  await start(page, true);
  await prompt(page, 'Cornwall');
  const initial = await stored(page, 'find');
  const whole = await projection(page);
  await visible(zoom(page, 'in'), 'Missing touch-accessible Zoom in');
  await zoom(page, 'in').tap();
  await zoom(page, 'in').tap();
  const p = await hit(page, ['kent', 'derbyshire', 'staffordshire', 'leicestershire'], 32);
  const before = await projection(page);
  assert.ok(before.scale > whole.scale);
  await drag(page, p, -22, -24, true);
  await prompt(page, 'Cornwall');
  const after = await projection(page);
  assert.ok(Math.hypot(after.x - before.x, after.y - before.y) > 4, 'Touch drag must pan');
  await noFindPick(page, initial);
  await zoom(page, 'reset').tap();
  await mapClick(page, 'cornwall', true);
  await ungradedFind(page, initial);
  await confirm(page).tap();
  await result(page, 'Correct', 'Cornwall');
  await next(page).tap();
  await prompt(page, 'Kent');
  assert.ok(Math.abs((await projection(page)).scale - whole.scale) < 0.0001, 'New questions fit to England');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), phone.viewport.width);
});

test('Find it: City of London is a distinct, genuinely clickable county at deep zoom', async t => {
  const page = await open(t);
  await mode(page, 'find');
  await seed(page, 'find', { version: 1, cards: { 'city-of-london': createEmptyCard(now) } });
  await prompt(page, 'City of London');
  await noCountyLabels(page);
  const city = county(page, 'city-of-london');
  const london = county(page, 'greater-london');
  assert.equal(await city.count(), 1);
  assert.equal(await london.count(), 1);
  const ideal = await mapBox(page);
  const center = { x: ideal.x + ideal.width / 2, y: ideal.y + ideal.height / 2 };
  const initial = await city.boundingBox();
  assert.ok(initial);
  const before = await stored(page, 'find');
  for (let i = 0; i < 15; i++) {
    const pos = await projection(page, 'city-of-london');
    if (Math.hypot(pos.x - center.x, pos.y - center.y) > 6 && i > 0) {
      const dx = Math.max(-ideal.width * 0.35, Math.min(ideal.width * 0.35, center.x - pos.x));
      const dy = Math.max(-ideal.height * 0.35, Math.min(ideal.height * 0.35, center.y - pos.y));
      await drag(page, center, dx, dy);
    }
    const box = await city.boundingBox();
    if (box && Math.min(box.width, box.height) >= 8) break;
    await zoom(page, 'in').click();
  }
  const deep = await city.boundingBox();
  assert.ok(deep && Math.min(deep.width, deep.height) >= 8 && deep.width > initial.width, 'Deep zoom must make the Square Mile usable');
  await noFindPick(page, before);
  await mapClick(page, 'city-of-london');
  await ungradedFind(page, before);
  await confirm(page).click();
  await result(page, 'Correct', 'City of London');
  assert.deepEqual(Object.values((await saved(page, 'find')).reviewCountries ?? {}), ['city-of-london']);
});

test('Stats: real attempts, due cards, 48 rows and calendar detail stay scoped to the mode', async t => {
  const page = await open(t, compactPhone);
  await start(page, true);
  await typeAnswer(page, 'Cornwall');
  await result(page, 'Correct', 'Cornwall');
  const snapshot = await saved(page);
  const raw = await both(page);
  const stats = link(page, 'Stats');
  await visible(stats, 'Missing Stats navigation');
  const href = await stats.getAttribute('href');
  assert.ok(href, 'Stats must have a shareable route');
  await stats.tap();
  const title = heading(page, 'Stats');
  await title.waitFor();
  await focused(title);
  assert.equal(await stats.getAttribute('aria-current'), 'page');
  const table = page.getByRole('table', { name: 'Counties', exact: true });
  await visible(table, 'Stats needs an accessible Counties table');
  assert.equal(await table.getByRole('rowheader').count(), 48);
  const learned = row(table, 'Cornwall');
  assert.match((await learned.innerText()), /Learning/i);
  assert.equal(await learned.locator('time').getAttribute('datetime'), snapshot.cards.cornwall.due);
  const unstarted = row(table, 'Rutland');
  assert.match((await unstarted.innerText()), /Not started/i);
  assert.equal(await unstarted.locator('time').count(), 0);
  const completed = page.getByRole('grid', { name: 'Completed reviews', exact: true });
  const due = page.getByRole('grid', { name: 'Reviews due', exact: true });
  const tile = completed.locator(`button[data-date="${today}"]`);
  await visible(tile, 'Stats should show the completed attempt on the fixed clock day');
  assert.match(await tile.getAttribute('aria-label') ?? '', /\b1 attempt\b/i);
  assert.match(await due.locator(`button[data-date="${today}"]`).getAttribute('aria-label') ?? '', /\b0 cards due\b/i);
  assert.match(await due.locator('button[data-date="2026-05-05"]').getAttribute('aria-label') ?? '', /\b1 card due\b/i);
  await tile.tap();
  const tooltip = page.getByRole('tooltip');
  await visible(tooltip, 'A touch user must be able to inspect a calendar tile');
  assert.match(await tooltip.innerText(), /\b1 completed\b/i);
  await page.keyboard.press('Escape');
  await tooltip.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), compactPhone.viewport.width);
  await mode(page, 'find', true);
  await title.waitFor();
  assert.match(await row(table, 'Cornwall').innerText(), /Not started/i);
  assert.equal(await completed.count(), 0, 'Name attempts must not appear in untouched Find Stats');
  assert.deepEqual(await both(page), raw, 'Reading Stats must not write progress');
  await navigate(page, new URL(href, page.url()).href);
  await title.waitFor();
  await expectMode(page, 'find');
  await mode(page, 'name', true);
  assert.match(await row(table, 'Cornwall').innerText(), /Learning/i);
  assert.deepEqual(await both(page), raw);
  await link(page, 'Practice').tap();
  await recall(page);
  await stage(page, 'new', 4).waitFor();
});

test('storage refusal: a wrong grade commits schedule and history once after Try again', async t => {
  const page = await open(t);
  await start(page);
  await recall(page);
  const before = await stored(page);
  await page.evaluate(key => {
    const original = Storage.prototype.setItem;
    document.documentElement.dataset.testWrites = '0';
    let fail = true;
    Storage.prototype.setItem = function (name, value) {
      if (name === key && fail) {
        fail = false;
        throw new DOMException('Acceptance-test failure', 'QuotaExceededError');
      }
      original.call(this, name, value);
      if (name === key) document.documentElement.dataset.testWrites = String(Number(document.documentElement.dataset.testWrites) + 1);
    };
  }, modeKey('name'));
  await typeAnswer(page, 'Kent');
  await visible(heading(page, /couldn.t save progress/i), 'A denied write must be reported without pretending to grade');
  assert.equal(await stored(page), before);
  assert.equal(await dots(page).count(), 0);
  const retry = button(page, 'Try again');
  await retry.evaluate(el => {
    if (!(el instanceof HTMLButtonElement)) throw new Error('Expected native Try again button');
    el.click();
    el.click();
  });
  await result(page, 'Not quite', 'Cornwall');
  assert.equal(await page.locator('html').getAttribute('data-test-writes'), '1');
  const after = await saved(page);
  assert.equal(after.cards.cornwall.reps, 1);
  assert.equal(after.retryQueue, undefined);
  assert.equal(after.cards.cornwall.due, tenMinutesLater.toISOString());
  assert.deepEqual(after.reviewLog, [now.toISOString()]);
  assert.equal(await dots(page).count(), 1);
});
