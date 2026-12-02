const { test, expect } = require('@playwright/test');

/* The what's-new tick, the tile behind it and the how-to step badge are placed
   with physical offsets: `left`/`right` instead of the logical properties,
   because the API 30 WebView (Chromium 83) drops `inset-inline-start` and
   leaves the decorations at the item's auto position. Physical offsets buy
   that floor at the price of a `[dir="rtl"]` override per decoration, and the
   two halves can drift apart with nothing visible in English — a base rule
   moved to `left: 6px` with the override still at `right: 4px` leaves Arabic
   2px off its mirror.

   The same question comes up around them: the card's own gutter, the padding
   that keeps the text clear of a decoration, the chevrons drawn once and
   flipped with `scaleX(-1)`, and the countdown bar whose `transform-origin`
   picks the edge it fills from. Each is a physical side with an Arabic
   counterpart, so each is measured here.

   Reading the stylesheets for a `right` override would pass on a rule that
   never applies. These measure what the engine resolved in each direction:
   `getComputedStyle` reports used pixels for the anchoring side and the derived
   inset for the other, so a missing or shadowed override cannot pass. */

const VIEWPORT = { width: 390, height: 844 };

/* `::before`/`::after` have no box of their own to measure, but the resolved
   `left`/`right` of an absolutely positioned pseudo is the inset from the list
   item's padding box, which is the edge the decorations are pinned to. */
function decorations({ list, pseudo }) {
  return Array.from(document.querySelectorAll(list)).map((item) => {
    const style = getComputedStyle(item, pseudo);
    return {
      position: style.position,
      left: Number.parseFloat(style.left),
      right: Number.parseFloat(style.right),
      size: Number.parseFloat(style.width),
      width: item.getBoundingClientRect().width
    };
  });
}

/* The card's gutter is padding on both sides, and the Arabic right gutter has
   to hold the value English gives its left. A `[dir="rtl"]` rule written for an
   earlier, asymmetric padding keeps winning on specificity after the card is
   restyled, which is invisible in English and tightens the Arabic edge. */
function cardPadding() {
  const style = getComputedStyle(document.querySelector('#whats-new'));
  return {
    left: Number.parseFloat(style.paddingLeft),
    right: Number.parseFloat(style.paddingRight)
  };
}

/* The decorations are pinned to the item's padding box, so the padding is what
   decides whether the text sits in a gutter or under the tile. Reported from
   the item's start edge, which every line of the text actually reaches. */
function textStart({ list }) {
  const rtl = document.documentElement.dir === 'rtl';
  return Array.from(document.querySelectorAll(list)).map((item) => {
    const box = item.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(item);
    const text = range.getBoundingClientRect();
    const gap = rtl ? box.right - text.right : text.left - box.left;
    return { dir: rtl ? 'right' : 'left', gap: Math.round(gap * 10) / 10 };
  });
}

/* A chevron drawn once and mirrored needs no second asset, so its Arabic twin is
   the mirror being present at all: an arrow pointing the way English does is
   wrong on every card. */
function mirrorScale({ selector, pseudo }) {
  return Array.from(document.querySelectorAll(selector)).map((element) => {
    const transform = getComputedStyle(element, pseudo || null).transform;
    const values = transform === 'none' ? [1] : transform.match(/-?[\d.]+/g).map(Number);
    return { scaleX: Math.round(values[0] * 100) / 100 };
  });
}

/* `.play-btn.is-counting::after` is the auto-next bar: 3px tall, filling from
   the leading edge, which the override moves from `left center` to
   `right center`. The class only exists for the length of a countdown, and the
   rule reads nothing but `[dir]` and that class, so it is applied to the live
   button for the read and taken off again. */
function countdownEdge() {
  const button = document.querySelector('.play-btn');
  if (!button) return null;
  const counting = button.classList.contains('is-counting');
  button.classList.add('is-counting');
  const edge = getComputedStyle(button, '::after').transformOrigin;
  if (!counting) button.classList.remove('is-counting');
  return edge;
}

async function boot(page, locale) {
  await page.addInitScript((code) => {
    localStorage.setItem('sixfold.welcome.v1', '1');
    localStorage.setItem('sixfold.locale.v1', code);
    localStorage.removeItem('sixfold.whats-new.dismissed');
  }, locale);
  await page.goto('/');
  await page.waitForFunction((code) => document.documentElement.lang === code && window.SixfoldI18n, locale);
  await page.waitForSelector('#boot-splash', { state: 'hidden' });
  await expect(page.locator('html')).toHaveClass(/home-ready/);
}

async function measure(page) {
  await page.locator('#whats-new .whats-new-details summary').click();
  await expect(page.locator('#whats-new .whats-new-list')).toBeVisible();
  const gutter = await page.evaluate(cardPadding);
  const ticks = await page.evaluate(decorations, { list: '#whats-new .whats-new-list li', pseudo: '::after' });
  const tiles = await page.evaluate(decorations, { list: '#whats-new .whats-new-list li', pseudo: '::before' });
  const newText = await page.evaluate(textStart, { list: '#whats-new .whats-new-list li' });
  await page.locator('#whats-new-close').click();
  await expect(page.locator('#whats-new')).toBeHidden();

  const chevrons = await page.evaluate(mirrorScale, { selector: '.home-game-play', pseudo: '::after' });
  const dailyArrows = await page.evaluate(mirrorScale, { selector: '.daily-play-arrow svg' });

  await page.locator('.home-game[data-game="merge"]').click();
  await expect(page.locator('main.app')).toBeVisible();
  await page.locator('#how-to').click();
  await expect(page.locator('#help')).toBeVisible();
  const badges = await page.evaluate(decorations, { list: '#help-steps li', pseudo: '::before' });
  const stepText = await page.evaluate(textStart, { list: '#help-steps li' });
  const countdown = await page.evaluate(countdownEdge);
  return { gutter, ticks, tiles, newText, chevrons, dailyArrows, badges, stepText, countdown };
}

