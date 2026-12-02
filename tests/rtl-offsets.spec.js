const { test, expect } = require('@playwright/test');

/* The what's-new tick, the tile behind it and the how-to step badge are placed
   with physical offsets: `left`/`right` instead of the logical properties,
   because the API 30 WebView (Chromium 83) drops `inset-inline-start` and
   leaves the decorations at the item's auto position. Physical offsets buy
   that floor at the price of a `[dir="rtl"]` override per decoration, and the
   two halves can drift apart with nothing visible in English — a base rule
   moved to `left: 6px` with the override still at `right: 4px` leaves Arabic
   2px off its mirror.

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
      width: item.getBoundingClientRect().width
    };
  });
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
  const ticks = await page.evaluate(decorations, { list: '#whats-new .whats-new-list li', pseudo: '::after' });
  const tiles = await page.evaluate(decorations, { list: '#whats-new .whats-new-list li', pseudo: '::before' });
  await page.locator('#whats-new-close').click();
  await expect(page.locator('#whats-new')).toBeHidden();

  await page.locator('.home-game[data-game="merge"]').click();
  await expect(page.locator('main.app')).toBeVisible();
  await page.locator('#how-to').click();
  await expect(page.locator('#help')).toBeVisible();
  const badges = await page.evaluate(decorations, { list: '#help-steps li', pseudo: '::before' });
  return { ticks, tiles, badges };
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

test('Arabic mirrors the what’s new tick and tile, and the how-to step badge, onto the right edge', async ({ page }) => {
  await page.setViewportSize(VIEWPORT);

  await boot(page, 'en');
  const english = await measure(page);

  await boot(page, 'ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const arabic = await measure(page);

  expectMirrored(arabic.ticks, english.ticks, 'what’s new tick', 8);
  expectMirrored(arabic.tiles, english.tiles, 'what’s new tile', 8);
  expectMirrored(arabic.badges, english.badges, 'how-to step badge', 8);
});
