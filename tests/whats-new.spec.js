const { test, expect } = require('@playwright/test');
const {
  LANGUAGE_NAMES,
  LOCALES,
  expectNoClippedText,
  recordTransient,
  readTransient,
  waitForTransient
} = require('./helpers');

const WHATS_NEW_ITEMS = [
  'Arrange the hub your way: hold a card to lift it, the other cards step aside, and your order is saved.',
  'Tic Tac Toe has real opponents and an Infinite board: three marks a side, and the fourth pushes the oldest off.',
  'Water Sort pours on one canvas, with glass, tilt, stream and a cork that seals a full tube.',
  'Fruit Merge paints eleven fruits with layered shading, and draws each one as a sprite so the board stays smooth.',
  'Daily Gauntlet, a local profile, twelve languages and a native Android shell are all here too.'
];

test.describe('What’s New 7.0', () => {
  for (const locale of LOCALES) {
    test(LANGUAGE_NAMES[locale] + ' translations and 320px layout', async ({ page }) => {
      await page.addInitScript(({ locale }) => {
        localStorage.setItem('sixfold.locale.v1', locale);
        localStorage.removeItem('sixfold.whats-new.dismissed');
      }, { locale });
      await page.goto('/');
      await page.waitForFunction((locale) => document.documentElement.lang === locale && window.SixfoldI18n, locale);

      const panel = page.locator('#whats-new');
      await expect(panel).toBeVisible();
      const rendered = await panel.locator('.whats-new-list li').evaluateAll((items) => items.map((item) => item.textContent.trim()));
      const expected = await page.evaluate((keys) => keys.map((key) => window.SixfoldI18n.number(window.SixfoldI18n.t(key))), WHATS_NEW_ITEMS);
      expect(rendered).toEqual(expected);

      const heading = (await panel.locator('.whats-new-label').textContent()).trim();
      const expectedHeading = await page.evaluate(() => {
        const i18n = window.SixfoldI18n;
        return i18n.number(i18n.t('What’s new in 7.0'));
      });
      expect(heading).toBe(expectedHeading);

      if (locale !== 'en') {
        expect(heading, locale + ' heading').not.toBe('What’s new in 7.0');
        expected.forEach((text, index) => {
          expect(text, locale + ' item ' + (index + 1)).not.toBe(WHATS_NEW_ITEMS[index]);
        });
      }

      // First visit stays a one-line release note: the collection is visible
      // before the reader asks for the changelog. Opening it reveals the list.
      const details = panel.locator('.whats-new-details');
      expect(await details.getAttribute('open'), locale + ' starts collapsed').toBeNull();
      await expect(panel.locator('.whats-new-list')).toBeHidden();
      const collapsedHeight = await panel.evaluate((element) => Math.round(element.getBoundingClientRect().height));
      expect(collapsedHeight, locale + ' collapsed panel height').toBeLessThanOrEqual(64);

      await details.locator('summary').click();
      await expect(details).toHaveAttribute('open', '');
      await expect(panel.locator('.whats-new-list')).toBeVisible();

      await page.setViewportSize({ width: 320, height: 720 });
      await expectNoClippedText(page, LANGUAGE_NAMES[locale] + ' What’s New at 320px', '#whats-new');

      if (locale === 'ar') {
        await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
        const direction = await panel.evaluate((element) => getComputedStyle(element).direction);
        expect(direction, 'Arabic What’s New direction').toBe('rtl');
        const width = await panel.evaluate((element) => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
        expect(width.scrollWidth, 'Arabic What’s New must not overflow').toBeLessThanOrEqual(width.clientWidth + 1);
      }
    });
  }
});

// The stored key is the build, so a note dismissed under the previous build
// returns with the refreshed copy instead of staying hidden.
test('a note dismissed under the previous build shows again', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('sixfold.welcome.v1', '1');
    localStorage.setItem('sixfold.whats-new.dismissed', '7.0');
  });
  await page.goto('/');
  await expect(page.locator('#whats-new')).toBeVisible();
});