/* The Arabic decoration hugs the right edge at the same inset English gives the
   left edge, and the inset is small enough to still read as the edge. */
function expectMirrored(arabic, english, label, maxInset) {
  expect(arabic.length, label + ' count').toBe(english.length);
  expect(arabic.length, label + ' list').toBeGreaterThan(0);
  arabic.forEach((decoration, index) => {
    const mirror = english[index];
    const where = label + ' item ' + (index + 1);
    expect(decoration.position, where + ' is positioned').toBe('absolute');
    expect(mirror.position, where + ' English is positioned').toBe('absolute');
    expect(mirror.left, where + ' English left inset').toBeGreaterThanOrEqual(0);
    expect(mirror.left, where + ' English left inset').toBeLessThanOrEqual(maxInset);
    expect(decoration.right, where + ' right inset mirrors English').toBeCloseTo(mirror.left, 1);
    expect(decoration.right, where + ' hugs the right edge').toBeGreaterThanOrEqual(0);
    expect(decoration.right, where + ' hugs the right edge').toBeLessThanOrEqual(maxInset);
    expect(decoration.left, where + ' sits in the right half').toBeGreaterThan(decoration.width / 2);
  });
}

/* The Arabic right gutter holds English's left value and the Arabic left gutter
   holds English's right, both still a gutter rather than no inset or half the
   card. */
function expectMirroredPadding(arabic, english, label, maxPadding) {
  expect(english.left, label + ' English left gutter').toBeGreaterThanOrEqual(0);
  expect(english.right, label + ' English right gutter').toBeGreaterThanOrEqual(0);
  expect(arabic.right, label + ' right gutter mirrors English left').toBeCloseTo(english.left, 1);
  expect(arabic.left, label + ' left gutter mirrors English right').toBeCloseTo(english.right, 1);
  expect(arabic.right, label + ' right gutter stays a gutter').toBeLessThanOrEqual(maxPadding);
  expect(arabic.left, label + ' left gutter stays a gutter').toBeLessThanOrEqual(maxPadding);
}

/* The text starts as far from the Arabic right edge as English starts from its
   left, and far enough in to clear the decoration it sits beside. */
function expectTextGutter(arabic, english, label, pseudos) {
  expect(arabic.length, label + ' count').toBe(english.length);
  expect(arabic.length, label + ' list').toBeGreaterThan(0);
  const widest = Math.max.apply(null, pseudos.map((pseudo) => pseudo.size));
  arabic.forEach((entry, index) => {
    const mirror = english[index];
    const where = label + ' item ' + (index + 1);
    expect(entry.dir, where + ' measures from the start edge').toBe('right');
    expect(mirror.dir, where + ' English measures from the start edge').toBe('left');
    expect(entry.gap, where + ' starts as far from the right edge as English does from the left').toBeCloseTo(mirror.gap, 1);
    expect(entry.gap, where + ' clears the decoration').toBeGreaterThan(widest);
  });
}

/* English keeps the drawn glyph; Arabic flips it. */
function expectFlipped(arabic, english, label) {
  expect(arabic.length, label + ' count').toBe(english.length);
  expect(arabic.length, label + ' present').toBeGreaterThan(0);
  arabic.forEach((glyph, index) => {
    const where = label + ' ' + (index + 1);
    expect(english[index].scaleX, where + ' English is not flipped').toBeCloseTo(1, 2);
    expect(glyph.scaleX, where + ' is flipped in Arabic').toBeCloseTo(-1, 2);
  });
}

test('Arabic mirrors the what’s new card gutter and row, the how-to badge, the chevrons and the countdown fill', async ({ page }) => {
  await page.setViewportSize(VIEWPORT);

  await boot(page, 'en');
  const english = await measure(page);

  await boot(page, 'ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const arabic = await measure(page);

  expectMirroredPadding(arabic.gutter, english.gutter, 'what’s new card', 20);
  expectMirrored(arabic.ticks, english.ticks, 'what’s new tick', 8);
  expectMirrored(arabic.tiles, english.tiles, 'what’s new tile', 8);
  expectMirrored(arabic.badges, english.badges, 'how-to step badge', 8);
  expectTextGutter(arabic.newText, english.newText, 'what’s new text', arabic.tiles);
  expectTextGutter(arabic.stepText, english.stepText, 'how-to step text', arabic.badges);
  expectFlipped(arabic.chevrons, english.chevrons, 'hub chevron');
  expectFlipped(arabic.dailyArrows, english.dailyArrows, 'daily arrow');

  expect(english.countdown, 'the game screen has a play button').not.toBeNull();
  expect(Number.parseFloat(english.countdown), 'English countdown fills from the left').toBeCloseTo(0, 1);
  expect(Number.parseFloat(arabic.countdown), 'Arabic countdown fills from the right').toBeCloseTo(100, 1);
});
