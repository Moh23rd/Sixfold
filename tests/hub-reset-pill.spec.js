const { test, expect } = require('@playwright/test');
const { expectNoClippedText, waitForEntrance } = require('./helpers');

/* The way back to the default arrangement sits on the line under the
   collection, inside the sentence that announces arranging at all. That line
   is the tightest text in the hub: 10px copy plus a 9px pill, right-aligned,
   with no width of its own beyond the collection's gutter. English leaves it
   about 14px of slack at 320px; a longer translation has less.

   Arabic is the case that can fail without looking wrong in English: the pill
   becomes a mixed-direction run inside an RTL line, and the browser has to fit
   it against the mirrored edges. Kannada is the script with the longest
   translation, so it is the one that runs out of room first.

   This measures the resolved boxes rather than the catalogue strings: a pill
   that overflows its own padding, sits outside the collection's gutter, or
   grows past the viewport is a clipped control however the words are spelled.
   The arrangement has to be the reader's own first — a reset that resets
   nothing is not in the page — so the test makes one the way a keyboard
   reader does. */

const VIEWPORT = { width: 320, height: 720 };
const LOCALE_NAMES = { ar: 'Arabic', kn: 'Kannada' };

async function boot(page, locale) {
  await page.addInitScript((code) => {
    localStorage.setItem('sixfold.welcome.v1', '1');
    localStorage.setItem('sixfold.locale.v1', code);
    localStorage.removeItem('sixfold.hub.order.v1');
    localStorage.removeItem('sixfold.whats-new.dismissed');
  }, locale);
  await page.goto('/');
  await page.waitForFunction((code) => document.documentElement.lang === code && window.SixfoldI18n, locale);
  await page.waitForSelector('#boot-splash', { state: 'hidden' });
  await expect(page.locator('html')).toHaveClass(/home-ready/);
}

/* Alt+ArrowDown is the app's own reorder: it stores an order, which is what
   puts the reset in the page. Waiting on the button's visibility is waiting on
   the state the reorder produces, not on a clock. */
async function arrangeOnce(page) {
  const first = page.locator('.home-grid .home-game').first();
  await first.focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(page.locator('#hub-order-reset')).toBeVisible();
  await waitForEntrance(page);
}

function measurePill() {
  const pill = document.querySelector('#hub-order-reset');
  const hint = pill.closest('.home-arrange-hint');
  const hub = document.querySelector('#hub');
  const box = (element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width };
  };
  return {
    dir: document.documentElement.dir,
    lang: document.documentElement.lang,
    text: pill.textContent,
    pill: box(pill),
    hint: box(hint),
    hub: box(hub),
    // The pill's own content against its box: a control whose label is wider
    // than the pill paints outside it, which no ancestor overflow clips.
    content: { width: pill.scrollWidth, height: pill.scrollHeight },
    inner: { width: pill.clientWidth, height: pill.clientHeight },
    viewport: document.documentElement.clientWidth,
    page: document.documentElement.scrollWidth
  };
}

for (const locale of Object.keys(LOCALE_NAMES)) {
  test(LOCALE_NAMES[locale] + ' keeps the reset pill whole at 320px', async ({ page }) => {
    await page.setViewportSize(VIEWPORT);
    await boot(page, locale);
    await arrangeOnce(page);

    // The sentence sharing this line has to be the catalogue's, not the English
    // fallback. A text node that drifts from its key reverts in every locale
    // and nothing else notices, because the English still reads correctly.
    const copy = await page.evaluate(() => ({
      sentence: document.querySelector('.home-arrange-hint').firstChild.nodeValue.trim(),
      reset: document.getElementById('hub-order-reset').textContent.trim(),
      expectedSentence: window.SixfoldI18n.t('Hold a card to rearrange.'),
      expectedReset: window.SixfoldI18n.t('Reset order')
    }));

    // t() returns the English key when a catalogue has no entry, so comparing
    // against it alone would accept the fallback as a translation.
    expect(copy.sentence, 'the hint sentence is translated').not.toBe('Hold a card to rearrange.');
    expect(copy.reset, 'the pill is translated').not.toBe('Reset order');
    expect(copy.sentence, 'the hint sentence is translated').toBe(copy.expectedSentence);
    expect(copy.reset, 'the pill is translated').toBe(copy.expectedReset);

    const reset = page.locator('#hub-order-reset');

    const seen = await page.evaluate(measurePill);
    const where = LOCALE_NAMES[locale] + ' reset pill';
    expect(seen.lang).toBe(locale);
    expect(seen.dir).toBe(locale === 'ar' ? 'rtl' : 'ltr');

    // The label is inside the control, not spilling out of its pill.
    expect(seen.content.width, where + ' label width').toBeLessThanOrEqual(seen.inner.width + 1);
    expect(seen.content.height, where + ' label height').toBeLessThanOrEqual(seen.inner.height + 1);

    // The control is inside the line it belongs to and inside the screen: a
    // pill pushed past either edge is clipped, even when the text fits itself.
    expect(seen.pill.left, where + ' left edge').toBeGreaterThanOrEqual(seen.hint.left - 0.5);
    expect(seen.pill.right, where + ' right edge').toBeLessThanOrEqual(seen.hint.right + 0.5);
    expect(seen.pill.left, where + ' stays on screen').toBeGreaterThanOrEqual(0);
    expect(seen.pill.right, where + ' stays on screen').toBeLessThanOrEqual(seen.viewport);
    expect(seen.pill.top, where + ' sits on the line').toBeGreaterThanOrEqual(seen.hint.top - 0.5);
    expect(seen.pill.bottom, where + ' sits on the line').toBeLessThanOrEqual(seen.hint.bottom + 0.5);
    expect(seen.pill.right, where + ' keeps a gutter').toBeLessThanOrEqual(seen.hub.right - 8);
    expect(seen.pill.left, where + ' keeps a gutter').toBeGreaterThanOrEqual(seen.hub.left + 8);
    expect(seen.page, where + ' does not widen the page').toBeLessThanOrEqual(seen.viewport + 1);

    // Left-to-right locales keep the pill flush with the line's right edge, the
    // same way English does; if that ever stops holding the pill has drifted.
    if (seen.dir === 'ltr') {
      expect(seen.pill.right, where + ' ends the line').toBeCloseTo(seen.hint.right, 0);
    }

    // The shared audit walks the hub's text and controls, so a label that the
    // pill or any ancestor cuts is a failure by name and not just a box.
    await expectNoClippedText(page, where + ' on the hub at 320px', '#hub');

    // ...and it still does its job with that label: the order goes back and the
    // pill leaves, so the fitting control is the working one.
    await reset.click();
    await expect(reset).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem('sixfold.hub.order.v1'))).toBeNull();
  });
}