test('a script without spaces stays one calm block', async ({ page }) => {
  // The card no longer splits copy into words, so Chinese and Japanese read as
  // one list rather than a per-word reveal.
  await page.addInitScript(() => {
    localStorage.setItem('sixfold.locale.v1', 'zh-Hans');
    localStorage.removeItem('sixfold.whats-new.dismissed');
  });
  await page.goto('/');
  await page.waitForFunction(() => document.documentElement.lang === 'zh-Hans' && window.SixfoldI18n);

  await page.locator('.whats-new-details summary').click();
  const list = page.locator('.whats-new-list');
  await expect(list).toBeVisible();
  await expect(list.locator('.wn-word')).toHaveCount(0);
  expect(await list.getAttribute('data-words')).toBeNull();

  const rendered = await list.locator('li').evaluateAll((items) => items.map((item) => item.textContent.trim()));
  const expected = await page.evaluate((keys) => keys.map((key) => window.SixfoldI18n.number(window.SixfoldI18n.t(key))), WHATS_NEW_ITEMS);
  expect(rendered).toEqual(expected);
});

test('dismissing the card fades it in place before hiding it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.removeItem('sixfold.whats-new.dismissed');
  });
  await page.goto('/');
  const panel = page.locator('#whats-new');
  await expect(panel).toBeVisible();
  // Keep Playwright's click from scrolling the hub between the measurement
  // and the dismissal.
  await panel.scrollIntoViewIfNeeded();
  const before = await panel.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { height: rect.height, top: rect.top };
  });
  expect(before.height).toBeGreaterThan(20);

  // Tap and sample in the same task: the 200 ms exit is shorter than a loaded
  // protocol round-trip, which would make this measurement a race.
  const during = await page.evaluate(() => {
    document.getElementById('whats-new-close').click();
    const element = document.getElementById('whats-new');
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      leaving: element.classList.contains('is-leaving'),
      hidden: element.hidden,
      height: rect.height,
      top: rect.top,
      transition: style.transitionProperty
    };
  });
  expect(during.leaving, 'the card enters its exit state').toBe(true);
  expect(during.hidden, 'the card stays mounted while it fades').toBe(false);
  expect(during.top, 'the card does not detach from its place').toBeCloseTo(before.top, 0);
  expect(during.height, 'the card does not animate its height').toBeCloseTo(before.height, 0);
  expect(during.transition).toContain('opacity');
  expect(during.transition).toContain('transform');
  expect(during.transition).not.toContain('height');
  expect(during.transition).not.toContain('margin');
  await expect(page.locator('.whats-new-ghost')).toHaveCount(0);

  await page.waitForTimeout(80);
  expect(await panel.evaluate((element) => Number(getComputedStyle(element).opacity))).toBeLessThan(1);
  await expect(panel).toBeHidden({ timeout: 1500 });
  await expect.poll(() => page.evaluate(() => {
    const hero = document.querySelector('.home-hero');
    return {
      transform: getComputedStyle(hero).transform,
      inlineTransform: hero.style.transform,
      inlineWillChange: hero.style.willChange
    };
  })).toEqual({ transform: 'none', inlineTransform: '', inlineWillChange: '' });
  await expect.poll(() => page.evaluate(() => localStorage.getItem('sixfold.whats-new.dismissed'))).not.toBeNull();
});

test('the list reveal replays after the note is closed and opened again', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.removeItem('sixfold.whats-new.dismissed');
  });
  await page.goto('/');
  const panel = page.locator('#whats-new');
  const details = panel.locator('.whats-new-details');
  await expect(panel).toBeVisible();

  // The reveal is 240ms and runs once per opening, so a poll for a running
  // animation can start after it has finished and then never recover. Count the
  // starts where they land: animationstart runs while the stagger is on, and
  // only a start inside the opening details is one the opening armed.
  await recordTransient(page, 'reveal', {
    animation: 'whatsNewListIn',
    scope: '.whats-new-details.is-opening'
  });
  const reveals = async () => (await readTransient(page, 'reveal')).count;

  await details.locator('summary').click();
  await expect(details).toHaveAttribute('open', '');
  await waitForTransient(page, 'reveal');
  const firstOpen = await reveals();
  expect(firstOpen, 'the first opening staggers the list').toBeGreaterThan(0);

  await details.locator('summary').click();
  await expect(details).not.toHaveAttribute('open', '');
  await details.locator('summary').click();
  await expect(details).toHaveAttribute('open', '');
  await waitForTransient(page, 'reveal', { above: firstOpen });
  expect(await reveals(), 'the second opening staggers the list again').toBeGreaterThan(firstOpen);
});
